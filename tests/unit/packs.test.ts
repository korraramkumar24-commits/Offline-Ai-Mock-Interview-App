import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { zipSync } from 'fflate';
import { AppError } from '../../src/contracts';
import { AuthService } from '../../src/backend/auth/AuthService';
import { AuthRepo } from '../../src/backend/core/AuthRepo';
import { db } from '../../src/backend/core/db';
import { PackRepo } from '../../src/backend/core/PackRepo';
import { PackService } from '../../src/backend/core/PackService';
import { createMockBackend } from '../../src/backend/mock/mockBackend';

class MemoryFileHandle {
  data = new Uint8Array();
  readonly name: string;
  private readonly failWrites: boolean;

  constructor(
    name: string,
    failWrites: boolean,
  ) {
    this.name = name;
    this.failWrites = failWrites;
  }

  async getFile(): Promise<File> {
    return new File([this.data.slice().buffer], this.name);
  }

  async createWritable(): Promise<FileSystemWritableFileStream> {
    const chunks: Uint8Array[] = [];
    return {
      write: async (chunk: unknown) => {
        if (this.failWrites) throw new DOMException('Storage full', 'QuotaExceededError');
        if (chunk instanceof Uint8Array) chunks.push(chunk.slice());
      },
      close: async () => {
        const length = chunks.reduce((total, chunk) => total + chunk.length, 0);
        this.data = new Uint8Array(length);
        let offset = 0;
        for (const chunk of chunks) {
          this.data.set(chunk, offset);
          offset += chunk.length;
        }
      },
      abort: async () => undefined,
    } as unknown as FileSystemWritableFileStream;
  }
}

class MemoryDirectoryHandle {
  readonly directories = new Map<string, MemoryDirectoryHandle>();
  readonly files = new Map<string, MemoryFileHandle>();
  private readonly failWrites: boolean;

  constructor(failWrites = false) {
    this.failWrites = failWrites;
  }

  async getDirectoryHandle(name: string, options: { create?: boolean } = {}): Promise<FileSystemDirectoryHandle> {
    let directory = this.directories.get(name);
    if (!directory && options.create) {
      directory = new MemoryDirectoryHandle(this.failWrites);
      this.directories.set(name, directory);
    }
    if (!directory) throw new DOMException('Directory not found', 'NotFoundError');
    return directory as unknown as FileSystemDirectoryHandle;
  }

  async getFileHandle(name: string, options: { create?: boolean } = {}): Promise<FileSystemFileHandle> {
    let file = this.files.get(name);
    if (!file && options.create) {
      file = new MemoryFileHandle(name, this.failWrites);
      this.files.set(name, file);
    }
    if (!file) throw new DOMException('File not found', 'NotFoundError');
    return file as unknown as FileSystemFileHandle;
  }

  async removeEntry(name: string): Promise<void> {
    if (this.files.delete(name) || this.directories.delete(name)) return;
    throw new DOMException('Entry not found', 'NotFoundError');
  }
}

const textBytes = (text: string): Uint8Array => new TextEncoder().encode(text);

function packFile(name: string, content: string, checksumContent = content): File {
  const file = textBytes(content);
  const manifest = {
    format: 'trpack',
    id: 'base-models',
    kind: 'base-models',
    version: name,
    files: [
      { path: 'models/asr/model.bin', sha256: hash(checksumContent), size: textBytes(checksumContent).length },
      { path: 'models/tts/model.bin', sha256: hash('tts-model'), size: textBytes('tts-model').length },
    ],
  };
  const zip = zipSync({
    'manifest.json': textBytes(JSON.stringify(manifest)),
    'models/asr/model.bin': file,
    'models/tts/model.bin': textBytes('tts-model'),
  });
  return new File([Uint8Array.from(zip).buffer], `base-${name}.trpack`);
}

function hash(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

async function setupAuth() {
  const backend = createMockBackend();
  const auth = new AuthService(new AuthRepo(), backend.events);
  await auth.guest();
  return { auth, events: backend.events };
}

beforeEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
});

describe('PackService', () => {
  it('verifies, installs, warms, and emits pack progress', async () => {
    const { auth, events } = await setupAuth();
    const root = new MemoryDirectoryHandle();
    const stages: string[] = [];
    const remove = events.on('PACK_PROGRESS', ({ stage }) => stages.push(stage));
    try {
      const service = new PackService(new PackRepo(db), events, {
        getRoot: async () => root as unknown as FileSystemDirectoryHandle,
      });
      await service.importFile(packFile('1.0.0', 'asr-model'));
      expect(await service.list()).toMatchObject([
        { id: 'base-models@1.0.0', kind: 'base-models', version: '1.0.0' },
      ]);
      expect(stages).toEqual(expect.arrayContaining(['reading', 'verifying', 'writing', 'warming up', 'complete']));
    } finally {
      remove();
      auth.lock();
    }
  });

  it('rejects content whose hash does not match the manifest', async () => {
    const { auth, events } = await setupAuth();
    try {
      const service = new PackService(new PackRepo(db), events, {
        getRoot: async () => new MemoryDirectoryHandle() as unknown as FileSystemDirectoryHandle,
      });
      await expect(service.importFile(packFile('1.0.0', 'actual-data', 'different-data')))
        .rejects.toMatchObject({ code: 'CHECKSUM_MISMATCH' });
      expect(await service.list()).toEqual([]);
    } finally {
      auth.lock();
    }
  });

  it('maps OPFS quota failures to STORAGE_FULL', async () => {
    const { auth, events } = await setupAuth();
    try {
      const service = new PackService(new PackRepo(db), events, {
        getRoot: async () => new MemoryDirectoryHandle(true) as unknown as FileSystemDirectoryHandle,
      });
      await expect(service.importFile(packFile('1.0.0', 'asr-model')))
        .rejects.toMatchObject({ code: 'STORAGE_FULL' });
    } finally {
      auth.lock();
    }
  });

  it('keeps an old version if the new version fails warm-up, then replaces it after success', async () => {
    const { auth, events } = await setupAuth();
    const root = new MemoryDirectoryHandle();
    const makeService = (warm?: (manifest: { version: string }) => Promise<void>) =>
      new PackService(new PackRepo(db), events, {
        getRoot: async () => root as unknown as FileSystemDirectoryHandle,
        ...(warm ? { warm: async (manifest) => warm(manifest) } : {}),
      });
    try {
      await makeService().importFile(packFile('1.0.0', 'old-model'));
      await expect(makeService(async () => {
        throw new AppError('MODEL_MISSING', 'Runtime could not be warmed');
      }).importFile(packFile('2.0.0', 'new-model'))).rejects.toMatchObject({ code: 'MODEL_MISSING' });
      expect((await makeService().list()).map((pack) => pack.version)).toEqual(['1.0.0']);

      await makeService().importFile(packFile('2.0.0', 'new-model'));
      expect((await makeService().list()).map((pack) => pack.version)).toEqual(['2.0.0']);
    } finally {
      auth.lock();
    }
  });
});
