import { AppError } from '../../contracts';
import { requireActiveSession } from './crypto';
import { db, type PackRow } from './db';

export const REQUIRED_PACK_KINDS = ['base-models'] as const;

export class PackRepo {
  private readonly database: typeof db;

  constructor(database = db) {
    this.database = database;
  }

  async list(): Promise<PackRow[]> {
    requireActiveSession();
    return this.database.packs.toArray();
  }

  async add(pack: PackRow): Promise<void> {
    requireActiveSession();
    try {
      await this.database.packs.put(pack);
    } catch (error) {
      if (error instanceof DOMException && error.name === 'QuotaExceededError') {
        throw new AppError('STORAGE_FULL', 'Pack metadata could not be saved because storage is full');
      }
      throw new AppError('INTERNAL', 'Pack metadata could not be saved');
    }
  }

  async remove(id: string): Promise<void> {
    requireActiveSession();
    await this.database.packs.delete(id);
  }

  async readiness(): Promise<{ offlineReady: boolean; missing: string[] }> {
    requireActiveSession();
    const installed = await this.database.packs.toArray();
    const missing = REQUIRED_PACK_KINDS
      .filter((kind) => !installed.some((pack) => (
        pack.kind === kind
        && pack.verified === true
        && pack.fileEntries?.some((entry) => entry.path.toLocaleLowerCase().includes('asr'))
        && pack.fileEntries?.some((entry) => entry.path.toLocaleLowerCase().includes('tts'))
      )))
      .map((kind) => `pack:${kind}`);
    return { offlineReady: missing.length === 0, missing };
  }

  async storage(): Promise<{ usage: number; quota: number; persisted: boolean }> {
    requireActiveSession();
    const storage = typeof navigator === 'undefined' ? undefined : navigator.storage;
    let estimate: StorageEstimate | undefined;
    let persisted: boolean;
    try {
      estimate = await storage?.estimate?.();
      persisted = await storage?.persisted?.() ?? false;
    } catch {
      throw new AppError('INTERNAL', 'Browser storage information is unavailable');
    }
    return {
      usage: estimate?.usage ?? 0,
      quota: estimate?.quota ?? 0,
      persisted,
    };
  }

  async requestPersistence(): Promise<boolean> {
    requireActiveSession();
    const storage = typeof navigator === 'undefined' ? undefined : navigator.storage;
    return storage?.persist ? storage.persist() : false;
  }
}
