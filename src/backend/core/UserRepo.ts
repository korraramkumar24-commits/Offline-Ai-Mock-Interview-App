import { AppError, type Settings, type UserProfile } from '../../contracts';
import { db, type UserRow } from './db';
import { requireActiveSession } from './crypto';

export class UserRepo {
  private readonly database: typeof db;

  constructor(database = db) {
    this.database = database;
  }

  async getCurrent(): Promise<UserRow> {
    const { userId } = requireActiveSession();
    const row = await this.database.users.get(userId);
    if (!row) throw new AppError('NOT_FOUND', 'Profile not found');
    return row;
  }

  async getById(id: string): Promise<UserProfile> {
    const { userId } = requireActiveSession();
    if (id !== userId) throw new AppError('NOT_FOUND', 'Profile not found');
    const row = await this.database.users.get(userId);
    if (!row) throw new AppError('NOT_FOUND', 'Profile not found');
    return this.toProfile(row);
  }

  async updateSettings(settings: Settings): Promise<Settings> {
    const { userId } = requireActiveSession();
    const row = await this.database.users.get(userId);
    if (!row) throw new AppError('NOT_FOUND', 'Profile not found');
    await this.database.users.update(userId, { settings });
    return settings;
  }

  async toCurrentProfile(): Promise<UserProfile> {
    return this.toProfile(await this.getCurrent());
  }

  private toProfile(row: UserRow): UserProfile {
    return {
      id: row.id,
      username: row.username,
      displayName: row.displayName,
      createdAt: row.createdAt,
      isGuest: row.isGuest,
    };
  }
}
