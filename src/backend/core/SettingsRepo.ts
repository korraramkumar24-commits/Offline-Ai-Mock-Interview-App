import { AppError, type Settings } from '../../contracts';
import { requireActiveSession } from './crypto';
import { db, type UserRow } from './db';

export const DEFAULT_SETTINGS: Settings = {
  silenceMs: 1800,
  ttsSpeed: 1,
  fontScale: 1,
  highContrast: false,
  recordAudio: false,
  language: 'en',
  autoLockMin: 15,
};

export class SettingsRepo {
  private readonly database: typeof db;

  constructor(database = db) {
    this.database = database;
  }

  async get(): Promise<Settings> {
    const { userId } = requireActiveSession();
    const user = await this.database.users.get(userId);
    if (!user) throw new AppError('NOT_FOUND', 'Profile not found');
    return { ...DEFAULT_SETTINGS, ...user.settings };
  }

  async update(patch: Partial<Settings>): Promise<Settings> {
    const { userId } = requireActiveSession();
    const user = await this.database.users.get(userId);
    if (!user) throw new AppError('NOT_FOUND', 'Profile not found');
    const settings = { ...DEFAULT_SETTINGS, ...user.settings, ...patch };
    await this.database.users.update(userId, { settings } satisfies Partial<UserRow>);
    return settings;
  }
}
