import { AppError, type ID, type Question } from '../../contracts';
import {
  getDecrypted,
  putEncrypted,
  requireActiveSession,
  type EncryptedRecord,
} from './crypto';
import { db, inDatabaseTransaction, type TalkReadyDatabase, type OwnedRow } from './db';

export interface NoteSetRow extends OwnedRow {
  title: string;
  source: string;
  topics: string[];
  createdAt: number;
  language: string;
  raw_text: string;
}

export interface NewNoteSet {
  id: ID;
  title: string;
  source: string;
  topics: string[];
  createdAt: number;
  language: string;
  raw_text: string;
}

export interface NoteChunkRow extends OwnedRow {
  noteSetId: ID;
  topic: string;
  heading_path: string[];
  content: string;
  keywords: string[];
  definitions: string[];
  wordCount: number;
  embedding?: Float32Array;
}

export interface NewNoteChunk {
  id: ID;
  noteSetId: ID;
  topic: string;
  heading_path: string[];
  content: string;
  keywords: string[];
  definitions: string[];
  wordCount: number;
  embedding?: Float32Array;
}

export interface StoredQuestion extends OwnedRow {
  type: Question['type'];
  text: string;
  expectedKeywords: string[];
  difficulty: Question['difficulty'];
  source: Question['source'];
  topic: string;
  chunkId?: ID;
  lastAskedSession?: ID;
}

export interface DecryptedChunk {
  id: ID;
  userId: ID;
  noteSetId: ID;
  topic: string;
  heading_path: string[];
  content: string;
  keywords: string[];
  definitions: string[];
  wordCount: number;
  embedding?: Float32Array;
}

export interface DecryptedNoteSet {
  id: ID;
  userId: ID;
  title: string;
  source: string;
  topics: string[];
  createdAt: number;
  language: string;
  raw_text: string;
}

export class NoteRepo {
  private readonly database: TalkReadyDatabase;

  constructor(database = db) {
    this.database = database;
  }

  async addNoteSet(
    noteSet: NewNoteSet,
    chunks: NewNoteChunk[],
  ): Promise<void> {
    const { userId } = requireActiveSession();
    const user = await this.database.users.get(userId);
    if (!user) throw new AppError('NOT_FOUND', 'Profile not found');
    const plainNoteSet: NoteSetRow = { ...noteSet, userId };
    const storedNoteSet = user.isGuest
      ? plainNoteSet
      : await putEncrypted<NoteSetRow, 'raw_text'>(
        plainNoteSet,
        ['raw_text'],
      );
    const storedChunks = await Promise.all(chunks.map(async (chunk) => {
      const plainChunk: NoteChunkRow = { ...chunk, userId };
      return user.isGuest
        ? plainChunk
        : await putEncrypted<NoteChunkRow, 'content'>(plainChunk, ['content']);
    }));
    await inDatabaseTransaction(async () => {
      await this.database.noteSets.add(storedNoteSet as unknown as OwnedRow);
      if (storedChunks.length) {
        await this.database.chunks.bulkAdd(storedChunks as unknown as OwnedRow[]);
      }
    });
  }

  async listNoteSets(): Promise<DecryptedNoteSet[]> {
    const { userId } = requireActiveSession();
    const user = await this.database.users.get(userId);
    if (!user) throw new AppError('NOT_FOUND', 'Profile not found');
    const rows = await this.database.noteSets.where('userId').equals(userId).toArray();
    if (user.isGuest) return rows as unknown as DecryptedNoteSet[];
    return Promise.all(rows.map((row) => getDecrypted<NoteSetRow, 'raw_text'>(
      row as unknown as EncryptedRecord<NoteSetRow, 'raw_text'>,
      ['raw_text'],
    )));
  }

  async listChunks(noteSetId?: ID): Promise<DecryptedChunk[]> {
    const { userId } = requireActiveSession();
    const user = await this.database.users.get(userId);
    if (!user) throw new AppError('NOT_FOUND', 'Profile not found');
    const rows = noteSetId
      ? await this.database.chunks.where('noteSetId').equals(noteSetId).toArray()
      : await this.database.chunks.toCollection().filter((row) => row.userId === userId).toArray();
    const ownedRows = rows.filter((row) => row.userId === userId);
    if (user.isGuest) return ownedRows as unknown as DecryptedChunk[];
    return Promise.all(ownedRows.map((row) => getDecrypted<NoteChunkRow, 'content'>(
      row as unknown as EncryptedRecord<NoteChunkRow, 'content'>,
      ['content'],
    )));
  }

  async deleteNoteSet(noteSetId: ID): Promise<void> {
    const { userId } = requireActiveSession();
    const noteSet = await this.database.noteSets.get(noteSetId);
    if (!noteSet || noteSet.userId !== userId) {
      throw new AppError('NOT_FOUND', 'Note set was not found');
    }
    await inDatabaseTransaction(async () => {
      const chunks = await this.database.chunks.where('noteSetId').equals(noteSetId).toArray();
      const chunkIds = new Set(chunks.map((chunk) => String(chunk.id)));
      const questions = await this.database.questions.toArray();
      await this.database.questions.bulkDelete(
        questions
          .filter((question) => question.userId === userId && chunkIds.has(String(question.chunkId)))
          .map((question) => question.id),
      );
      await this.database.chunks.bulkDelete(chunks.map((chunk) => chunk.id));
      await this.database.noteSets.delete(noteSetId);
    });
  }

  async addQuestions(questions: Question[]): Promise<void> {
    const { userId } = requireActiveSession();
    const user = await this.database.users.get(userId);
    if (!user) throw new AppError('NOT_FOUND', 'Profile not found');
    const existing = new Map(
      (await this.database.questions.toCollection().filter((row) => row.userId === userId).toArray())
        .map((row) => [String(row.id), row.lastAskedSession]),
    );
    const rows = await Promise.all(questions.map(async (question) => {
      const row: StoredQuestion = {
        ...question,
        userId,
        ...(existing.get(question.id) ? { lastAskedSession: existing.get(question.id) as string } : {}),
      };
      return user.isGuest
        ? row
        : putEncrypted<StoredQuestion, 'text' | 'expectedKeywords'>(
          row,
          ['text', 'expectedKeywords'],
        );
    }));
    await this.database.questions.bulkPut(rows as unknown as OwnedRow[]);
  }

  async listQuestions(noteSetId?: ID): Promise<Question[]> {
    const { userId } = requireActiveSession();
    const user = await this.database.users.get(userId);
    if (!user) throw new AppError('NOT_FOUND', 'Profile not found');
    const chunks = noteSetId ? await this.listChunks(noteSetId) : undefined;
    const chunkIds = chunks ? new Set(chunks.map((chunk) => chunk.id)) : undefined;
    const rows = (await this.database.questions.toCollection().filter((row) => row.userId === userId).toArray())
      .filter((row) => !chunkIds || chunkIds.has(String(row.chunkId)));
    if (user.isGuest) return rows as unknown as Question[];
    return Promise.all(rows.map((row) => getDecrypted<
      StoredQuestion,
      'text' | 'expectedKeywords'
    >(
      row as unknown as EncryptedRecord<StoredQuestion, 'text' | 'expectedKeywords'>,
      ['text', 'expectedKeywords'],
    )));
  }

  async getQuestionRows(): Promise<StoredQuestion[]> {
    const { userId } = requireActiveSession();
    const rows = await this.database.questions.toCollection()
      .filter((row) => row.userId === userId)
      .toArray();
    return rows as unknown as StoredQuestion[];
  }

  async markQuestionsAsked(questionIds: ID[], sessionId: ID): Promise<void> {
    const { userId } = requireActiveSession();
    const rows = await Promise.all(questionIds.map((id) => this.database.questions.get(id)));
    const updates = rows
      .filter((row): row is OwnedRow => Boolean(row && row.userId === userId))
      .map((row) => ({ ...row, lastAskedSession: sessionId }));
    if (updates.length) await this.database.questions.bulkPut(updates);
  }
}
