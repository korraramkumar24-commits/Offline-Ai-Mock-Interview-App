import { AppError } from '../../contracts';
import type { EventBus } from '../../contracts/events';

export async function probe(url: string, timeoutMs: number): Promise<boolean> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new AppError('VALIDATION', 'Probe timeout must be a positive number');
  }
  const parsedUrl = localRunnerUrl(url);

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(parsedUrl.href, {
      method: 'GET',
      signal: controller.signal,
      cache: 'no-store',
      credentials: 'omit',
    });
    return response.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timeout);
  }
}

export class ConnectivityMonitor {
  private readonly runnerUrl: () => Promise<string | undefined>;
  private readonly events: EventBus;
  private readonly intervalMs: number;
  private readonly timeoutMs: number;
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(
    runnerUrl: () => Promise<string | undefined>,
    events: EventBus,
    intervalMs = 30_000,
    timeoutMs = 3_000,
  ) {
    this.runnerUrl = runnerUrl;
    this.events = events;
    this.intervalMs = intervalMs;
    this.timeoutMs = timeoutMs;
  }

  start(): void {
    if (this.timer || typeof window === 'undefined') return;
    void this.check();
    this.timer = setInterval(() => void this.check(), this.intervalMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  private async check(): Promise<void> {
    const online = typeof navigator === 'undefined' ? true : navigator.onLine;
    let runnerReachable = false;
    try {
      const url = await this.runnerUrl();
      if (url?.trim()) {
        extendRunnerCsp(url);
        runnerReachable = await probe(runnerHealthUrl(url), this.timeoutMs);
      }
    } catch (error) {
      const failure = error instanceof AppError
        ? error
        : new AppError('INTERNAL', 'Runner connectivity could not be checked');
      this.events.emit('ERROR', { code: failure.code, message: failure.message });
    }
    this.events.emit('CONNECTIVITY', { online, runnerReachable });
  }
}

export function runnerHealthUrl(value: string): string {
  const url = localRunnerUrl(value);
  url.pathname = '/v1/health';
  return url.href;
}

function localRunnerUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new AppError('VALIDATION', 'Runner URL is invalid');
  }
  if (
    url.protocol !== 'http:'
    || url.username
    || url.password
    || url.search
    || url.hash
    || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname.toLowerCase())
  ) {
    throw new AppError('VALIDATION', 'Runner URL must use localhost in offline mode');
  }
  return url;
}

export function extendRunnerCsp(value: string): void {
  const url = new URL(runnerHealthUrl(value));
  if (typeof document === 'undefined') return;
  const meta = document.querySelector<HTMLMetaElement>('meta[http-equiv="Content-Security-Policy"]');
  if (!meta) return;
  const policies = meta.content.split(';').map((policy) => policy.trim()).filter(Boolean);
  const connectIndex = policies.findIndex((policy) => policy.startsWith('connect-src '));
  if (connectIndex < 0) return;
  const values = policies[connectIndex].split(/\s+/);
  if (!values.includes(url.origin)) values.push(url.origin);
  policies[connectIndex] = values.join(' ');
  meta.content = `${policies.join('; ')};`;
}
