import { AppError, type Settings, type UserProfile } from '../../contracts';
import { db, type UserRow, type WrappedKey } from './db';

export interface AuthCredentialRecord extends UserRow {
  salt: string;
  iterations: number;
  passwordWrappedDek: WrappedKey;
  recoveryWrappedDek: WrappedKey;
}

export class AuthRepo {
  private readonly database: typeof db;

  constructor(database = db) {
    this.database = database;
  }

  async createUser(
    user: UserProfile,
    credentials: Omit<AuthCredentialRecord, keyof UserProfile | 'settings'>,
    settings: Settings,
  ): Promise<void> {
    try {
      await this.database.users.add({ ...user, ...credentials, settings });
    } catch (error) {
      if (error instanceof Error && error.name === 'ConstraintError') {
        throw new AppError('VALIDATION', 'A profile with that username already exists');
      }
      throw new AppError('INTERNAL', 'Profile could not be created');
    }
  }

  async ensureGuest(user: UserProfile, settings: Settings): Promise<UserRow> {
    const existing = await this.database.users.get(user.id);
    if (existing) {
      if (!existing.isGuest) throw new AppError('VALIDATION', 'Guest profile identifier is reserved');
      return existing;
    }
    try {
      await this.database.users.add({ ...user, settings });
    } catch (error) {
      if (!(error instanceof Error) || error.name !== 'ConstraintError') {
        throw new AppError('INTERNAL', 'Guest profile could not be created');
      }
    }
    const created = await this.database.users.get(user.id);
    if (!created || !created.isGuest) throw new AppError('INTERNAL', 'Guest profile could not be loaded');
    return created;
  }

  async findByUsername(username: string): Promise<AuthCredentialRecord | undefined> {
    const row = await this.database.users.where('username').equals(username).first();
    return row as AuthCredentialRecord | undefined;
  }

  async listProfiles(): Promise<Pick<UserProfile, 'id' | 'username' | 'displayName'>[]> {
    const rows = await this.database.users.toArray();
    return rows.map(({ id, username, displayName }) => ({ id, username, displayName }));
  }

  async updatePasswordWrap(id: string, passwordWrappedDek: WrappedKey): Promise<void> {
    const row = await this.database.users.get(id);
    if (!row || row.isGuest) throw new AppError('NOT_FOUND', 'Profile not found');
    await this.database.users.update(id, { passwordWrappedDek });
  }
}
