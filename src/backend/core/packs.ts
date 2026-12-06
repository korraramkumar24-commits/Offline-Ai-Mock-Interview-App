import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { Unzip, UnzipInflate } from 'fflate';
import { AppError } from '../../contracts';

const MAX_MANIFEST_BYTES = 1_048_576;
const MAX_FILE_BYTES = 1_073_741_824;
const MAX_TOTAL_BYTES = 4_294_967_296;
const PACK_PUBLIC_KEY_SPKI_B64 = 'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAET5nQhPewQ7NH5egkTTviowHFK/k2dOUivKC8Hj5lGkagTmcY6K7pMCHny3MauLXgXxVQMVOQX07bQMm+SO8/qw==';

export interface PackManifestFile {
  path: string;
  sha256: string;
  size: number;
}

export interface PackManifest {
  format: 'trpack';
  id: string;
  kind: string;
  version: string;
  files: PackManifestFile[];
  signature?: string;
}

export interface ExtractedPack {
  manifest: PackManifest;
  size: number;
  files: PackManifestFile[];
}

export type PackProgress = (file: string, pct: number, stage: 'reading' | 'verifying' | 'writing') => void;

interface StreamEntry {
  digest: ReturnType<typeof sha256.create>;
  size: number;
  writable?: Promise<FileSystemWritableFileStream>;
  writeChain: Promise<void>;
  failure?: unknown;
  completed: Promise<{ path: string; sha256: string; size: number }>;
  resolve: (value: { path: string; sha256: string; size: number }) => void;
  reject: (error: unknown) => void;
}

export async function extractTrpack(
  file: File,
  staging: FileSystemDirectoryHandle,
  onProgress: PackProgress,
): Promise<ExtractedPack> {
  const entries = new Map<string, StreamEntry>();
  const archiveReader = file.stream().getReader();
  let bytesRead = 0;
  let totalWritten = 0;
  let manifestText: string | undefined;
  let manifestBytes = 0;
  const unzip = new Unzip((zipFile) => {
    if (zipFile.name.endsWith('/')) {
      zipFile.ondata = () => undefined;
      zipFile.start();
      return;
    }
    const path = normalizePackPath(zipFile.name);
    if (entries.has(path)) throw new AppError('VALIDATION', 'Pack contains duplicate file paths');
    const entry = makeStreamEntry(path, staging, path !== 'manifest.json');
    entries.set(path, entry);
    const parts: Uint8Array[] = [];
    zipFile.ondata = (error, data, final) => {
      if (error) {
        entry.reject(error);
        return;
      }
      if (data.length) {
        entry.size += data.length;
        totalWritten += data.length;
        if (entry.size > MAX_FILE_BYTES || totalWritten > MAX_TOTAL_BYTES) {
          entry.reject(new AppError('VALIDATION', 'Pack exceeds the supported uncompressed size'));
          return;
        }
        entry.digest.update(data);
        if (path === 'manifest.json') {
          manifestBytes += data.length;
          if (manifestBytes > MAX_MANIFEST_BYTES) {
            entry.reject(new AppError('VALIDATION', 'Pack manifest is too large'));
            return;
          }
          parts.push(data.slice());
        } else {
          entry.writeChain = entry.writeChain.then(async () => {
            if (!entry.writable) throw new AppError('INTERNAL', 'Pack file writer is unavailable');
            await (await entry.writable).write(data);
          }).catch((writeError: unknown) => {
            entry.failure = writeError;
          });
        }
        onProgress(path, file.size > 0 ? Math.min(99, Math.floor(bytesRead * 100 / file.size)) : 0, 'reading');
      }
      if (final) {
        entry.writeChain = entry.writeChain.then(async () => {
          if (entry.failure) throw entry.failure;
          if (entry.writable) await (await entry.writable).close();
          const value = {
            path,
            sha256: bytesToHex(entry.digest.digest()),
            size: entry.size,
          };
          if (path === 'manifest.json') manifestText = new TextDecoder().decode(concatBytes(parts, manifestBytes));
          entry.resolve(value);
        }).catch((writeError: unknown) => entry.reject(writeError));
      }
    };
    zipFile.start();
  });
  unzip.register(UnzipInflate);

  try {
    while (true) {
      const { done, value } = await archiveReader.read();
      if (done) break;
      if (value) {
        bytesRead += value.byteLength;
        unzip.push(value, false);
        await Promise.all([...entries.values()].map((entry) => entry.writeChain));
      }
    }
    unzip.push(new Uint8Array(), true);
    const completed = await Promise.all([...entries.values()].map((entry) => entry.completed));
    onProgress('manifest.json', 100, 'verifying');
    if (!manifestText) throw new AppError('VALIDATION', 'Pack archive is missing manifest.json');
    const manifest = parseManifest(manifestText);
    const packedFiles = completed.filter((entry) => entry.path !== 'manifest.json');
    verifyManifestFiles(manifest, packedFiles);
    return { manifest, size: totalWritten, files: manifest.files };
  } catch (error) {
    await archiveReader.cancel().catch(() => undefined);
    throw error;
  }
}

export async function verifyManifestSignature(
  manifest: PackManifest,
  publicKeySpki?: Uint8Array,
): Promise<void> {
  if (!manifest.signature) return;
  const keyBytes = publicKeySpki ?? base64ToBytes(PACK_PUBLIC_KEY_SPKI_B64);
  const signature = base64ToBytes(manifest.signature);
  const unsigned = { ...manifest };
  delete unsigned.signature;
  try {
    const key = await crypto.subtle.importKey(
      'spki',
      Uint8Array.from(keyBytes).buffer,
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify'],
    );
    const valid = await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      key,
      Uint8Array.from(signature).buffer,
      new TextEncoder().encode(canonicalJson(unsigned)).buffer,
    );
    if (!valid) throw new AppError('CHECKSUM_MISMATCH', 'Pack signature verification failed');
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError('CHECKSUM_MISMATCH', 'Pack signature could not be verified');
  }
}

export async function copyPackFiles(
  source: FileSystemDirectoryHandle,
  destination: FileSystemDirectoryHandle,
  files: readonly PackManifestFile[],
  onProgress: PackProgress,
): Promise<void> {
  let copied = 0;
  for (const entry of files) {
    const sourceFile = await getFileAtPath(source, entry.path);
    const reader = sourceFile.stream().getReader();
    const writable = await openFileForWrite(destination, entry.path);
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          await writable.write(value);
          copied += value.byteLength;
          onProgress(entry.path, Math.min(99, Math.floor(copied * 100 / Math.max(1, sumSizes(files)))), 'writing');
        }
      }
      await writable.close();
    } catch (error) {
      await writable.abort().catch(() => undefined);
      throw error;
    }
  }
}

export async function warmPack(manifest: PackManifest, root: FileSystemDirectoryHandle): Promise<void> {
  for (const entry of manifest.files) {
    const file = await getFileAtPath(root, entry.path);
    const digest = sha256.create();
    const reader = file.stream().getReader();
    let size = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        digest.update(value);
        size += value.byteLength;
      }
    }
    if (size !== entry.size || bytesToHex(digest.digest()) !== entry.sha256) {
      throw new AppError('CHECKSUM_MISMATCH', `Installed pack file failed warm-up: ${entry.path}`);
    }
  }
  if (manifest.kind === 'base-models') {
    const paths = manifest.files.map((entry) => entry.path.toLocaleLowerCase());
    if (!paths.some((path) => path.includes('asr')) || !paths.some((path) => path.includes('tts'))) {
      throw new AppError('VALIDATION', 'Base model pack must include both ASR and TTS assets');
    }
  }
}

export async function mountOpfsTreeToEmscriptenFs(
  root: FileSystemDirectoryHandle,
  targetPath: string,
  fs: { mkdirTree(path: string): void; writeFile(path: string, data: Uint8Array): void },
  paths: readonly string[],
): Promise<void> {
  fs.mkdirTree(targetPath);
  for (const path of paths) {
    const file = await getFileAtPath(root, path);
    const target = `${targetPath.replace(/\/+$/, '')}/${path}`;
    const parent = target.slice(0, target.lastIndexOf('/'));
    fs.mkdirTree(parent);
    fs.writeFile(target, new Uint8Array(await file.arrayBuffer()));
  }
}

export async function createOpfsBlobUrls(
  root: FileSystemDirectoryHandle,
  paths: readonly string[],
): Promise<{ urls: Record<string, string>; revoke(): void }> {
  const urls: Record<string, string> = {};
  for (const path of paths) {
    const file = await getFileAtPath(root, path);
    urls[path] = URL.createObjectURL(file);
  }
  return {
    urls,
    revoke: () => Object.values(urls).forEach((url) => URL.revokeObjectURL(url)),
  };
}

export function createLocalWebLlmAppConfig(modelId: string, modelUrl: string): Record<string, unknown> {
  return {
    model_list: [{
      model: modelId,
      model_id: modelId,
      model_lib: modelUrl,
    }],
  };
}

export function createPyodideIndexOptions(indexURL: string): { indexURL: string; packageCacheDir: string } {
  return { indexURL, packageCacheDir: `${indexURL.replace(/\/+$/, '')}/` };
}

export function createSqlJsLocateFile(urls: Readonly<Record<string, string>>): (file: string) => string {
  return (file) => urls[file] ?? file;
}

function makeStreamEntry(
  path: string,
  root: FileSystemDirectoryHandle,
  writeToDisk: boolean,
): StreamEntry {
  let resolve!: StreamEntry['resolve'];
  let reject!: StreamEntry['reject'];
  const completed = new Promise<{ path: string; sha256: string; size: number }>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  void completed.catch(() => undefined);
  return {
    digest: sha256.create(),
    size: 0,
    ...(writeToDisk ? { writable: openFileForWrite(root, path) } : {}),
    writeChain: Promise.resolve(),
    completed,
    resolve,
    reject,
  };
}

function parseManifest(text: string): PackManifest {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    throw new AppError('VALIDATION', 'Pack manifest is not valid JSON');
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new AppError('VALIDATION', 'Pack manifest has an invalid shape');
  }
  const candidate = parsed as Partial<PackManifest>;
  if (
    candidate.format !== 'trpack'
    || !isPackIdentifier(candidate.id)
    || !isPackIdentifier(candidate.kind)
    || !isPackIdentifier(candidate.version)
    || !Array.isArray(candidate.files)
    || candidate.files.length === 0
  ) {
    throw new AppError('VALIDATION', 'Pack manifest is missing required metadata');
  }
  const files = candidate.files.map((entry) => {
    if (
      !entry
      || typeof entry !== 'object'
      || typeof entry.path !== 'string'
      || typeof entry.sha256 !== 'string'
      || !/^[a-f0-9]{64}$/i.test(entry.sha256)
      || !Number.isSafeInteger(entry.size)
      || entry.size < 0
    ) {
      throw new AppError('VALIDATION', 'Pack manifest contains an invalid file entry');
    }
    return {
      path: normalizePackPath(entry.path),
      sha256: entry.sha256.toLocaleLowerCase(),
      size: entry.size,
    };
  });
  if (files.some((entry) => entry.path === 'manifest.json') || new Set(files.map((entry) => entry.path)).size !== files.length) {
    throw new AppError('VALIDATION', 'Pack manifest contains a duplicate or reserved file path');
  }
  if (candidate.signature !== undefined && typeof candidate.signature !== 'string') {
    throw new AppError('VALIDATION', 'Pack signature has an invalid shape');
  }
  return {
    format: 'trpack',
    id: candidate.id,
    kind: candidate.kind,
    version: candidate.version,
    files,
    ...(candidate.signature ? { signature: candidate.signature } : {}),
  };
}

function verifyManifestFiles(
  manifest: PackManifest,
  actual: { path: string; sha256: string; size: number }[],
): void {
  if (actual.length !== manifest.files.length) {
    throw new AppError('CHECKSUM_MISMATCH', 'Pack contents do not match the manifest');
  }
  const actualByPath = new Map(actual.map((entry) => [entry.path, entry]));
  for (const expected of manifest.files) {
    const entry = actualByPath.get(expected.path);
    if (!entry || entry.sha256 !== expected.sha256 || entry.size !== expected.size) {
      throw new AppError('CHECKSUM_MISMATCH', `Pack integrity check failed for ${expected.path}`);
    }
  }
}

function normalizePackPath(path: string): string {
  if (
    !path
    || path.startsWith('/')
    || path.includes('\\')
    || /^[a-zA-Z]:/.test(path)
    || path.split('/').some((part) => !part || part === '..' || part === '.')
    || path.includes('\0')
  ) {
    throw new AppError('VALIDATION', 'Pack contains an unsafe file path');
  }
  return path.replace(/\/+$/, '');
}

function isPackIdentifier(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(value);
}

async function openFileForWrite(
  root: FileSystemDirectoryHandle,
  path: string,
): Promise<FileSystemWritableFileStream> {
  const parts = path.split('/');
  let directory = root;
  for (const part of parts.slice(0, -1)) {
    directory = await directory.getDirectoryHandle(part, { create: true });
  }
  const handle = await directory.getFileHandle(parts[parts.length - 1], { create: true });
  return handle.createWritable();
}

async function getFileAtPath(root: FileSystemDirectoryHandle, path: string): Promise<File> {
  const parts = path.split('/');
  let directory = root;
  for (const part of parts.slice(0, -1)) {
    directory = await directory.getDirectoryHandle(part);
  }
  return (await directory.getFileHandle(parts[parts.length - 1])).getFile();
}

function concatBytes(parts: Uint8Array[], length: number): Uint8Array {
  const result = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

function base64ToBytes(value: string): Uint8Array {
  try {
    return Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
  } catch {
    throw new AppError('VALIDATION', 'Pack signature is not valid base64');
  }
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

function sumSizes(files: readonly PackManifestFile[]): number {
  return files.reduce((total, file) => total + file.size, 0);
}

