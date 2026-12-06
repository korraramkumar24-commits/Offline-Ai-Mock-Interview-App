import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppError } from '../../src/contracts';
import { createBackend } from '../../src/backend';
import { getDecrypted, putEncrypted, requireActiveSession } from '../../src/backend/core/crypto';
import { clearAllTables, db, type OwnedRow } from '../../src/backend/core/db';
import type { EncryptedRecord } from '../../src/backend/core/crypto';
import type { WrappedKey } from '../../src/backend/core/db';
import { PackRepo } from '../../src/backend/core/PackRepo';
import { UserRepo } from '../../src/backend/core/UserRepo';
import { clearAllLockouts } from '../../src/backend/auth/AuthService';

describe('real AuthService and local storage', () => {
  const backends: ReturnType<typeof createBackend>[] = [];

  const createRealBackend = () => {
    const backend = createBackend({ useMock: false });
    backends.push(backend);
    return backend;
  };

  beforeEach(async () => {
    await clearAllTables();
    clearAllLockouts();
  });

  afterEach(() => {
    backends.splice(0).forEach((backend) => backend.auth.lock());
    vi.useRealTimers();
  });

  it('registers and logs in with a non-extractable in-memory key', async () => {
    const backend = createRealBackend();
    const username = `roundtrip-${crypto.randomUUID()}`;
    const { profile, recoveryKey } = await backend.auth.register(username, 'strong-password');
    expect(recoveryKey).toHaveLength(24);

    const stored = await db.users.get(profile.id);
    expect(stored?.salt).toBeTruthy();
    expect(stored?.iterations).toBe(600_000);
    expect(stored?.passwordWrappedDek).toBeTruthy();
    expect(stored?.recoveryWrappedDek).toBeTruthy();
    expect(JSON.stringify(stored)).not.toContain('strong-password');
    expect(JSON.stringify(stored)).not.toContain(recoveryKey);
    expect(requireActiveSession()).toEqual({ userId: profile.id });

    backend.auth.lock();
    await expect(backend.auth.login(username, 'strong-password')).resolves.toMatchObject({
      id: profile.id,
    });
  });

  it('uses the same AUTH_INVALID message for unknown users and wrong passwords', async () => {
    const backend = createRealBackend();
    const username = `invalid-${crypto.randomUUID()}`;
    await backend.auth.register(username, 'strong-password');
    backend.auth.lock();
    const wrongPassword = backend.auth.login(username, 'wrong-password');
    const unknownUser = backend.auth.login(`unknown-${crypto.randomUUID()}`, 'wrong-password');
    const [wrongError, unknownError] = await Promise.all([
      wrongPassword.catch((error: unknown) => error),
      unknownUser.catch((error: unknown) => error),
    ]);
    expect(wrongError).toMatchObject({ code: 'AUTH_INVALID' });
    expect(unknownError).toMatchObject({ code: 'AUTH_INVALID' });
    expect((wrongError as AppError).message).toBe((unknownError as AppError).message);
  });

  it('applies exponential lockout delays per username', async () => {
    const backend = createRealBackend();
    await backend.auth.listProfiles();
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    const username = `lockout-${crypto.randomUUID()}`;
    await expect(backend.auth.login(username, 'wrong-password')).rejects.toMatchObject({
      code: 'AUTH_INVALID',
    });
    expect(backend.auth.lockoutRemainingMs(username)).toBe(1_000);
    await expect(backend.auth.login(username, 'wrong-password')).rejects.toMatchObject({
      code: 'AUTH_LOCKED',
    });
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(backend.auth.login(username, 'wrong-password')).rejects.toMatchObject({
      code: 'AUTH_INVALID',
    });
    expect(backend.auth.lockoutRemainingMs(username)).toBe(2_000);
  }, 15_000);

  it('recovers a profile and accepts the replacement password', async () => {
    const backend = createRealBackend();
    const username = `recovery-${crypto.randomUUID()}`;
    const registered = await backend.auth.register(username, 'first-password');
    backend.auth.lock();
    await expect(
      backend.auth.loginWithRecoveryKey(username, registered.recoveryKey, 'second-password'),
    ).resolves.toMatchObject({ id: registered.profile.id });
    backend.auth.lock();
    await expect(backend.auth.login(username, 'second-password')).resolves.toMatchObject({
      id: registered.profile.id,
    });
  });

  it('isolates user settings and repository reads', async () => {
    const backend = createRealBackend();
    const first = await backend.auth.register(`first-${crypto.randomUUID()}`, 'first-password');
    await backend.settings.update({ highContrast: true });
    backend.auth.lock();

    const second = await backend.auth.register(`second-${crypto.randomUUID()}`, 'second-password');
    expect(await backend.settings.get()).toMatchObject({ highContrast: false });
    await expect(new UserRepo().getById(first.profile.id)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(second.profile.id).not.toBe(first.profile.id);
  });

  it('encrypts sensitive fields at rest and rejects decryption after lock', async () => {
    const backend = createRealBackend();
    const { profile } = await backend.auth.register(
      `encrypted-${crypto.randomUUID()}`,
      'strong-password',
    );
    type SecureSession = { id: string; userId: string; transcript: string };
    const encrypted = await putEncrypted<SecureSession, 'transcript'>(
      { id: 'session-secure', userId: profile.id, transcript: 'private transcript content' },
      ['transcript'],
    );
    await db.sessions.put(encrypted as OwnedRow);

    const stored = await db.sessions.get('session-secure');
    expect(JSON.stringify(stored)).not.toContain('private transcript content');
    const encryptedFromDb: EncryptedRecord<SecureSession, 'transcript'> = {
      id: 'session-secure',
      userId: profile.id,
      transcript: stored?.transcript as WrappedKey,
    };
    expect(await getDecrypted(encryptedFromDb, ['transcript'])).toMatchObject({
      transcript: 'private transcript content',
    });

    backend.auth.lock();
    await expect(getDecrypted(encryptedFromDb, ['transcript'])).rejects.toMatchObject({
      code: 'NOT_UNLOCKED',
    });
  });

  it('exports and restores all user data in an encrypted JSON file', async () => {
    const backend = createRealBackend();
    const { profile } = await backend.auth.register(
      `backup-${crypto.randomUUID()}`,
      'strong-password',
    );
    await backend.settings.update({ language: 'hi', fontScale: 1.25 });
    const backup = await backend.settings.exportData('backup-passphrase');
    const contents = await backup.text();
    expect(contents).not.toContain('backup-passphrase');
    expect(contents).not.toContain(profile.username);

    await backend.settings.update({ language: 'te', fontScale: 1 });
    await backend.settings.importData(
      new File([contents], 'talkready-backup.json', { type: 'application/json' }),
      'backup-passphrase',
    );
    await expect(backend.settings.get()).resolves.toMatchObject({
      language: 'hi',
      fontScale: 1.25,
    });
  });

  it('rejects repository access after lock', async () => {
    const backend = createRealBackend();
    await backend.auth.register(`locked-${crypto.randomUUID()}`, 'strong-password');
    backend.auth.lock();
    await expect(backend.settings.get()).rejects.toMatchObject({ code: 'NOT_UNLOCKED' });
  });

  it('supports an unencrypted guest profile and broadcasts lock changes', async () => {
    const backend = createRealBackend();
    const lockChanges: boolean[] = [];
    const unsubscribe = backend.auth.onLockChange((locked) => lockChanges.push(locked));
    const guest = await backend.auth.guest();
    expect(guest).toMatchObject({ id: 'guest', isGuest: true });
    expect(await db.users.get('guest')).toMatchObject({ isGuest: true });
    expect(backend.auth.isUnlocked()).toBe(true);

    backend.auth.lock();
    unsubscribe();
    expect(backend.auth.current()).toBeNull();
    expect(lockChanges).toEqual([false, true]);
  });

  it('requires an unlocked user for pack repository operations', async () => {
    const backend = createRealBackend();
    const packs = new PackRepo();
    await expect(packs.list()).rejects.toMatchObject({ code: 'NOT_UNLOCKED' });

    await backend.auth.register(`packs-${crypto.randomUUID()}`, 'strong-password');
    await backend.packs.importFile(new File(['pack-data'], 'phrasebank.zip'));
    await expect(backend.packs.list()).resolves.toMatchObject([
      { id: 'phrasebank.zip', kind: 'phrasebank' },
    ]);
    await expect(backend.packs.requestPersistence()).resolves.toBe(false);
    await expect(backend.packs.readiness()).resolves.toMatchObject({
      offlineReady: false,
      missing: expect.arrayContaining(['pack:wasm']),
    });
    await expect(backend.packs.storage()).resolves.toMatchObject({
      usage: expect.any(Number),
      quota: expect.any(Number),
      persisted: false,
    });
    await backend.packs.remove('phrasebank.zip');
    await expect(backend.packs.list()).resolves.toEqual([]);
  });

  it('erases IndexedDB and locks the active profile', async () => {
    const backend = createRealBackend();
    await backend.auth.register(`erase-${crypto.randomUUID()}`, 'strong-password');
    await backend.settings.eraseAll();

    expect(backend.auth.isUnlocked()).toBe(false);
    expect(await db.users.count()).toBe(0);
    expect(await db.packs.count()).toBe(0);
  });
});
