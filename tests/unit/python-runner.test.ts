import { afterEach, describe, expect, it, vi } from 'vitest';
import { PythonRunner } from '../../src/backend/code/PythonRunner';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('PythonRunner', () => {
  it('settles a run when the worker is stopped during initialization', async () => {
    vi.stubGlobal('Worker', PausedWorker);
    const runner = new PythonRunner();
    const running = runner.run('print(1)');

    runner.killAll();

    await expect(running).rejects.toMatchObject({ code: 'RUNNER_UNAVAILABLE' });
  });
});

class PausedWorker {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  terminated = false;

  postMessage(): void {}

  terminate(): void {
    this.terminated = true;
  }
}
