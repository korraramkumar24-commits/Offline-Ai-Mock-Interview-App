import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, readFile, rename, rm } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const lockPath = resolve(process.argv[2] ?? resolve(root, 'scripts/models.lock.json'));
const lock = JSON.parse(await readFile(lockPath, 'utf8'));
if (!Array.isArray(lock.models)) throw new Error('Model lock must contain a models array');
if (lock.models.length === 0) {
  console.info(`No model URLs are configured in ${relative(root, lockPath)}; add pinned HTTPS URLs and SHA-256 hashes before fetching.`);
  process.exit(0);
}

for (const model of lock.models) {
  if (
    !model
    || typeof model.url !== 'string'
    || typeof model.path !== 'string'
    || !/^[a-f0-9]{64}$/i.test(model.sha256 ?? '')
  ) {
    throw new Error('Each model lock entry requires url, path, and a 64-character sha256');
  }
  const url = new URL(model.url);
  if (url.protocol !== 'https:') throw new Error(`Model URL must use HTTPS: ${model.url}`);
  const destination = resolve(root, 'public/wasm/models', model.path);
  const destinationRelative = relative(resolve(root, 'public/wasm/models'), destination);
  if (isAbsolute(destinationRelative) || destinationRelative.startsWith(`..${sep}`) || destinationRelative === '..') {
    throw new Error(`Model path escapes the model directory: ${model.path}`);
  }
  await mkdir(dirname(destination), { recursive: true });
  const partial = `${destination}.partial-${process.pid}`;
  const response = await fetch(url);
  if (!response.ok || !response.body) {
    throw new Error(`Model download failed with HTTP ${response.status}: ${url.origin}`);
  }
  const digest = createHash('sha256');
  const hasher = new Transform({
    transform(chunk, _encoding, callback) {
      digest.update(chunk);
      callback(null, chunk);
    },
  });
  try {
    await pipeline(Readable.fromWeb(response.body), hasher, createWriteStream(partial, { flags: 'wx' }));
    const actual = digest.digest('hex');
    if (actual !== model.sha256.toLowerCase()) {
      throw new Error(`SHA-256 mismatch for ${model.path}`);
    }
    await rename(partial, destination);
    console.info(`Verified ${model.path}`);
  } catch (error) {
    await rm(partial, { force: true });
    throw error;
  }
}
