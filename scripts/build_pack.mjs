import { createHash, createPrivateKey, sign } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { lstat, mkdir, readdir, rename, rm, stat } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';
import { once } from 'node:events';
import { Zip, ZipDeflate, ZipPassThrough } from 'fflate';

const [sourceArgument, outputArgument, id, kind, version] = process.argv.slice(2);
if (!sourceArgument || !outputArgument || !id || !kind || !version) {
  throw new Error('Usage: npm run pack:build -- <source-directory> <output.trpack> <id> <kind> <version>');
}
if (![id, kind, version].every((value) => /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(value))) {
  throw new Error('Pack id, kind, and version must use letters, numbers, dot, underscore, or dash');
}
const source = resolve(sourceArgument);
const output = resolve(outputArgument);
const rootInfo = await stat(source);
if (!rootInfo.isDirectory()) throw new Error('Pack source must be a directory');
const files = await listFiles(source);
if (!files.length) throw new Error('Pack source directory contains no files');
const manifestFiles = [];
for (const file of files) {
  const digest = createHash('sha256');
  let size = 0;
  for await (const chunk of createReadStream(file.absolutePath)) {
    digest.update(chunk);
    size += chunk.length;
  }
  manifestFiles.push({
    path: file.path,
    sha256: digest.digest('hex'),
    size,
  });
}
let manifest = { format: 'trpack', id, kind, version, files: manifestFiles };
const signingKey = process.env.PACK_SIGNING_PRIVATE_KEY;
if (signingKey) {
  const key = createPrivateKey(signingKey.replaceAll('\\n', '\n'));
  const signature = sign('sha256', Buffer.from(canonicalJson(manifest)), {
    key,
    dsaEncoding: 'ieee-p1363',
  }).toString('base64');
  manifest = { ...manifest, signature };
}

await mkdir(dirname(output), { recursive: true });
const partial = `${output}.partial-${process.pid}`;
try {
  await writeArchive(partial, source, files, Buffer.from(JSON.stringify(manifest)));
  await rename(partial, output);
  console.info(`Created ${output} (${manifestFiles.length} files, ${manifestFiles.reduce((sum, file) => sum + file.size, 0)} bytes uncompressed)`);
} catch (error) {
  await rm(partial, { force: true });
  throw error;
}

async function listFiles(directory, prefix = '') {
  const result = [];
  for (const entry of (await readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    const absolutePath = resolve(directory, entry.name);
    const path = prefix ? `${prefix}/${entry.name}` : entry.name;
    const details = await lstat(absolutePath);
    if (details.isSymbolicLink()) throw new Error(`Pack cannot include a symbolic link: ${path}`);
    if (entry.isDirectory()) result.push(...await listFiles(absolutePath, path));
    else if (entry.isFile() && path !== 'manifest.json') result.push({ absolutePath, path });
  }
  return result;
}

async function writeArchive(partialPath, sourceDirectory, entries, manifestBytes) {
  const outputStream = createWriteStream(partialPath, { flags: 'wx' });
  const outputDone = once(outputStream, 'close');
  const zip = new Zip();
  let writeChain = Promise.resolve();
  const finished = new Promise((resolveFinal, reject) => {
    zip.ondata = (error, chunk, final) => {
      if (error) {
        reject(error);
        outputStream.destroy(error);
        return;
      }
      if (chunk.length) {
        writeChain = writeChain.then(async () => {
          if (!outputStream.write(Buffer.from(chunk))) await once(outputStream, 'drain');
        }).catch((writeError) => {
          reject(writeError);
          outputStream.destroy(writeError);
        });
      }
      if (final) {
        void writeChain.then(() => {
          outputStream.end();
          return outputDone;
        }).then(() => resolveFinal()).catch(reject);
      }
    };
  });

  const manifestEntry = new ZipDeflate('manifest.json', { level: 6 });
  zip.add(manifestEntry);
  manifestEntry.push(new Uint8Array(manifestBytes), true);
  await writeChain;

  for (const item of entries) {
    const fileEntry = /\.(?:json|txt|md|csv|xml)$/i.test(item.path)
      ? new ZipDeflate(item.path, { level: 6 })
      : new ZipPassThrough(item.path);
    zip.add(fileEntry);
    for await (const chunk of createReadStream(resolve(sourceDirectory, item.path.split('/').join(sep)))) {
      fileEntry.push(new Uint8Array(chunk), false);
      await writeChain;
    }
    fileEntry.push(new Uint8Array(), true);
    await writeChain;
  }
  zip.end();
  await finished;
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const items = Object.entries(value).sort(([left], [right]) => left.localeCompare(right));
    return `{${items.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}
