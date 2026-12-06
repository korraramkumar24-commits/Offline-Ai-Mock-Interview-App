import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthService } from '../../src/backend/auth/AuthService';
import { AuthRepo } from '../../src/backend/core/AuthRepo';
import { NoteRepo } from '../../src/backend/core/NoteRepo';
import { db } from '../../src/backend/core/db';
import { createMockBackend } from '../../src/backend/mock/mockBackend';
import { NotesService } from '../../src/backend/nlp/NotesService';
import { loadSkillTaxonomy } from '../../src/backend/resume/analyze';
import { loadPhrasebank } from '../../src/backend/interview/phrasebank';
import { loadInterviewPromptBank } from '../../src/backend/interview/promptBank';
import { hashEmbedding } from '../../src/backend/nlp/retrieval';

beforeEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
});

describe('bundled offline assets', () => {
  it('loads skill and phrase catalogs without issuing fetch requests', async () => {
    const fetchMock = vi.fn(async () => {
      throw new Error('Network access should not be used');
    });
    vi.stubGlobal('fetch', fetchMock);

    const [skills, phrases, prompts] = await Promise.all([
      loadSkillTaxonomy(),
      loadPhrasebank(),
      loadInterviewPromptBank(),
    ]);

    expect(skills.length).toBeGreaterThan(0);
    expect(phrases.definition?.length).toBeGreaterThan(0);
    expect(prompts.greeting.standard.length).toBeGreaterThan(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('installs prebuilt note sets from bundled content without network access', async () => {
    const fetchMock = vi.fn(async () => {
      throw new Error('Network access should not be used');
    });
    vi.stubGlobal('fetch', fetchMock);
    const events = createMockBackend().events;
    const auth = new AuthService(new AuthRepo(), events);
    await auth.guest();
    const notes = new NotesService(events, new NoteRepo(), {
      embed: async (texts) => texts.map((text) => hashEmbedding(text)),
    });

    try {
      const sets = await notes.listNoteSets();
      expect(sets.map((noteSet) => noteSet.source).sort()).toEqual([
        'prebuilt:communication-basics.md',
        'prebuilt:dbms.md',
        'prebuilt:hr-common.md',
        'prebuilt:java-basics.md',
        'prebuilt:os-basics.md',
        'prebuilt:python-basics.md',
      ]);
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      auth.lock();
    }
  });
});
