import { AppError, type RunResult } from '../../contracts';
import { capRunnerOutput, normalizeTimeout } from './jsRunner';

const BODY_LIMIT = 100 * 1024;
const OUTPUT_LIMIT = 64 * 1024;

export function normalizeRunnerUrl(value: string): URL {
  try {
    const url = new URL(value);
    if (
      !['http:', 'https:'].includes(url.protocol)
      || url.username
      || url.password
      || url.search
      || url.hash
      || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname.toLowerCase())
    ) {
      throw new Error('Only a localhost Runner Gateway is allowed in offline mode');
    }
    return url;
  } catch {
    throw new AppError('VALIDATION', 'Runner URL must be a localhost HTTP origin');
  }
}

export function runnerHealthUrl(base: string): string {
  const url = normalizeRunnerUrl(base);
  url.pathname = '/v1/health';
  return url.href;
}

export class RemoteRunner {
  private readonly requests = new Set<AbortController>();

  async reachable(base: string, timeoutMs = 2_500): Promise<boolean> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), normalizeTimeout(timeoutMs));
    try {
      const response = await fetch(runnerHealthUrl(base), {
        method: 'GET',
        cache: 'no-store',
        credentials: 'omit',
        signal: controller.signal,
      });
      if (!response.ok) return false;
      const value: unknown = await response.json();
      return typeof value === 'object'
        && value !== null
        && 'ok' in value
        && value.ok === true;
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  async run(
    base: string | undefined,
    language: string,
    code: string,
    stdin: string,
    timeoutMs = 3_000,
  ): Promise<RunResult> {
    if (!base?.trim()) {
      throw new AppError('RUNNER_UNAVAILABLE', 'Configure a Runner Gateway before using remote code execution');
    }
    const url = normalizeRunnerUrl(base);
    if (!await this.reachable(url.href)) {
      throw new AppError('RUNNER_UNAVAILABLE', 'The configured Runner Gateway is not reachable');
    }
    const timeout = normalizeTimeout(timeoutMs);
    const body = JSON.stringify({ language, code, stdin, timeLimitMs: timeout });
    if (new TextEncoder().encode(body).byteLength > BODY_LIMIT) {
      throw new AppError('VALIDATION', 'Code request exceeds the 100 KB gateway limit');
    }
    const controller = new AbortController();
    this.requests.add(controller);
    const timer = setTimeout(() => controller.abort(), timeout + 2_000);
    try {
      const endpoint = new URL('/v1/run', url);
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
        credentials: 'omit',
        signal: controller.signal,
      });
      if (!response.ok) {
        throw new AppError('RUNNER_UNAVAILABLE', `Runner Gateway returned status ${response.status}`);
      }
      const result: unknown = await response.json();
      if (!isRunResult(result)) {
        throw new AppError('INTERNAL', 'Runner Gateway returned an invalid response');
      }
      return {
        ...result,
        stdout: capRunnerOutput(result.stdout, OUTPUT_LIMIT),
        stderr: capRunnerOutput(result.stderr, OUTPUT_LIMIT),
      };
    } catch (error) {
      if (error instanceof AppError) throw error;
      if (controller.signal.aborted) {
        return {
          stdout: '',
          stderr: 'Execution timed out',
          exitCode: 124,
          timeMs: timeout,
          timedOut: true,
        };
      }
      throw new AppError('RUNNER_UNAVAILABLE', 'Runner Gateway could not execute the program');
    } finally {
      clearTimeout(timer);
      this.requests.delete(controller);
    }
  }

  killAll(): void {
    for (const controller of this.requests) controller.abort();
    this.requests.clear();
  }
}

function isRunResult(value: unknown): value is RunResult {
  if (typeof value !== 'object' || value === null) return false;
  const result = value as Record<string, unknown>;
  return typeof result.stdout === 'string'
    && typeof result.stderr === 'string'
    && typeof result.exitCode === 'number'
    && typeof result.timeMs === 'number'
    && typeof result.timedOut === 'boolean';
}
