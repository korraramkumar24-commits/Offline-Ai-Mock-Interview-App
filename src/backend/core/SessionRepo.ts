import { AppError, type ID, type Question, type SessionConfig, type SessionSummary } from '../../contracts';
import { getDecrypted, putEncrypted, requireActiveSession, type EncryptedRecord } from './crypto';
import { db, type TalkReadyDatabase, type OwnedRow, type UserRow } from './db';

export interface InterviewSessionRow extends OwnedRow {
  startedAt: number;
  mode: SessionSummary['mode'];
  status: SessionSummary['status'];
  totalScore: number;
  contentAvg: number;
  deliveryAvg: number;
  questionCount: number;
  endedAt?: number;
  config: SessionConfig;
  questionIds: ID[];
  questionPlan?: Question[];
  usedVariants?: string[];
}

export class SessionRepo {
  private readonly database: TalkReadyDatabase;

  constructor(database = db) {
    this.database = database;
  }

  private async owner(): Promise<UserRow> {
    const { userId } = requireActiveSession();
    const user = await this.database.users.get(userId);
    if (!user) throw new AppError('NOT_FOUND', 'Profile not found');
    return user;
  }

  private async store(session: InterviewSessionRow, owner: UserRow): Promise<OwnedRow> {
    return owner.isGuest
      ? session as unknown as OwnedRow
      : await putEncrypted<InterviewSessionRow, 'questionPlan' | 'usedVariants'>(
        session,
        ['questionPlan', 'usedVariants'],
      ) as unknown as OwnedRow;
  }

  async add(session: InterviewSessionRow): Promise<void> {
    const owner = await this.owner();
    try {
      await this.database.sessions.add(await this.store(session, owner));
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError('STORAGE_FULL', 'Interview session could not be saved');
    }
  }

  async get(sessionId: ID): Promise<InterviewSessionRow> {
    const { userId } = requireActiveSession();
    const [row, owner] = await Promise.all([
      this.database.sessions.get(sessionId),
      this.database.users.get(userId),
    ]);
    if (!row || row.userId !== userId) {
      throw new AppError('NOT_FOUND', 'Interview session was not found');
    }
    if (!owner) throw new AppError('NOT_FOUND', 'Profile not found');
    if (owner.isGuest || (!row.questionPlan && !row.usedVariants)) {
      return row as unknown as InterviewSessionRow;
    }
    return getDecrypted<InterviewSessionRow, 'questionPlan' | 'usedVariants'>(
      row as unknown as EncryptedRecord<InterviewSessionRow, 'questionPlan' | 'usedVariants'>,
      ['questionPlan', 'usedVariants'],
    );
  }

  async update(sessionId: ID, patch: Partial<InterviewSessionRow>): Promise<void> {
    const row = await this.get(sessionId);
    const owner = await this.owner();
    try {
      await this.database.sessions.put(await this.store({ ...row, ...patch }, owner));
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError('STORAGE_FULL', 'Interview session could not be updated');
    }
  }

  async latestInProgress(): Promise<InterviewSessionRow | null> {
    const { userId } = requireActiveSession();
    const rows = await this.database.sessions.where('userId').equals(userId).toArray();
    const latest = rows
      .filter((row) => row.status === 'in_progress')
      .sort((left, right) => Number(right.startedAt) - Number(left.startedAt))[0];
    return latest ? this.get(String(latest.id)) : null;
  }

  async listAll(): Promise<InterviewSessionRow[]> {
    const { userId } = requireActiveSession();
    const rows = await this.database.sessions.where('userId').equals(userId).toArray();
    const sorted = rows.sort((left, right) => Number(right.startedAt) - Number(left.startedAt));
    return Promise.all(sorted.map((row) => this.get(String(row.id))));
  }

  async recentSessionIds(limit = 3): Promise<ID[]> {
    const { userId } = requireActiveSession();
    const sessions = await this.database.sessions.where('userId').equals(userId).toArray();
    return sessions
      .sort((left, right) => Number(right.startedAt) - Number(left.startedAt))
      .slice(0, limit)
      .map((session) => String(session.id));
  }

  async weakTopics(): Promise<string[]> {
    const { userId } = requireActiveSession();
    const rows = await this.database.progress.where('userId').equals(userId).toArray();
    return rows
      .filter((row) => {
        const mastery = row.mastery ?? row.score;
        return typeof mastery === 'number' && mastery < 60;
      })
      .map((row) => row.topic);
  }

  async dueTopics(now = Date.now()): Promise<string[]> {
    const { userId } = requireActiveSession();
    const rows = await this.database.srsCards.where('userId').equals(userId).toArray();
    return rows
      .filter((row) => typeof row.dueAt === 'number' && row.dueAt <= now)
      .map((row) => typeof row.topic === 'string' ? row.topic : '')
      .filter(Boolean);
  }
}
