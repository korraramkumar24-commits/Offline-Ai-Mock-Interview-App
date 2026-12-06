import { copyFile, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const source = resolve(root, 'src/backend/code/problems.json');
const destination = resolve(root, 'public/problems/catalog.json');
await mkdir(dirname(destination), { recursive: true });
await copyFile(source, destination);
