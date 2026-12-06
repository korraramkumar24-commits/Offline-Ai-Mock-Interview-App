import { AppError, type RunResult } from '../../contracts';

const OUTPUT_LIMIT = 64 * 1024;
const MAX_TIMEOUT_MS = 30_000;

export interface JsExecutionRequest {
  code: string;
  stdin?: string;
  timeoutMs?: number;
  functionName?: string;
  input?: string;
}

export function capRunnerOutput(value: string, limit = OUTPUT_LIMIT): string {
  return value.length <= limit ? value : value.slice(0, limit);
}

export function normalizeTimeout(timeoutMs = 3_000): number {
  if (!Number.isFinite(timeoutMs) || timeoutMs < 1) {
    throw new AppError('VALIDATION', 'Runner timeout must be a positive number');
  }
  return Math.min(Math.floor(timeoutMs), MAX_TIMEOUT_MS);
}

export class JsRunner {
  private readonly activeFrames = new Set<HTMLIFrameElement>();
  private readonly activeRuns = new Map<HTMLIFrameElement, (result: RunResult) => void>();

  async run(request: JsExecutionRequest): Promise<RunResult> {
    const timeoutMs = normalizeTimeout(request.timeoutMs);
    if (!request.code.trim()) throw new AppError('VALIDATION', 'Code cannot be empty');
    if (typeof document === 'undefined' || typeof window === 'undefined' || !document.body) {
      throw new AppError('RUNNER_UNAVAILABLE', 'The isolated JavaScript runner is unavailable');
    }

    const runId = crypto.randomUUID();
    let frame: HTMLIFrameElement;
    try {
      frame = document.createElement('iframe');
      frame.title = 'Isolated code runner';
      frame.setAttribute('sandbox', 'allow-scripts');
      frame.src = '/runner/js.html';
      frame.style.display = 'none';
      document.body.append(frame);
    } catch {
      throw new AppError('RUNNER_UNAVAILABLE', 'The isolated JavaScript runner could not start');
    }
    this.activeFrames.add(frame);

    return new Promise<RunResult>((resolve, reject) => {
      let settled = false;
      const startedAt = performance.now();
      const finish = (result: RunResult): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        window.removeEventListener('message', onMessage);
        frame.remove();
        this.activeFrames.delete(frame);
        this.activeRuns.delete(frame);
        resolve({
          ...result,
          stdout: capRunnerOutput(result.stdout),
          stderr: capRunnerOutput(result.stderr),
        });
      };
      this.activeRuns.set(frame, finish);
      const timer = setTimeout(() => {
        finish({
          stdout: '',
          stderr: 'Execution timed out',
          exitCode: 124,
          timeMs: Math.round(performance.now() - startedAt),
          timedOut: true,
        });
      }, timeoutMs);
      const onMessage = (event: MessageEvent<unknown>): void => {
        if (event.source !== frame.contentWindow || typeof event.data !== 'object' || event.data === null) return;
        const message = event.data as {
          runId?: unknown;
          stdout?: unknown;
          stderr?: unknown;
          exitCode?: unknown;
          timeMs?: unknown;
          timedOut?: unknown;
        };
        if (message.runId !== runId) return;
        if (
          typeof message.stdout !== 'string'
          || typeof message.stderr !== 'string'
          || typeof message.exitCode !== 'number'
          || typeof message.timeMs !== 'number'
        ) {
          finish({
            stdout: '',
            stderr: 'The isolated runner returned an invalid response',
            exitCode: 1,
            timeMs: Math.round(performance.now() - startedAt),
            timedOut: false,
          });
          return;
        }
        finish({
          stdout: message.stdout,
          stderr: message.stderr,
          exitCode: message.exitCode,
          timeMs: message.timeMs,
          timedOut: message.timedOut === true,
        });
      };
      window.addEventListener('message', onMessage);
      frame.onerror = () => {
        if (settled) return;
        clearTimeout(timer);
        window.removeEventListener('message', onMessage);
        frame.remove();
        this.activeFrames.delete(frame);
        this.activeRuns.delete(frame);
        settled = true;
        reject(new AppError('RUNNER_UNAVAILABLE', 'The isolated JavaScript runner could not load'));
      };
      frame.onload = () => {
        frame.contentWindow?.postMessage({ type: 'run', runId, ...request }, '*');
      };
    });
  }

  killAll(): void {
    for (const finish of this.activeRuns.values()) {
      finish({
        stdout: '',
        stderr: 'Execution stopped',
        exitCode: 130,
        timeMs: 0,
        timedOut: false,
      });
    }
    for (const frame of this.activeFrames) frame.remove();
    this.activeFrames.clear();
    this.activeRuns.clear();
  }
}
