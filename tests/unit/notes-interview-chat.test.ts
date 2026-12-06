import { readFile } from 'node:fs/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { answerWithRules } from '../../src/backend/chat/RuleEngine';
import { ChatService } from '../../src/backend/chat/ChatService';
import { AuthService } from '../../src/backend/auth/AuthService';
import { InMemoryEventBus } from '../../src/backend/core/events';
import { NoteRepo } from '../../src/backend/core/NoteRepo';
import { db } from '../../src/backend/core/db';
import { NotesService } from '../../src/backend/nlp/NotesService';
import { parseNotes } from '../../src/backend/nlp/chunker';
import { detectDefinitions } from '../../src/backend/nlp/keywords';
import { hashEmbedding, retrieveChunks } from '../../src/backend/nlp/retrieval';
import {
  generateQuestions,
  validateLlmQuestion,
  type QuestionChunk,
} from '../../src/backend/interview/questionEngine';
import { takePhraseVariant } from '../../src/backend/interview/phrasebank';
import { selectQuestions } from '../../src/backend/interview/selector';
import type { Question } from '../../src/contracts';

const chunk: QuestionChunk = {
  id: 'chunk-1',
  topic: 'Memory Management',
  content: 'Memory management allocates memory. Garbage collection reclaims unused memory. Runtime systems manage allocation and collection.',
  keywords: ['memory management', 'garbage collection', 'runtime systems'],
  definitions: ['Memory management'],
};

function question(
  id: string,
  type: Question['type'],
  difficulty: Question['difficulty'],
  text = `${type} question about memory management and garbage collection?`,
  lastAskedSession?: string,
): Question & { lastAskedSession?: string } {
  return {
    id,
    type,
    difficulty,
    text,
    expectedKeywords: ['memory management', 'garbage collection'],
    source: 'template',
    topic: 'Memory Management',
    lastAskedSession,
  };
}

describe('notes parsing and keywords', () => {
  it('ships six prebuilt note sets that parse into importable chunks', async () => {
    const files = [
      'java-basics.md',
      'python-basics.md',
      'dbms.md',
      'os-basics.md',
      'hr-common.md',
      'communication-basics.md',
    ];
    for (const file of files) {
      const source = await readFile(new URL(`../../public/notes/${file}`, import.meta.url), 'utf8');
      const parsed = parseNotes(source);
      expect(parsed.chunks.length, file).toBeGreaterThan(0);
      expect(parsed.chunks.every((item) => item.wordCount >= 80 && item.wordCount <= 200), file)
        .toBe(true);
    }
  });

  it('parses front matter and keeps heading context while bounding chunks', () => {
    const words = Array.from({ length: 481 }, (_, index) => `term${index}`).join(' ');
    const parsed = parseNotes(`---\ntitle: Runtime Notes\nlevel: intermediate\nlanguage: en\n---\n# Memory\n## Allocation\n\n${words}`);

    expect(parsed.metadata).toEqual({
      title: 'Runtime Notes',
      level: 'intermediate',
      language: 'en',
    });
    expect(parsed.chunks.length).toBeGreaterThan(1);
    expect(parsed.chunks.every((item) => item.wordCount >= 80 && item.wordCount <= 200)).toBe(true);
    expect(parsed.chunks[0].heading_path).toEqual(['Memory', 'Allocation']);
  });

  it('detects definition phrases', () => {
    expect(detectDefinitions(
      'Polymorphism is the ability to use one interface for different implementations. Garbage collection refers to automatic memory reclamation.',
    )).toContain('Polymorphism');
  });
});

describe('question generation and selection', () => {
  it('generates all eleven supported template types for a usable chunk', () => {
    const generated = generateQuestions(chunk);
    expect(generated).toHaveLength(11);
    expect(new Set(generated.map((item) => item.type)).size).toBe(11);
  });

  it('can plan ten unique questions with a type and difficulty ramp', () => {
    const planned = selectQuestions(generateQuestions(chunk), {
      count: 10,
      selectedTopics: ['Memory Management'],
      weakTopics: [],
      dueTopics: [],
      recentSessionIds: new Set(),
    });

    expect(planned).toHaveLength(10);
    expect(new Set(planned.map((item) => item.type)).size).toBeGreaterThanOrEqual(3);
    expect(new Set(planned.map((item) => item.text)).size).toBe(10);
    expect(planned.slice(0, 3).map((item) => item.type)).toEqual([
      'definition',
      'example',
      'compare',
    ]);
    expect(planned.slice(0, 3).map((item) => item.difficulty)).toEqual([1, 1, 2]);
  });

  it('rejects invalid LLM output and repeated question wording', () => {
    expect(validateLlmQuestion({
      question: 'Explain memory management. Then discuss garbage collection.',
      expected_keywords: ['memory management', 'garbage collection'],
      difficulty: 2,
    }, chunk)).toBeNull();

    const valid = {
      question: 'How do memory management and garbage collection work together?',
      expected_keywords: ['memory management', 'garbage collection'],
      difficulty: 2,
    };
    expect(validateLlmQuestion(valid, chunk)).not.toBeNull();
    expect(validateLlmQuestion(valid, chunk, [valid.question])).toBeNull();
  });

  it('selects diverse questions with a ramp, excludes recent questions, and avoids duplicates', () => {
    const candidates = [
      question('definition', 'definition', 1),
      question('example', 'example', 1),
      question('scenario', 'scenario', 2),
      question('recent', 'why', 2, 'Recent question?', 'session-1'),
      question('duplicate', 'rapid_fire', 2, 'Definition question about memory management and garbage collection?'),
      question('challenge', 'challenge', 3),
    ];
    const selected = selectQuestions(candidates, {
      count: 5,
      selectedTopics: ['Memory Management'],
      weakTopics: [],
      dueTopics: [],
      recentSessionIds: new Set(['session-1']),
    });

    expect(selected.length).toBe(4);
    expect(selected.slice(0, 3).map((item) => item.type)).toEqual([
      'definition',
      'example',
      'scenario',
    ]);
    expect(new Set(selected.map((item) => item.text.toLocaleLowerCase())).size)
      .toBe(selected.length);
    expect(selected.some((item) => item.id === 'recent')).toBe(false);
  });

  it('filters wording variants that are nearly identical to recently asked questions', () => {
    const selected = selectQuestions([
      question(
        'recent',
        'definition',
        1,
        'What is memory management and garbage collection?',
        'session-1',
      ),
      question('similar', 'definition', 1, 'What is memory management & garbage collection?'),
      question('different', 'example', 1, 'Give an example involving memory management.'),
    ], {
      count: 2,
      selectedTopics: [],
      weakTopics: [],
      dueTopics: [],
      recentSessionIds: new Set(['session-1']),
    });

    expect(selected.map((item) => item.id)).toEqual(['different']);
  });

  it('never reuses a phrasebank variant within a session', () => {
    const used = new Set<string>();
    const phrasebank = { definition: ['What is {topic}?', 'Define {topic}.'] };
    expect(takePhraseVariant('definition', phrasebank, used)).toBe('What is {topic}?');
    expect(takePhraseVariant('definition', phrasebank, used)).toBe('Define {topic}.');
    expect(takePhraseVariant('definition', phrasebank, used)).toBeUndefined();
  });
});

describe('offline retrieval and chat fallback', () => {
  const chunks = [
    { id: 'memory', topic: 'Memory Management', content: chunk.content, noteSetId: 'notes-1', heading_path: ['Memory'] },
    { id: 'database', topic: 'Database Indexes', content: 'Database indexes speed up queries by organizing lookup keys.', noteSetId: 'notes-2', heading_path: ['Databases'] },
  ];

  it('retrieves the matching chunk for a focused query', () => {
    expect(retrieveChunks('garbage collection memory', chunks, 1)[0].chunk.id).toBe('memory');
  });

  it('answers from local notes and cites the source without network access', () => {
    const answer = answerWithRules(
      'Explain memory management',
      chunks,
      [
        { id: 'notes-1', title: 'Runtime Notes' },
        { id: 'notes-2', title: 'Database Notes' },
      ],
    );
    expect(answer.text).toContain('Memory management allocates memory.');
    expect(answer.text).toContain('Runtime Notes');
    expect(answer.sources).toContain('Runtime Notes');
    expect(answer.text).not.toMatch(/https?:\/\/|www\./i);
  });
});

describe('persisted offline notes and chat', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('imports notes, encrypts protected text at rest, and answers from saved chunks', async () => {
    const events = new InMemoryEventBus();
    const auth = new AuthService(undefined, events);
    const noteRepo = new NoteRepo();
    const notes = new NotesService(events, noteRepo, {
      extractFile: (file) => file.text(),
      embed: async (texts) => texts.map((text) => hashEmbedding(text)),
    });
    const chat = new ChatService(events, undefined, noteRepo);
    const secretText = 'SENSITIVE_POLYMORPHISM_CONTENT';
    const paragraph = [
      'Polymorphism is the ability to use a shared interface with multiple implementations.',
      'A runtime can dispatch a method call to the implementation that matches the actual object.',
      'This design supports extension, testing, and substitution while keeping callers independent.',
      secretText,
    ].join(' ');
    const markdown = `# Object Oriented Design\n\n${Array(30).fill(paragraph).join('\n\n')}`;
    const { profile } = await auth.register(`notes-${crypto.randomUUID()}`, 'secure-password');

    try {
      const imported = await notes.importFile(new File([markdown], 'polymorphism.md'));
      expect(imported.chunks).toBeGreaterThan(0);
      expect(imported.topics).toBe(1);
      expect(imported.possibleQuestions).toBeGreaterThan(0);
      await expect(noteRepo.listChunks(imported.noteSetId)).resolves.toEqual(
        expect.arrayContaining([expect.objectContaining({ content: expect.stringContaining(secretText) })]),
      );

      const rawRows = {
        noteSet: await db.noteSets.get(imported.noteSetId),
        chunks: await db.chunks.where('noteSetId').equals(imported.noteSetId).toArray(),
        questions: await db.questions.toArray(),
      };
      expect(JSON.stringify(rawRows)).not.toContain(secretText);

      const threadId = await chat.newThread();
      const finished = new Promise<void>((resolve) => {
        events.on('CHAT_TOKEN', ({ done }) => {
          if (done) resolve();
        });
      });
      await chat.send(threadId, 'Explain polymorphism');
      await finished;
      expect(chat.engine()).toBe('rules');
      await expect(chat.history(threadId)).resolves.toEqual(
        expect.arrayContaining([expect.objectContaining({
          role: 'assistant',
          sources: expect.arrayContaining(['polymorphism']),
        })]),
      );
      const rawMessages = await db.chatMessages.where('threadId').equals(threadId).toArray();
      expect(JSON.stringify(rawMessages)).not.toContain('Explain polymorphism');
      expect(rawMessages.some((message) => typeof message.content === 'object')).toBe(true);
    } finally {
      auth.lock();
      expect(profile.isGuest).toBe(false);
    }
  });
});
