import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(process.argv[2] ?? resolve(dirname(fileURLToPath(import.meta.url)), '..'));
const output = resolve(process.argv[3] ?? resolve(root, 'SHA256SUMS.txt'));
const files = await listFiles(root, output);
const lines = [];
for (const file of files) {
  const digest = createHash('sha256');
  for await (const chunk of createReadStream(file)) digest.update(chunk);
  lines.push(`${digest.digest('hex')}  ${relative(root, file).split(sep).join('/')}`);
}
await mkdir(dirname(output), { recursive: true });
const partial = `${output}.partial-${process.pid}`;
try {
  await writeFile(partial, `${lines.join('\n')}\n`, { flag: 'wx' });
  await rename(partial, output);
} catch (error) {
  await rm(partial, { force: true });
  throw error;
}
console.info(`Wrote checksums for ${lines.length} files to ${output}`);

async function listFiles(directory, excludedPath, found = []) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = resolve(directory, entry.name);
    if (path === excludedPath || path.includes(`${sep}node_modules${sep}`) || path.includes(`${sep}.git${sep}`)) continue;
    if (entry.isDirectory()) await listFiles(path, excludedPath, found);
    else if (entry.isFile()) found.push(path);
  }
  return found.sort();
}
