import { AppError, type AnswerRecord, type ID } from '../../contracts';
import {
  getDecrypted,
  putEncrypted,
  requireActiveSession,
  type EncryptedRecord,
} from './crypto';
import { db, type OwnedRow, type TalkReadyDatabase } from './db';

export interface AnswerRow extends OwnedRow {
  sessionId: ID;
  questionId: ID;
  question: AnswerRecord['question'];
  transcript: string;
  feedback_json: string;
  audioMs: number;
  score: AnswerRecord['score'];
  followupOf?: ID;
  createdAt: number;
}

function toAnswer(row: AnswerRow): AnswerRecord {
  return {
    id: row.id,
    sessionId: row.sessionId,
    question: row.question,
    transcript: row.transcript,
    audioMs: row.audioMs,
    score: row.score,
    coaching: JSON.parse(row.feedback_json) as AnswerRecord['coaching'],
    ...(row.followupOf ? { followupOf: row.followupOf } : {}),
    createdAt: row.createdAt,
  };
}

export class AnswerRepo {
  private readonly database: TalkReadyDatabase;

  constructor(database = db) {
    this.database = database;
  }

  async add(answer: AnswerRecord): Promise<void> {
    const { userId } = requireActiveSession();
    const [user, session] = await Promise.all([
      this.database.users.get(userId),
      this.database.sessions.get(answer.sessionId),
    ]);
    if (!user || !session || session.userId !== userId) {
      throw new AppError('NOT_FOUND', 'Interview session was not found');
    }
    const row: AnswerRow = {
      id: answer.id,
      userId,
      sessionId: answer.sessionId,
      questionId: answer.question.id,
      question: answer.question,
      transcript: answer.transcript,
      feedback_json: JSON.stringify(answer.coaching),
      audioMs: answer.audioMs,
      score: answer.score,
      ...(answer.followupOf ? { followupOf: answer.followupOf } : {}),
      createdAt: answer.createdAt,
    };
    const stored = user.isGuest
      ? row
      : await putEncrypted<AnswerRow, 'transcript' | 'feedback_json'>(
        row,
        ['transcript', 'feedback_json'],
      );
    try {
      await this.database.answers.add(stored as unknown as OwnedRow);
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError('STORAGE_FULL', 'Answer could not be saved');
    }
  }

  async get(answerId: ID): Promise<AnswerRecord> {
    const { userId } = requireActiveSession();
    const [row, user] = await Promise.all([
      this.database.answers.get(answerId),
      this.database.users.get(userId),
    ]);
    if (!row || row.userId !== userId) throw new AppError('NOT_FOUND', 'Answer was not found');
    if (!user) throw new AppError('NOT_FOUND', 'Profile not found');
    const decoded = user.isGuest
      ? row as unknown as AnswerRow
      : await getDecrypted<AnswerRow, 'transcript' | 'feedback_json'>(
        row as unknown as EncryptedRecord<AnswerRow, 'transcript' | 'feedback_json'>,
        ['transcript', 'feedback_json'],
      );
    return toAnswer(decoded);
  }

  async listForSession(sessionId: ID): Promise<AnswerRecord[]> {
    const { userId } = requireActiveSession();
    const [session, user] = await Promise.all([
      this.database.sessions.get(sessionId),
      this.database.users.get(userId),
    ]);
    if (!session || session.userId !== userId) {
      throw new AppError('NOT_FOUND', 'Interview session was not found');
    }
    if (!user) throw new AppError('NOT_FOUND', 'Profile not found');
    const rows = await this.database.answers.where('sessionId').equals(sessionId).toArray();
    const owned = rows.filter((row) => row.userId === userId);
    const decoded = user.isGuest
      ? owned as unknown as AnswerRow[]
      : await Promise.all(owned.map((row) => getDecrypted<
        AnswerRow,
        'transcript' | 'feedback_json'
      >(
        row as unknown as EncryptedRecord<AnswerRow, 'transcript' | 'feedback_json'>,
        ['transcript', 'feedback_json'],
      )));
    return decoded.sort((left, right) => left.createdAt - right.createdAt).map(toAnswer);
  }
}
