import { copyFile, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const pyodideRoot = resolve(root, 'node_modules/pyodide');
const pyodideDestination = resolve(root, 'public/wasm/pyodide');
const runtimeFiles = [
  'pyodide.js',
  'pyodide.asm.mjs',
  'pyodide.asm.wasm',
  'python_stdlib.zip',
  'pyodide-lock.json',
];

await mkdir(pyodideDestination, { recursive: true });
for (const file of runtimeFiles) {
  await copyFile(resolve(pyodideRoot, file), resolve(pyodideDestination, file));
}

const sqlWasm = resolve(root, 'node_modules/sql.js/dist/sql-wasm.wasm');
await mkdir(dirname(resolve(root, 'public/wasm/sql-wasm.wasm')), { recursive: true });
await copyFile(sqlWasm, resolve(root, 'public/wasm/sql-wasm.wasm'));
