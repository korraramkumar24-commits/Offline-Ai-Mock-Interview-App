import Dexie, { type Table } from 'dexie';
import type { ID, Settings, UserProfile } from '../../contracts';

export interface WrappedKey {
  iv: string;
  ct: string;
}

export interface UserRow extends UserProfile {
  salt?: string;
  iterations?: number;
  passwordWrappedDek?: WrappedKey;
  recoveryWrappedDek?: WrappedKey;
  settings: Settings;
}

export interface OwnedRow {
  id: ID;
  userId: ID;
  [key: string]: unknown;
}

export interface ProgressRow {
  userId: ID;
  topic: string;
  dueAt?: number;
  [key: string]: unknown;
}

export interface PackRow {
  id: string;
  kind: string;
  version: string;
  size: number;
  installedAt: number;
  packageId?: string;
  rootPath?: string;
  files?: string[];
  fileEntries?: { path: string; sha256: string; size: number }[];
  verified?: boolean;
  [key: string]: unknown;
}

export const TALKREADY_TABLE_NAMES = [
  'users',
  'noteSets',
  'chunks',
  'questions',
  'sessions',
  'answers',
  'codeAttempts',
  'resumes',
  'progress',
  'srsCards',
  'badges',
  'chatThreads',
  'chatMessages',
  'packs',
] as const;

export type TalkReadyTableName = (typeof TALKREADY_TABLE_NAMES)[number];

export class TalkReadyDatabase extends Dexie {
  users!: Table<UserRow, ID>;
  noteSets!: Table<OwnedRow, ID>;
  chunks!: Table<OwnedRow, ID>;
  questions!: Table<OwnedRow, ID>;
  sessions!: Table<OwnedRow, ID>;
  answers!: Table<OwnedRow, ID>;
  codeAttempts!: Table<OwnedRow, ID>;
  resumes!: Table<OwnedRow, ID>;
  progress!: Table<ProgressRow, [ID, string]>;
  srsCards!: Table<OwnedRow, ID>;
  badges!: Table<OwnedRow, ID>;
  chatThreads!: Table<OwnedRow, ID>;
  chatMessages!: Table<OwnedRow, ID>;
  packs!: Table<PackRow, string>;

  constructor() {
    super('talkready');
    this.version(1).stores({
      users: 'id, &username',
      noteSets: 'id, userId, source',
      chunks: 'id, noteSetId, topic',
      questions: 'id, chunkId, type, difficulty, lastAskedSession',
      sessions: 'id, userId, startedAt, mode, status',
      answers: 'id, sessionId, questionId',
      codeAttempts: 'id, userId, sessionId, language, createdAt',
      resumes: 'id, userId, createdAt',
      progress: '[userId+topic], userId, dueAt',
      srsCards: 'id, userId, dueAt',
      badges: 'id, userId, badgeKey',
      chatThreads: 'id',
      chatMessages: 'id, threadId, createdAt',
      packs: 'id, kind',
    });

    // Future schema changes belong in db.version(2).stores(...).upgrade(...).
  }
}

export const db = new TalkReadyDatabase();

export async function inDatabaseTransaction<T>(operation: () => Promise<T>): Promise<T> {
  return db.transaction('rw', db.tables, operation);
}

export async function clearAllTables(): Promise<void> {
  await inDatabaseTransaction(async () => {
    await Promise.all(db.tables.map((table) => table.clear()));
  });
}
