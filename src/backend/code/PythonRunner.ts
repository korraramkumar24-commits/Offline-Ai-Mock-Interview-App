import { AppError, type RunResult } from '../../contracts';
import { capRunnerOutput, normalizeTimeout } from './jsRunner';

interface PythonWorkerMessage {
  type: 'status' | 'result';
  status?: 'loading' | 'ready' | 'missing';
  runId?: string;
  stdout?: string;
  stderr?: string;
  exitCode?: number;
  timeMs?: number;
  timedOut?: boolean;
}

interface PendingRun {
  resolve(result: RunResult): void;
  timer: ReturnType<typeof setTimeout>;
}

export class PythonRunner {
  private worker: Worker | undefined;
  private ready: Promise<void> | undefined;
  private pending = new Map<string, PendingRun>();
  private onStatus?: (status: 'loading' | 'ready' | 'missing') => void;
  private cancelInitialization: (() => void) | undefined;

  constructor(onStatus?: (status: 'loading' | 'ready' | 'missing') => void) {
    this.onStatus = onStatus;
  }

  async run(code: string, stdin = '', timeoutMs = 3_000): Promise<RunResult> {
    if (!code.trim()) throw new AppError('VALIDATION', 'Code cannot be empty');
    const timeout = normalizeTimeout(timeoutMs);
    await this.ensureWorker();
    const runId = crypto.randomUUID();
    return new Promise<RunResult>((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(runId);
        this.terminateWorker();
        resolve({
          stdout: '',
          stderr: 'Execution timed out',
          exitCode: 124,
          timeMs: timeout,
          timedOut: true,
        });
      }, timeout);
      this.pending.set(runId, { resolve, timer });
      this.worker?.postMessage({ runId, code, stdin });
    });
  }

  killAll(): void {
    this.terminateWorker();
  }

  private ensureWorker(): Promise<void> {
    if (this.ready) return this.ready;
    try {
      this.worker = new Worker(new URL('./pyRunner.worker.ts', import.meta.url), { type: 'classic' });
    } catch {
      throw new AppError('RUNNER_UNAVAILABLE', 'The local Python worker is unavailable');
    }
    const worker = this.worker;
    this.ready = new Promise<void>((resolve, reject) => {
      let settled = false;
      const resolveReady = (): void => {
        if (settled) return;
        settled = true;
        this.cancelInitialization = undefined;
        resolve();
      };
      const rejectReady = (error: AppError): void => {
        if (settled) return;
        settled = true;
        this.cancelInitialization = undefined;
        reject(error);
      };
      this.cancelInitialization = () => rejectReady(
        new AppError('RUNNER_UNAVAILABLE', 'The local Python worker was stopped during initialization'),
      );
      worker.onmessage = (event: MessageEvent<PythonWorkerMessage>) => {
        const message = event.data;
        if (message.type === 'status' && message.status) {
          this.onStatus?.(message.status);
          if (message.status === 'ready') resolveReady();
          if (message.status === 'missing') {
            rejectReady(new AppError(
              'RUNNER_UNAVAILABLE',
              'Install the offline Python runtime to run Python code',
            ));
          }
          return;
        }
        if (message.type === 'result' && message.runId) {
          const pending = this.pending.get(message.runId);
          if (!pending) return;
          clearTimeout(pending.timer);
          this.pending.delete(message.runId);
          pending.resolve({
            stdout: capRunnerOutput(message.stdout ?? ''),
            stderr: capRunnerOutput(message.stderr ?? ''),
            exitCode: message.exitCode ?? 1,
            timeMs: message.timeMs ?? 0,
            timedOut: message.timedOut === true,
          });
        }
      };
      worker.onerror = () => {
        const failure = new AppError('RUNNER_UNAVAILABLE', 'The local Python worker failed');
        rejectReady(failure);
        for (const [runId, pending] of this.pending) {
          clearTimeout(pending.timer);
          pending.resolve({
            stdout: '',
            stderr: failure.message,
            exitCode: 1,
            timeMs: 0,
            timedOut: false,
          });
          this.pending.delete(runId);
        }
        this.terminateWorker();
      };
    }).catch((error: unknown) => {
      this.terminateWorker();
      throw error instanceof AppError
        ? error
        : new AppError('RUNNER_UNAVAILABLE', 'The local Python runtime could not initialize');
    });
    return this.ready;
  }

  private terminateWorker(): void {
    this.cancelInitialization?.();
    this.cancelInitialization = undefined;
    this.worker?.terminate();
    this.worker = undefined;
    this.ready = undefined;
    for (const [runId, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.resolve({
        stdout: '',
        stderr: 'The Python worker was stopped',
        exitCode: 130,
        timeMs: 0,
        timedOut: false,
      });
      this.pending.delete(runId);
    }
  }
}
