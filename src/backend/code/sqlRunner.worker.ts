import initSqlJs from 'sql.js';
import type { Database } from 'sql.js';
import type { RunResult } from '../../contracts';

interface SqlRequest {
  runId: string;
  code: string;
  seedSql: string;
}

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<SqlRequest>) => void) | null;
  postMessage(message: unknown): void;
};
let sqlPromise: ReturnType<typeof initSqlJs> | undefined;

function serializeRows(results: { columns: string[]; values: unknown[][] }[]): Record<string, unknown>[] {
  const rows: Record<string, unknown>[] = [];
  for (const result of results) {
    for (const values of result.values) {
      rows.push(Object.fromEntries(result.columns.map((column, index) => [column, values[index]])));
    }
  }
  return rows;
}

scope.onmessage = async (event: MessageEvent<SqlRequest>) => {
  const { runId, code, seedSql } = event.data;
  const startedAt = performance.now();
  let database: Database | undefined;
  try {
    sqlPromise ??= initSqlJs({ locateFile: () => '/wasm/sql-wasm.wasm' });
    const SQL = await sqlPromise;
    database = new SQL.Database();
    if (seedSql.trim()) database.exec(seedSql);
    const output = serializeRows(database.exec(code));
    const result: RunResult & { rows: Record<string, unknown>[] } = {
      stdout: JSON.stringify(output),
      stderr: '',
      exitCode: 0,
      timeMs: Math.round(performance.now() - startedAt),
      timedOut: false,
      rows: output,
    };
    scope.postMessage({ type: 'result', runId, result });
  } catch (error) {
    scope.postMessage({
      type: 'result',
      runId,
      result: {
        stdout: '',
        stderr: error instanceof Error ? error.message.slice(0, 64 * 1024) : 'SQL execution failed',
        exitCode: 1,
        timeMs: Math.round(performance.now() - startedAt),
        timedOut: false,
        rows: [],
      },
    });
  } finally {
    database?.close();
  }
};
