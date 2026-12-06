import { AppError, type NotesApi, type Question } from '../../contracts';
import type { EventBus } from '../../contracts/events';
import { NoteRepo, type NewNoteChunk } from '../core/NoteRepo';
import { requireActiveSession } from '../core/crypto';
import { countWords, parseNotes } from './chunker';
import { embedTexts } from './embeddings';
import { extractFileText } from './extract';
import { extractKeywords } from './keywords';
import { generateQuestions, type QuestionChunk } from '../interview/questionEngine';
import { bundledPrebuiltNotes } from './prebuiltNotes';

const PREBUILT_NOTES = [
  'java-basics.md',
  'python-basics.md',
  'dbms.md',
  'os-basics.md',
  'hr-common.md',
  'communication-basics.md',
] as const;

interface NotesServiceOptions {
  readPrebuilt?: (fileName: string) => Promise<string>;
  extractFile?: (file: File) => Promise<string>;
  embed?: (texts: readonly string[], events: EventBus) => Promise<Float32Array[]>;
}

function defaultReadPrebuilt(fileName: string): Promise<string> {
  const content = bundledPrebuiltNotes[fileName as (typeof PREBUILT_NOTES)[number]];
  if (!content) {
    return Promise.reject(new AppError('MODEL_MISSING', `Prebuilt notes are unavailable: ${fileName}`));
  }
  return Promise.resolve(content);
}

function questionChunk(chunk: NewNoteChunk): QuestionChunk {
  return {
    id: chunk.id,
    topic: chunk.topic,
    content: chunk.content,
    keywords: chunk.keywords,
    definitions: chunk.definitions,
  };
}

export class NotesService implements NotesApi {
  private readonly repo: NoteRepo;
  private readonly events: EventBus;
  private readonly options: NotesServiceOptions;
  private readonly preloading = new Map<string, Promise<void>>();

  constructor(
    events: EventBus,
    repo = new NoteRepo(),
    options: NotesServiceOptions = {},
  ) {
    this.events = events;
    this.repo = repo;
    this.options = options;
  }

  async importFile(file: File): Promise<{
    noteSetId: string;
    topics: number;
    chunks: number;
    possibleQuestions: number;
  }> {
    requireActiveSession();
    if (!file.name || file.size === 0) {
      throw new AppError('VALIDATION', 'The selected note file is empty');
    }
    const text = await (this.options.extractFile ?? extractFileText)(file);
    return this.importText(text, file.name, file.name);
  }

  async listNoteSets(): Promise<{ id: string; title: string; source: string; topics: string[] }[]> {
    await this.ensurePrebuiltNotes();
    return (await this.repo.listNoteSets()).map(({ id, title, source, topics }) => ({
      id,
      title,
      source,
      topics,
    }));
  }

  async deleteNoteSet(id: string): Promise<void> {
    await this.repo.deleteNoteSet(id);
  }

  private async ensurePrebuiltNotes(): Promise<void> {
    const { userId } = requireActiveSession();
    const current = this.preloading.get(userId);
    if (current) return current;
    const loading = this.loadMissingPrebuilt(userId);
    this.preloading.set(userId, loading);
    try {
      await loading;
    } finally {
      this.preloading.delete(userId);
    }
  }

  private async loadMissingPrebuilt(userId: string): Promise<void> {
    const installed = await this.repo.listNoteSets();
    const sources = new Set(installed.map((noteSet) => noteSet.source));
    for (const fileName of PREBUILT_NOTES) {
      const source = `prebuilt:${fileName}`;
      if (sources.has(source)) continue;
      const text = await (this.options.readPrebuilt ?? defaultReadPrebuilt)(fileName);
      if (requireActiveSession().userId !== userId) {
        throw new AppError('NOT_UNLOCKED', 'Profile changed while prebuilt notes were loading');
      }
      await this.importText(text, fileName, source);
    }
  }

  private async importText(
    text: string,
    sourceName: string,
    source: string,
  ): Promise<{ noteSetId: string; topics: number; chunks: number; possibleQuestions: number }> {
    const parsed = parseNotes(text);
    if (countWords(parsed.content) < 80 || parsed.chunks.length === 0) {
      throw new AppError('VALIDATION', 'Notes must contain at least 80 readable words');
    }
    const title = parsed.metadata.title?.trim() || sourceName.replace(/\.[^.]+$/, '');
    const keywords = extractKeywords(parsed.chunks);
    const noteSetId = crypto.randomUUID();
    const chunks: NewNoteChunk[] = parsed.chunks.map((chunk, index) => ({
      id: crypto.randomUUID(),
      noteSetId,
      topic: chunk.topic === 'General' ? title : chunk.topic,
      heading_path: chunk.heading_path,
      content: chunk.content,
      keywords: keywords[index].keywords,
      definitions: keywords[index].definitions,
      wordCount: chunk.wordCount,
    }));
    const vectors = await (this.options.embed ?? embedTexts)(
      chunks.map((chunk) => `${chunk.topic}\n${chunk.content}`),
      this.events,
    );
    if (vectors.length !== chunks.length) {
      throw new AppError('INTERNAL', 'Note embeddings did not match the imported chunks');
    }
    chunks.forEach((chunk, index) => { chunk.embedding = vectors[index]; });

    const questions = chunks.flatMap((chunk) => generateQuestions(questionChunk(chunk)));
    try {
      await this.repo.addNoteSet({
        id: noteSetId,
        title,
        source,
        topics: [...new Set(chunks.map((chunk) => chunk.topic))],
        createdAt: Date.now(),
        language: parsed.metadata.language ?? 'en',
        raw_text: parsed.content,
      }, chunks);
      await this.repo.addQuestions(questions as Question[]);
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError('STORAGE_FULL', 'Notes could not be saved to local storage');
    }
    return {
      noteSetId,
      topics: new Set(chunks.map((chunk) => chunk.topic)).size,
      chunks: chunks.length,
      possibleQuestions: questions.length,
    };
  }
}
