import { AppError, type AuthApi, type Settings, type Unsub, type UserProfile } from '../../contracts';
import type { EventBus } from '../../contracts/events';
import {
  activateSession,
  clearActiveSession,
  decodeBase64,
  deriveKEK,
  encodeBase64,
  generateDEK,
  requireActiveSession,
  rewrapDEK,
  unwrapDEK,
  wrapDEK,
} from '../core/crypto';
import type { UserRow } from '../core/db';
import { AuthRepo, type AuthCredentialRecord } from '../core/AuthRepo';
import { DEFAULT_SETTINGS } from '../core/SettingsRepo';

const ITERATIONS = 600_000;
const INVALID_CREDENTIALS_MESSAGE = 'Invalid username or password';
const MAX_LOCKOUT_MS = 60_000;
const RECOVERY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const memoryLockouts = new Map<string, LockoutRecord>();

export function clearAllLockouts(): void {
  memoryLockouts.clear();
}

interface LockoutRecord {
  failures: number;
  lockedUntil: number;
}

function randomBytes(length: number): Uint8Array {
  return globalThis.crypto.getRandomValues(new Uint8Array(length));
}

function randomRecoveryKey(): string {
  const bytes = randomBytes(24);
  return [...bytes]
    .map((byte) => RECOVERY_ALPHABET[byte % RECOVERY_ALPHABET.length])
    .join('');
}

function authStorageKey(username: string): string {
  return `talkready:auth:lockout:${encodeURIComponent(username)}`;
}

function readLockout(username: string): LockoutRecord {
  const key = authStorageKey(username);
  try {
    const stored = globalThis.localStorage?.getItem(key);
    if (stored) return JSON.parse(stored) as LockoutRecord;
  } catch {
    // The in-memory fallback keeps lockout functional when storage is unavailable.
  }
  return memoryLockouts.get(key) ?? { failures: 0, lockedUntil: 0 };
}

function writeLockout(username: string, value: LockoutRecord): void {
  const key = authStorageKey(username);
  memoryLockouts.set(key, value);
  try {
    globalThis.localStorage?.setItem(key, JSON.stringify(value));
  } catch {
    // The in-memory fallback keeps lockout functional when storage is unavailable.
  }
}

function clearLockout(username: string): void {
  const key = authStorageKey(username);
  memoryLockouts.delete(key);
  try {
    globalThis.localStorage?.removeItem(key);
  } catch {
    // No action is needed when local storage is unavailable.
  }
}

function cleanUsername(username: string): string {
  return username.trim().toLocaleLowerCase();
}

function profileFromRow(row: UserRow): UserProfile {
  return {
    id: row.id,
    username: row.username,
    displayName: row.displayName,
    createdAt: row.createdAt,
    isGuest: row.isGuest,
  };
}

export class AuthService implements AuthApi {
  private readonly credentials: AuthRepo;
  private readonly events: EventBus | undefined;
  private profile: UserProfile | null = null;
  private readonly lockListeners = new Set<(locked: boolean) => void>();
  private idleTimer: ReturnType<typeof setTimeout> | undefined;
  private hiddenTimer: ReturnType<typeof setTimeout> | undefined;
  private hiddenAt: number | undefined;
  private autoLockMinutes = DEFAULT_SETTINGS.autoLockMin;

  constructor(
    credentials = new AuthRepo(),
    events?: EventBus,
  ) {
    this.credentials = credentials;
    this.events = events;
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.handleVisibilityChange);
      document.addEventListener('pointerdown', this.handleActivity);
      document.addEventListener('keydown', this.handleActivity);
    }
  }

  async register(
    usernameInput: string,
    password: string,
    displayName?: string,
  ): Promise<{ profile: UserProfile; recoveryKey: string }> {
    const username = cleanUsername(usernameInput);
    if (!username || password.length < 8) {
      throw new AppError('VALIDATION', 'Username is required and password must be at least 8 characters');
    }
    if (username === 'guest') {
      throw new AppError('VALIDATION', 'That username is reserved');
    }
    if (await this.credentials.findByUsername(username)) {
      throw new AppError('VALIDATION', 'A profile with that username already exists');
    }

    const saltBytes = randomBytes(16);
    const salt = encodeBase64(saltBytes);
    const recoveryKey = randomRecoveryKey();
    const dek = await generateDEK();
    const passwordKek = await deriveKEK(password, saltBytes, ITERATIONS);
    const recoveryKek = await deriveKEK(recoveryKey, saltBytes, ITERATIONS);
    const passwordWrappedDek = await wrapDEK(dek, passwordKek);
    const recoveryWrappedDek = await wrapDEK(dek, recoveryKek);
    const profile: UserProfile = {
      id: crypto.randomUUID(),
      username,
      displayName: displayName?.trim() || username,
      createdAt: Date.now(),
      isGuest: false,
    };

    const rawDek = new Uint8Array(await crypto.subtle.exportKey('raw', dek));
    const activeDek = await crypto.subtle.importKey(
      'raw',
      rawDek,
      { name: 'AES-GCM' },
      false,
      ['encrypt', 'decrypt'],
    );
    rawDek.fill(0);

    await this.credentials.createUser(
      profile,
      { salt, iterations: ITERATIONS, passwordWrappedDek, recoveryWrappedDek },
      DEFAULT_SETTINGS,
    );
    this.unlock(profile, activeDek, DEFAULT_SETTINGS);
    return { profile, recoveryKey };
  }

  async login(usernameInput: string, password: string): Promise<UserProfile> {
    const username = cleanUsername(usernameInput);
    this.throwIfLocked(username);
    const row = await this.credentials.findByUsername(username);
    if (!row?.salt || !row.passwordWrappedDek || !row.iterations) {
      this.recordFailure(username);
      throw new AppError('AUTH_INVALID', INVALID_CREDENTIALS_MESSAGE);
    }

    let dek: CryptoKey;
    try {
      const kek = await deriveKEK(password, decodeBase64(row.salt), row.iterations);
      dek = await unwrapDEK(row.passwordWrappedDek, kek);
    } catch {
      this.recordFailure(username);
      throw new AppError('AUTH_INVALID', INVALID_CREDENTIALS_MESSAGE);
    }

    clearLockout(username);
    const profile = profileFromRow(row);
    const userSettings = { ...DEFAULT_SETTINGS, ...row.settings };
    this.unlock(profile, dek, userSettings);
    return profile;
  }

  async loginWithRecoveryKey(
    usernameInput: string,
    recoveryKey: string,
    newPassword: string,
  ): Promise<UserProfile> {
    const username = cleanUsername(usernameInput);
    this.throwIfLocked(username);
    if (newPassword.length < 8) {
      throw new AppError('VALIDATION', 'Password must be at least 8 characters');
    }
    const row = await this.credentials.findByUsername(username);
    if (!row?.salt || !row.recoveryWrappedDek || !row.iterations) {
      this.recordFailure(username);
      throw new AppError('AUTH_INVALID', INVALID_CREDENTIALS_MESSAGE);
    }

    const salt = decodeBase64(row.salt);
    let dek: CryptoKey;
    let passwordWrappedDek: AuthCredentialRecord['passwordWrappedDek'];
    try {
      const recoveryKek = await deriveKEK(recoveryKey, salt, row.iterations);
      dek = await unwrapDEK(row.recoveryWrappedDek, recoveryKek);
      const newPasswordKek = await deriveKEK(newPassword, salt, row.iterations);
      passwordWrappedDek = await rewrapDEK(row.recoveryWrappedDek, recoveryKek, newPasswordKek);
    } catch {
      this.recordFailure(username);
      throw new AppError('AUTH_INVALID', INVALID_CREDENTIALS_MESSAGE);
    }

    await this.credentials.updatePasswordWrap(row.id, passwordWrappedDek);
    clearLockout(username);
    const profile = profileFromRow(row);
    this.unlock(profile, dek, { ...DEFAULT_SETTINGS, ...row.settings });
    return profile;
  }

  async guest(): Promise<UserProfile> {
    const guestDefaults: UserProfile = {
      id: 'guest',
      username: 'guest',
      displayName: 'Guest',
      createdAt: Date.now(),
      isGuest: true,
    };
    const row = await this.credentials.ensureGuest(guestDefaults, DEFAULT_SETTINGS);
    const profile = profileFromRow(row);
    this.unlock(profile, null, { ...DEFAULT_SETTINGS, ...row.settings });
    return profile;
  }

  lock(): void {
    if (this.isUnlocked()) clearActiveSession();
    this.profile = null;
    this.clearAutoLockTimers();
    this.emitLockChange(true);
  }

  isUnlocked(): boolean {
    if (!this.profile) return false;
    try {
      return requireActiveSession().userId === this.profile.id;
    } catch {
      return false;
    }
  }

  current(): UserProfile | null {
    return this.isUnlocked() ? this.profile : null;
  }

  async listProfiles(): Promise<Pick<UserProfile, 'id' | 'username' | 'displayName'>[]> {
    return this.credentials.listProfiles();
  }

  lockoutRemainingMs(username: string): number {
    return Math.max(0, readLockout(cleanUsername(username)).lockedUntil - Date.now());
  }

  onLockChange(fn: (locked: boolean) => void): Unsub {
    this.lockListeners.add(fn);
    return () => this.lockListeners.delete(fn);
  }

  touch(): void {
    if (this.isUnlocked()) this.armInactivityTimer();
  }

  setAutoLockMinutes(minutes: number): void {
    this.autoLockMinutes = minutes;
    this.armInactivityTimer();
  }

  dispose(): void {
    this.lock();
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.handleVisibilityChange);
      document.removeEventListener('pointerdown', this.handleActivity);
      document.removeEventListener('keydown', this.handleActivity);
    }
  }

  private unlock(profile: UserProfile, dek: CryptoKey | null, settings: Settings): void {
    this.profile = profile;
    this.autoLockMinutes = settings.autoLockMin;
    activateSession(profile.id, dek);
    this.armInactivityTimer();
    this.emitLockChange(false);
  }

  private throwIfLocked(username: string): void {
    const remaining = this.lockoutRemainingMs(username);
    if (remaining > 0) {
      throw new AppError('AUTH_LOCKED', `Too many attempts. Try again in ${Math.ceil(remaining / 1000)}s`);
    }
  }

  private recordFailure(username: string): void {
    const previous = readLockout(username);
    const failures = previous.failures + 1;
    const delay = Math.min(1_000 * 2 ** (failures - 1), MAX_LOCKOUT_MS);
    writeLockout(username, { failures, lockedUntil: Date.now() + delay });
  }

  private emitLockChange(locked: boolean): void {
    this.events?.emit('LOCK_CHANGED', { locked });
    this.lockListeners.forEach((listener) => listener(locked));
  }

  private armInactivityTimer(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    if (!this.profile || this.autoLockMinutes <= 0 || typeof window === 'undefined') return;
    this.idleTimer = setTimeout(() => this.lock(), this.autoLockMinutes * 60_000);
  }

  private clearAutoLockTimers(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    if (this.hiddenTimer) clearTimeout(this.hiddenTimer);
    this.idleTimer = undefined;
    this.hiddenTimer = undefined;
    this.hiddenAt = undefined;
  }

  private readonly handleVisibilityChange = (): void => {
    if (document.visibilityState === 'hidden') {
      this.hiddenAt = Date.now();
      if (this.hiddenTimer) clearTimeout(this.hiddenTimer);
      this.hiddenTimer = setTimeout(() => this.lock(), 120_000);
      return;
    }
    if (this.hiddenTimer) clearTimeout(this.hiddenTimer);
    this.hiddenTimer = undefined;
    if (this.hiddenAt !== undefined && Date.now() - this.hiddenAt >= 120_000) {
      this.lock();
      return;
    }
    this.hiddenAt = undefined;
    this.touch();
  };

  private readonly handleActivity = (): void => {
    this.touch();
  };
}
