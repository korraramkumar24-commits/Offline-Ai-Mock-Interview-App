import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthService } from '../../src/backend/auth/AuthService';
import { AuthRepo } from '../../src/backend/core/AuthRepo';
import { CodeRepo } from '../../src/backend/code/CodeRepo';
import { CodeService, type CodeRunnerManager } from '../../src/backend/code/CodeService';
import { db } from '../../src/backend/core/db';
import { ProgressRepo } from '../../src/backend/core/ProgressRepo';
import { SessionRepo } from '../../src/backend/core/SessionRepo';
import { createMockBackend } from '../../src/backend/mock/mockBackend';
import { DEFAULT_SETTINGS } from '../../src/backend/core/SettingsRepo';
import type { SettingsApi } from '../../src/contracts';
import type { JsExecutionRequest } from '../../src/backend/code/jsRunner';

beforeEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
});

describe('CodeApi', () => {
  it('lists problems, runs code, streams output, submits hidden tests, and kills runners', async () => {
    const backend = createMockBackend();
    const auth = new AuthService(new AuthRepo(), backend.events);
    await auth.guest();
    const streamed: string[] = [];
    backend.events.on('CODE_OUTPUT', ({ chunk }) => streamed.push(chunk));
    const runner = fakeRunner();
    const settings = settingsStub();
    const service = new CodeService(
      backend.events,
      settings,
      new CodeRepo(),
      new SessionRepo(),
      new ProgressRepo(),
      runner,
    );

    await expect(service.languages()).resolves.toMatchObject([
      { id: 'javascript', mode: 'offline' },
    ]);
    await expect(service.problems({ topic: 'arrays' })).resolves.toEqual(
      expect.arrayContaining([expect.objectContaining({ id: 'array-two-sum' })]),
    );
    await expect(service.getProblem('array-two-sum')).resolves.toMatchObject({
      id: 'array-two-sum',
      starter: { javascript: expect.any(String), python: expect.any(String) },
    });
    await expect(service.getProblem('missing')).rejects.toMatchObject({ code: 'NOT_FOUND' });

    await expect(service.run({ language: 'javascript', code: 'console.log("ok")' }))
      .resolves.toMatchObject({ stdout: 'run output', exitCode: 0 });
    expect(streamed).toContain('run output');

    const result = await service.submit({
      problemId: 'array-two-sum',
      language: 'javascript',
      code: 'function twoSum(nums, target) { return []; }',
    });
    expect(result).toMatchObject({ passed: 4, total: 4, timedOut: false });
    expect((await db.codeAttempts.toArray())[0]).toMatchObject({
      language: 'javascript',
      offline: true,
    });
    await expect(service.submit({
      problemId: 'array-two-sum',
      language: 'cpp',
      code: 'int main() {}',
    })).rejects.toMatchObject({ code: 'VALIDATION' });
    expect(runner.chooseRunner).toHaveBeenCalledTimes(2);

    service.killAll();
    expect(runner.killAll).toHaveBeenCalledOnce();
    auth.dispose();
  });
});

function fakeRunner(): CodeRunnerManager {
  const run = vi.fn(async (request: JsExecutionRequest) => {
    if (!request.input) {
      return { stdout: 'run output', stderr: '', exitCode: 0, timeMs: 1, timedOut: false };
    }
    const [values, target] = JSON.parse(request.input) as [number[], number];
    const indices = new Map<number, number>();
    let answer: number[] = [];
    for (let index = 0; index < values.length; index += 1) {
      const match = indices.get(target - values[index]);
      if (match !== undefined) {
        answer = [match, index];
        break;
      }
      indices.set(values[index], index);
    }
    return {
      stdout: JSON.stringify(answer),
      stderr: '',
      exitCode: 0,
      timeMs: 1,
      timedOut: false,
    };
  });
  return {
    chooseRunner: vi.fn(async () => 'js' as const),
    languages: vi.fn(async () => [{
      id: 'javascript',
      label: 'JavaScript',
      mode: 'offline' as const,
    }]),
    killAll: vi.fn(),
    js: { run, killAll: vi.fn() },
    python: {
      run: vi.fn(async () => ({ stdout: '', stderr: '', exitCode: 0, timeMs: 0, timedOut: false })),
      killAll: vi.fn(),
    },
    sql: {
      run: vi.fn(async () => ({
        rows: [],
        stdout: '[]',
        stderr: '',
        exitCode: 0,
        timeMs: 0,
        timedOut: false,
      })),
      killAll: vi.fn(),
    },
    remote: {
      run: vi.fn(async () => ({ stdout: '', stderr: '', exitCode: 0, timeMs: 0, timedOut: false })),
      killAll: vi.fn(),
    },
  };
}

function settingsStub(): SettingsApi {
  return {
    get: async () => ({ ...DEFAULT_SETTINGS }),
    update: async () => ({ ...DEFAULT_SETTINGS }),
    exportData: async () => new Blob(),
    importData: async () => {},
    eraseAll: async () => {},
  };
}
