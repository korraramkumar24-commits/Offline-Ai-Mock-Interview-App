import { AppError, type CodeResult, type ID } from '../../contracts';
import {
  getDecrypted,
  putEncrypted,
  requireActiveSession,
  type EncryptedRecord,
} from '../core/crypto';
import { db, type OwnedRow, type TalkReadyDatabase } from '../core/db';

export interface CodeAttemptRow extends OwnedRow {
  sessionId?: ID;
  language: string;
  createdAt: number;
  source_code: string;
  result_json: CodeResult;
  offline: boolean;
}

export type CodeAttemptSummary = Pick<
  CodeAttemptRow,
  'id' | 'sessionId' | 'language' | 'createdAt' | 'result_json' | 'offline'
>;

export type NewCodeAttempt = Pick<
  CodeAttemptRow,
  'id' | 'sessionId' | 'language' | 'createdAt' | 'source_code' | 'result_json' | 'offline'
>;

export class CodeRepo {
  private readonly database: TalkReadyDatabase;

  constructor(database = db) {
    this.database = database;
  }

  async add(attempt: NewCodeAttempt): Promise<void> {
    const { userId } = requireActiveSession();
    const user = await this.database.users.get(userId);
    if (!user) throw new AppError('NOT_FOUND', 'Profile not found');
    const row: CodeAttemptRow = { ...attempt, userId };
    const stored = user.isGuest
      ? row
      : await putEncrypted<CodeAttemptRow, 'source_code'>(row, ['source_code']);
    try {
      await this.database.codeAttempts.add(stored as unknown as OwnedRow);
    } catch {
      throw new AppError('STORAGE_FULL', 'Code attempt could not be saved');
    }
  }

  async countOfflineSuccesses(): Promise<number> {
    const { userId } = requireActiveSession();
    const rows = await this.database.codeAttempts.where('userId').equals(userId).toArray();
    return rows.filter((row) => {
      const result = row.result_json as CodeResult | undefined;
      if (!result) return false;
      return row.offline === true && result.total > 0 && result.passed === result.total;
    }).length;
  }

  async removeForSession(sessionId: ID): Promise<void> {
    const { userId } = requireActiveSession();
    const rows = await this.database.codeAttempts.where('sessionId').equals(sessionId).toArray();
    await this.database.codeAttempts.bulkDelete(
      rows.filter((row) => row.userId === userId).map((row) => row.id),
    );
  }

  async listSummariesForSession(sessionId: ID): Promise<CodeAttemptSummary[]> {
    const { userId } = requireActiveSession();
    const session = await this.database.sessions.get(sessionId);
    if (!session || session.userId !== userId) {
      throw new AppError('NOT_FOUND', 'Interview session was not found');
    }
    const rows = await this.database.codeAttempts.where('sessionId').equals(sessionId).toArray();
    return rows
      .filter((row) => row.userId === userId)
      .sort((left, right) => Number(left.createdAt) - Number(right.createdAt))
      .map((row) => ({
        id: String(row.id),
        sessionId: String(row.sessionId),
        language: String(row.language),
        createdAt: Number(row.createdAt),
        result_json: row.result_json as CodeResult,
        offline: row.offline === true,
      }));
  }

  async get(id: ID): Promise<CodeAttemptRow> {
    const { userId } = requireActiveSession();
    const [row, owner] = await Promise.all([
      this.database.codeAttempts.get(id),
      this.database.users.get(userId),
    ]);
    if (!row || row.userId !== userId) throw new AppError('NOT_FOUND', 'Code attempt was not found');
    if (!owner) throw new AppError('NOT_FOUND', 'Profile not found');
    if (owner.isGuest) return row as unknown as CodeAttemptRow;
    return getDecrypted<CodeAttemptRow, 'source_code'>(
      row as unknown as EncryptedRecord<CodeAttemptRow, 'source_code'>,
      ['source_code'],
    );
  }
}
