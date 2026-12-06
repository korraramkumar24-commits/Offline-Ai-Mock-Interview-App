import { randomBytes } from 'node:crypto';
import { access, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';

const configPath = new URL('./judge0.conf', import.meta.url);
let configExists = false;
try {
  await access(configPath, constants.F_OK);
  configExists = true;
} catch (error) {
  if (error?.code !== 'ENOENT') throw error;
}
if (configExists) throw new Error('judge0.conf already exists; refusing to replace local credentials');

const postgresPassword = randomBytes(32).toString('base64url');
const redisPassword = randomBytes(32).toString('base64url');
const config = [
  'JUDGE0_TELEMETRY_ENABLE=false',
  'ENABLE_WAIT_RESULT=true',
  'ENABLE_BATCHED_SUBMISSIONS=true',
  'ALLOW_ORIGIN=',
  'REDIS_HOST=redis',
  'REDIS_PORT=6379',
  `REDIS_PASSWORD=${redisPassword}`,
  'POSTGRES_HOST=postgres',
  'POSTGRES_PORT=5432',
  'POSTGRES_DB=judge0',
  'POSTGRES_USER=judge0',
  `POSTGRES_PASSWORD=${postgresPassword}`,
  'CPU_TIME_LIMIT=3',
  'MAX_CPU_TIME_LIMIT=10',
  'CPU_EXTRA_TIME=1',
  'WALL_TIME_LIMIT=5',
  'MAX_WALL_TIME_LIMIT=12',
  'MEMORY_LIMIT=128000',
  'MAX_MEMORY_LIMIT=512000',
  '',
].join('\n');

await writeFile(configPath, config, { flag: 'wx', mode: 0o600 });
console.log('Generated local Judge0 credentials in ignored runner-gateway/judge0.conf');
