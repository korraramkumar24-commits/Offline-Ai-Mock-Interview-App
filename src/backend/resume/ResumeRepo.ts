import { AppError, type ID, type ResumeAnalysis } from '../../contracts';
import {
  getDecrypted,
  putEncrypted,
  requireActiveSession,
  type EncryptedRecord,
} from '../core/crypto';
import { db, type OwnedRow, type TalkReadyDatabase } from '../core/db';

export interface ResumeRow extends OwnedRow {
  fileName: string;
  atsScore: number;
  createdAt: number;
  raw_text: string;
  parsed_json: ResumeAnalysis;
}

export type NewResumeRow = Pick<
  ResumeRow,
  'id' | 'fileName' | 'atsScore' | 'createdAt' | 'raw_text' | 'parsed_json'
>;

export class ResumeRepo {
  private readonly database: TalkReadyDatabase;

  constructor(database = db) {
    this.database = database;
  }

  async add(row: NewResumeRow): Promise<void> {
    const { userId } = requireActiveSession();
    const user = await this.database.users.get(userId);
    if (!user) throw new AppError('NOT_FOUND', 'Profile not found');
    const owned: ResumeRow = { ...row, userId };
    const stored = user.isGuest
      ? owned
      : await putEncrypted<ResumeRow, 'raw_text' | 'parsed_json'>(
        owned,
        ['raw_text', 'parsed_json'],
      );
    try {
      await this.database.resumes.add(stored as unknown as OwnedRow);
    } catch {
      throw new AppError('STORAGE_FULL', 'Resume analysis could not be saved');
    }
  }

  async list(): Promise<{ id: ID; fileName: string; atsScore: number; createdAt: number }[]> {
    const { userId } = requireActiveSession();
    const rows = await this.database.resumes.where('userId').equals(userId).toArray();
    return rows
      .sort((left, right) => Number(right.createdAt) - Number(left.createdAt))
      .map((row) => ({
        id: String(row.id),
        fileName: String(row.fileName ?? ''),
        atsScore: Number(row.atsScore ?? 0),
        createdAt: Number(row.createdAt ?? 0),
      }));
  }

  async get(id: ID): Promise<ResumeAnalysis> {
    return (await this.getDocument(id)).parsed_json;
  }

  async getDocument(id: ID): Promise<ResumeRow> {
    const { userId } = requireActiveSession();
    const [row, owner] = await Promise.all([
      this.database.resumes.get(id),
      this.database.users.get(userId),
    ]);
    if (!row || row.userId !== userId) throw new AppError('NOT_FOUND', 'Resume analysis was not found');
    if (!owner) throw new AppError('NOT_FOUND', 'Profile not found');
    if (owner.isGuest) return row as unknown as ResumeRow;
    return getDecrypted<ResumeRow, 'raw_text' | 'parsed_json'>(
      row as unknown as EncryptedRecord<ResumeRow, 'raw_text' | 'parsed_json'>,
      ['raw_text', 'parsed_json'],
    );
  }

  async remove(id: ID): Promise<void> {
    const { userId } = requireActiveSession();
    const row = await this.database.resumes.get(id);
    if (!row || row.userId !== userId) throw new AppError('NOT_FOUND', 'Resume analysis was not found');
    const prefix = `resume:${userId}:${id}:`;
    await this.database.transaction('rw', this.database.resumes, this.database.questions, async () => {
      const questions = await this.database.questions.toArray();
      await this.database.questions.bulkDelete(
        questions
          .filter((question) => question.userId === userId && String(question.id).startsWith(prefix))
          .map((question) => question.id),
      );
      await this.database.resumes.delete(id);
    });
  }
}
