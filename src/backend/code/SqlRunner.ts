import { AppError, type RunResult } from '../../contracts';
import { capRunnerOutput, normalizeTimeout } from './jsRunner';

export interface SqlRunResult extends RunResult {
  rows: Record<string, unknown>[];
}

export function compareSqlRows(
  actual: readonly Record<string, unknown>[],
  expected: readonly Record<string, unknown>[],
  orderMatters: boolean,
): boolean {
  const normalize = (rows: readonly Record<string, unknown>[]): string[] =>
    rows.map((row) => JSON.stringify(Object.fromEntries(
      Object.entries(row).sort(([left], [right]) => left.localeCompare(right)),
    )));
  const left = normalize(actual);
  const right = normalize(expected);
  if (!orderMatters) {
    left.sort();
    right.sort();
  }
  return left.length === right.length && left.every((row, index) => row === right[index]);
}

export class SqlRunner {
  private readonly pending = new Map<Worker, (result: SqlRunResult) => void>();

  async run(code: string, seedSql = '', timeoutMs = 3_000): Promise<SqlRunResult> {
    const timeout = normalizeTimeout(timeoutMs);
    if (!code.trim()) throw new AppError('VALIDATION', 'SQL query cannot be empty');
    if (typeof Worker === 'undefined') {
      throw new AppError('RUNNER_UNAVAILABLE', 'The offline SQL worker is unavailable');
    }
    let worker: Worker;
    try {
      worker = new Worker(new URL('./sqlRunner.worker.ts', import.meta.url), { type: 'module' });
    } catch {
      throw new AppError('RUNNER_UNAVAILABLE', 'The offline SQL worker could not start');
    }
    const runId = crypto.randomUUID();
    return new Promise<SqlRunResult>((resolve) => {
      let settled = false;
      const finish = (result: SqlRunResult): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.pending.delete(worker);
        worker.terminate();
        resolve({
          ...result,
          stdout: capRunnerOutput(result.stdout),
          stderr: capRunnerOutput(result.stderr),
        });
      };
      const timer = setTimeout(() => finish({
        stdout: '',
        stderr: 'Execution timed out',
        exitCode: 124,
        timeMs: timeout,
        timedOut: true,
        rows: [],
      }), timeout);
      this.pending.set(worker, finish);
      worker.onmessage = (event: MessageEvent<{ type: string; runId: string; result: SqlRunResult }>) => {
        if (event.data.type === 'result' && event.data.runId === runId) finish(event.data.result);
      };
      worker.onerror = () => finish({
        stdout: '',
        stderr: 'The offline SQL worker failed',
        exitCode: 1,
        timeMs: 0,
        timedOut: false,
        rows: [],
      });
      worker.postMessage({ runId, code, seedSql });
    });
  }

  killAll(): void {
    for (const finish of this.pending.values()) {
      finish({
        stdout: '',
        stderr: 'Execution stopped',
        exitCode: 130,
        timeMs: 0,
        timedOut: false,
        rows: [],
      });
    }
    this.pending.clear();
  }
}
