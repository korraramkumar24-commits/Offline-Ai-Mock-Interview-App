import { AppError, type Settings, type SettingsApi } from '../../contracts';
import { clearActiveSession, decodeBase64, deriveKEK, requireActiveSession, toArrayBuffer } from './crypto';
import { encodeBase64 } from './crypto';
import { BackupRepo } from './BackupRepo';
import { SettingsRepo } from './SettingsRepo';
import { clearAllLockouts, type AuthService } from '../auth/AuthService';

const EXPORT_VERSION = 1;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export class SettingsService implements SettingsApi {
  private readonly repo: SettingsRepo;
  private readonly backup: BackupRepo;
  private readonly auth: AuthService | undefined;

  constructor(
    repo = new SettingsRepo(),
    auth?: AuthService,
    backup = new BackupRepo(),
  ) {
    this.repo = repo;
    this.auth = auth;
    this.backup = backup;
  }

  get(): Promise<Settings> {
    return this.repo.get();
  }

  async update(patch: Partial<Settings>): Promise<Settings> {
    const updated = await this.repo.update(patch);
    this.auth?.setAutoLockMinutes(updated.autoLockMin);
    return updated;
  }

  async exportData(passphrase: string): Promise<Blob> {
    if (passphrase.length < 8) {
      throw new AppError('VALIDATION', 'Export passphrase must be at least 8 characters');
    }
    requireActiveSession();
    const tables = await this.backup.exportTables();
    const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
    const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
    const kek = await deriveKEK(passphrase, salt);
    const ciphertext = await globalThis.crypto.subtle.encrypt(
      { name: 'AES-GCM', iv },
      kek,
      encoder.encode(JSON.stringify({ version: EXPORT_VERSION, tables })),
    );
    return new Blob(
      [
        JSON.stringify({
          version: EXPORT_VERSION,
          salt: encodeBase64(salt),
          iv: encodeBase64(iv),
          ciphertext: encodeBase64(new Uint8Array(ciphertext)),
        }),
      ],
      { type: 'application/json' },
    );
  }

  async importData(file: File, passphrase: string): Promise<void> {
    requireActiveSession();
    let envelope: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(await file.text());
      if (!isRecord(parsed)) throw new Error('Invalid envelope');
      envelope = parsed;
    } catch {
      throw new AppError('VALIDATION', 'Backup file is invalid');
    }

    if (
      envelope.version !== EXPORT_VERSION
      || typeof envelope.salt !== 'string'
      || typeof envelope.iv !== 'string'
      || typeof envelope.ciphertext !== 'string'
    ) {
      throw new AppError('VALIDATION', 'Backup file is unsupported');
    }

    let content: unknown;
    try {
      const kek = await deriveKEK(passphrase, decodeBase64(envelope.salt));
      const plaintext = await globalThis.crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: toArrayBuffer(decodeBase64(envelope.iv)) },
        kek,
        toArrayBuffer(decodeBase64(envelope.ciphertext)),
      );
      content = JSON.parse(decoder.decode(plaintext)) as unknown;
    } catch {
      throw new AppError('AUTH_INVALID', 'Backup passphrase is incorrect or the file is damaged');
    }

    if (!isRecord(content) || content.version !== EXPORT_VERSION || !isRecord(content.tables)) {
      throw new AppError('VALIDATION', 'Backup data is invalid');
    }
    await this.backup.importTables(content.tables);
  }

  async eraseAll(): Promise<void> {
    await this.backup.eraseAll();
    try {
      if (typeof navigator !== 'undefined' && navigator.storage?.getDirectory) {
        const root = await navigator.storage.getDirectory();
        const directory = root as FileSystemDirectoryHandle & {
          entries(): AsyncIterableIterator<[string, FileSystemHandle]>;
        };
        for await (const [name] of directory.entries()) {
          await root.removeEntry(name, { recursive: true });
        }
      }
      if (typeof caches !== 'undefined') {
        await Promise.all((await caches.keys()).map((cacheName) => caches.delete(cacheName)));
      }
      if (typeof localStorage !== 'undefined') {
        const keys = Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index))
          .filter((key): key is string => key?.startsWith('talkready:') ?? false);
        keys.forEach((key) => localStorage.removeItem(key));
      }
      clearAllLockouts();
    } catch {
      throw new AppError('INTERNAL', 'Local data was cleared, but browser storage cleanup failed');
    } finally {
      this.auth?.lock();
      clearActiveSession();
    }
  }
}
