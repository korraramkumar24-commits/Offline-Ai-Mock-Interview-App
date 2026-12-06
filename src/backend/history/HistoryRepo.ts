import { AppError, type ID } from '../../contracts';
import { requireActiveSession } from '../core/crypto';
import { db, type TalkReadyDatabase } from '../core/db';

export class HistoryRepo {
  private readonly database: TalkReadyDatabase;

  constructor(database = db) {
    this.database = database;
  }

  async removeSession(sessionId: ID): Promise<void> {
    const { userId } = requireActiveSession();
    const session = await this.database.sessions.get(sessionId);
    if (!session || session.userId !== userId) {
      throw new AppError('NOT_FOUND', 'Interview session was not found');
    }
    await this.database.transaction(
      'rw',
      this.database.sessions,
      this.database.answers,
      this.database.codeAttempts,
      async () => {
        const [answers, attempts] = await Promise.all([
          this.database.answers.where('sessionId').equals(sessionId).toArray(),
          this.database.codeAttempts.where('sessionId').equals(sessionId).toArray(),
        ]);
        await this.database.answers.bulkDelete(
          answers.filter((row) => row.userId === userId).map((row) => row.id),
        );
        await this.database.codeAttempts.bulkDelete(
          attempts.filter((row) => row.userId === userId).map((row) => row.id),
        );
        await this.database.sessions.delete(sessionId);
      },
    );
  }
}
