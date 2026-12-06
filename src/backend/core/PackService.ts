import { AppError, type PackApi } from '../../contracts';
import type { EventBus } from '../../contracts/events';
import { requireActiveSession } from './crypto';
import type { PackRow } from './db';
import { PackRepo } from './PackRepo';
import {
  copyPackFiles,
  extractTrpack,
  verifyManifestSignature,
  warmPack,
  type PackManifest,
  type PackManifestFile,
} from './packs';

interface PackServiceOptions {
  getRoot?: () => Promise<FileSystemDirectoryHandle>;
  warm?: (manifest: PackManifest, root: FileSystemDirectoryHandle) => Promise<void>;
  publicKeySpki?: Uint8Array;
}

const MISSING_ENTRY = 'NotFoundError';

export class PackService implements PackApi {
  private readonly repo: PackRepo;
  private readonly events: EventBus | undefined;
  private readonly getRoot: () => Promise<FileSystemDirectoryHandle>;
  private readonly warm: (manifest: PackManifest, root: FileSystemDirectoryHandle) => Promise<void>;
  private readonly publicKeySpki?: Uint8Array;

  constructor(
    repo = new PackRepo(),
    events?: EventBus,
    options: PackServiceOptions = {},
  ) {
    this.repo = repo;
    this.events = events;
    this.getRoot = options.getRoot ?? getOpfsRoot;
    this.warm = options.warm ?? warmPack;
    this.publicKeySpki = options.publicKeySpki;
  }

  async list(): Promise<Awaited<ReturnType<PackApi['list']>>> {
    return (await this.repo.list()).map(({ id, kind, version, size, installedAt }) => ({
      id,
      kind,
      version,
      size,
      installedAt,
    }));
  }

  async importFile(file: File): Promise<void> {
    requireActiveSession();
    if (!file.name.toLocaleLowerCase().endsWith('.trpack') || file.size === 0) {
      throw new AppError('VALIDATION', 'Choose a non-empty .trpack archive');
    }

    let stagingName: string | undefined;
    let targetPath: string | undefined;
    let targetInstalled = false;
    let committed = false;
    let root: FileSystemDirectoryHandle | undefined;
    try {
      root = await this.getRoot();
      const packRoot = await root.getDirectoryHandle('packs', { create: true });
      stagingName = `.staging-${crypto.randomUUID()}`;
      const staging = await packRoot.getDirectoryHandle(stagingName, { create: true });
      this.emitProgress(file.name, file.name, 0, 'reading');
      const extracted = await extractTrpack(file, staging, (entry, pct, stage) => {
        this.emitProgress(file.name, entry, pct, stage);
      });
      const { manifest } = extracted;
      await verifyManifestSignature(manifest, this.publicKeySpki);

      const installed = await this.repo.list();
      const installId = `${manifest.id}@${manifest.version}`;
      if (installed.some((pack) => pack.id === installId)) {
        throw new AppError('VALIDATION', 'This pack version is already installed');
      }

      targetPath = `packs/${manifest.id}/${manifest.version}`;
      const target = await createNewDirectoryPath(root, targetPath);
      targetInstalled = true;
      await copyPackFiles(staging, target, manifest.files, (entry, pct) => {
        this.emitProgress(manifest.id, entry, pct, 'writing');
      });
      this.emitProgress(manifest.id, 'runtime', 0, 'warming up');
      await this.warm(manifest, target);

      const packRow: PackRow = {
        id: installId,
        packageId: manifest.id,
        kind: manifest.kind,
        version: manifest.version,
        size: extracted.size,
        installedAt: Date.now(),
        rootPath: targetPath,
        files: manifest.files.map((entry) => entry.path),
        fileEntries: manifest.files,
        verified: true,
      };
      await this.repo.add(packRow);
      committed = true;

      for (const previous of installed.filter((pack) => pack.packageId === manifest.id)) {
        try {
          if (previous.rootPath) {
            await removeDirectoryPath(root, previous.rootPath);
          }
          await this.repo.remove(previous.id);
        } catch {
          throw new AppError('INTERNAL', 'New pack installed, but the previous version could not be removed');
        }
      }
      this.emitProgress(manifest.id, 'complete', 100, 'complete');
    } catch (error) {
      const cleanupErrors: unknown[] = [];
      if (root && stagingName) {
        try {
          await removeDirectoryPath(root, `packs/${stagingName}`);
        } catch (cleanupError) {
          cleanupErrors.push(cleanupError);
        }
      }
      if (root && targetPath && targetInstalled && !committed) {
        try {
          await removeDirectoryPath(root, targetPath);
        } catch (cleanupError) {
          cleanupErrors.push(cleanupError);
        }
      }
      if (cleanupErrors.length) {
        throw new AppError('INTERNAL', 'Pack installation failed and partial files could not be removed');
      }
      throw toPackError(error);
    }
    if (root && stagingName) {
      try {
        await removeDirectoryPath(root, `packs/${stagingName}`);
      } catch {
        throw new AppError('INTERNAL', 'Pack installed, but temporary files could not be removed');
      }
    }
  }

  async remove(id: string): Promise<void> {
    requireActiveSession();
    const installed = await this.repo.list();
    const pack = installed.find((candidate) => candidate.id === id);
    if (!pack) throw new AppError('NOT_FOUND', 'Installed pack was not found');
    if (pack.rootPath) {
      try {
        const root = await this.getRoot();
        await removeDirectoryPath(root, pack.rootPath);
      } catch {
        throw new AppError('INTERNAL', 'Pack files could not be removed from local storage');
      }
    }
    await this.repo.remove(id);
  }

  async readiness(): Promise<{ offlineReady: boolean; missing: string[] }> {
    requireActiveSession();
    const [packReadiness, installed] = await Promise.all([
      this.repo.readiness(),
      this.repo.list(),
    ]);
    const missing = [...packReadiness.missing];
    if (!await hasShellCache()) missing.unshift('app-shell-cache');
    for (const path of ['/wasm/pyodide/pyodide.js', '/wasm/sql-wasm.wasm']) {
      if (!await isCached(path)) missing.push(`runtime:${path.slice('/wasm/'.length)}`);
    }
    if (packReadiness.offlineReady) {
      let root: FileSystemDirectoryHandle | undefined;
      try {
        root = await this.getRoot();
      } catch {
        missing.push('opfs-storage');
      }
      const basePack = installed.find((pack) => pack.kind === 'base-models' && pack.verified && pack.rootPath);
      if (!root || !basePack?.rootPath || !basePack.fileEntries) {
        if (!missing.includes('pack:base-models')) missing.push('pack:base-models');
      } else {
        try {
          const directory = await getDirectoryAtPath(root, basePack.rootPath, false);
          await warmPack({
            format: 'trpack',
            id: basePack.packageId ?? basePack.id,
            kind: basePack.kind,
            version: basePack.version,
            files: basePack.fileEntries,
          }, directory);
        } catch {
          missing.push('pack:base-models');
        }
      }
    }
    return { offlineReady: missing.length === 0, missing: [...new Set(missing)] };
  }

  storage(): ReturnType<PackApi['storage']> {
    return this.repo.storage();
  }

  requestPersistence(): Promise<boolean> {
    return this.repo.requestPersistence();
  }

  private emitProgress(packId: string, file: string, pct: number, stage: string): void {
    this.events?.emit('PACK_PROGRESS', {
      packId,
      file,
      pct: Math.max(0, Math.min(100, pct)),
      stage,
    });
  }
}

async function getOpfsRoot(): Promise<FileSystemDirectoryHandle> {
  if (typeof navigator === 'undefined' || !navigator.storage?.getDirectory) {
    throw new AppError('STORAGE_FULL', 'This browser does not support OPFS model storage');
  }
  try {
    return await navigator.storage.getDirectory();
  } catch {
    throw new AppError('STORAGE_FULL', 'Local model storage is unavailable');
  }
}

async function getDirectoryAtPath(
  root: FileSystemDirectoryHandle,
  path: string,
  create: boolean,
): Promise<FileSystemDirectoryHandle> {
  let directory = root;
  for (const segment of path.split('/')) {
    directory = await directory.getDirectoryHandle(segment, { create });
  }
  return directory;
}

async function createNewDirectoryPath(
  root: FileSystemDirectoryHandle,
  path: string,
): Promise<FileSystemDirectoryHandle> {
  const parts = path.split('/');
  let directory = root;
  for (const segment of parts.slice(0, -1)) {
    directory = await directory.getDirectoryHandle(segment, { create: true });
  }
  const name = parts[parts.length - 1];
  try {
    await directory.getDirectoryHandle(name);
    throw new AppError('VALIDATION', 'Pack version files already exist in local storage');
  } catch (error) {
    if (error instanceof AppError) throw error;
    if (!(error instanceof DOMException && error.name === MISSING_ENTRY)) throw error;
  }
  return directory.getDirectoryHandle(name, { create: true });
}

async function removeDirectoryPath(root: FileSystemDirectoryHandle, path: string): Promise<void> {
  const parts = path.split('/');
  let directory = root;
  for (const segment of parts.slice(0, -1)) {
    try {
      directory = await directory.getDirectoryHandle(segment);
    } catch (error) {
      if (error instanceof DOMException && error.name === MISSING_ENTRY) return;
      throw error;
    }
  }
  try {
    await directory.removeEntry(parts[parts.length - 1], { recursive: true });
  } catch (error) {
    if (error instanceof DOMException && error.name === MISSING_ENTRY) return;
    throw error;
  }
}

async function hasShellCache(): Promise<boolean> {
  if (typeof caches === 'undefined' || typeof location === 'undefined') return false;
  let cacheNames: string[];
  try {
    cacheNames = await caches.keys();
  } catch {
    throw new AppError('INTERNAL', 'Application cache status is unavailable');
  }
  const precacheNames = cacheNames.filter((name) => name.startsWith('workbox-precache'));
  if (!precacheNames.length) return false;
  return isCached('/index.html');
}

async function isCached(path: string): Promise<boolean> {
  if (typeof caches === 'undefined' || typeof location === 'undefined') return false;
  try {
    const cacheNames = (await caches.keys()).filter((name) => name.startsWith('workbox-precache'));
    const request = new Request(new URL(path, location.origin));
    for (const cacheName of cacheNames) {
      const cache = await caches.open(cacheName);
      if (await cache.match(request, { ignoreSearch: true })) return true;
    }
    return false;
  } catch {
    throw new AppError('INTERNAL', 'Application cache status is unavailable');
  }
}

function toPackError(error: unknown): AppError {
  if (error instanceof AppError) return error;
  if (error instanceof DOMException && error.name === 'QuotaExceededError') {
    return new AppError('STORAGE_FULL', 'Not enough storage space is available for this pack');
  }
  return new AppError('VALIDATION', 'Pack archive could not be verified or installed');
}

export type { PackManifestFile };
