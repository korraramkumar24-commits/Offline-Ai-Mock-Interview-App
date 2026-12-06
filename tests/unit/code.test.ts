import { describe, expect, it } from 'vitest';
import {
  compareExpected,
  evaluateProblem,
  type ProblemDefinition,
} from '../../src/backend/code/testHarness';
import type { RunResult } from '../../src/contracts';

const problem: ProblemDefinition = {
  id: 'hidden-test-sample',
  title: 'Sample',
  difficulty: 1,
  topics: ['arrays'],
  statement: 'Return the result.',
  starter: { javascript: '', python: '' },
  visibleTests: [{ input: '[1]', expected: '2' }],
  hiddenTests: [{ input: '[2]', expected: '3' }],
  timeLimitMs: 1_000,
  hints: [],
  functionName: 'solve',
  seedSql: '',
};

const success = (stdout: string): RunResult => ({
  stdout,
  stderr: '',
  exitCode: 0,
  timeMs: 5,
  timedOut: false,
});

describe('coding challenge harness', () => {
  it('requires hidden tests to pass but does not disclose their actual output', async () => {
    const result = await evaluateProblem(
      problem,
      async (test) => ({
        result: success(test.input === '[1]' ? '2' : 'wrong hidden output'),
        actualValue: test.input === '[1]' ? 2 : 99,
      }),
      () => 100,
      'function solve(value) { return value + 1; }',
    );

    expect(result.passed).toBe(1);
    expect(result.total).toBe(2);
    expect(result.perTest[0]).toMatchObject({ hidden: false, ok: true, actual: '2' });
    expect(result.perTest[1]).toMatchObject({ hidden: true, ok: false });
    expect(result.perTest[1]).not.toHaveProperty('actual');
  });

  it('stops running remaining test cases after a timeout', async () => {
    let runs = 0;
    const result = await evaluateProblem(
      problem,
      async () => {
        runs += 1;
        return {
          result: { ...success(''), timedOut: true, exitCode: 124 },
        };
      },
      () => 0,
      '',
    );

    expect(runs).toBe(1);
    expect(result.timedOut).toBe(true);
    expect(result.perTest).toHaveLength(2);
    expect(result.perTest[1]).toMatchObject({ hidden: true, ok: false, timeMs: 0 });
  });

  it('compares SQL-style row arrays without requiring result order', () => {
    expect(compareExpected(
      [{ id: 2, name: 'Lin' }, { id: 1, name: 'Ada' }],
      '[{"id":1,"name":"Ada"},{"id":2,"name":"Lin"}]',
      true,
    )).toBe(true);
    expect(compareExpected(
      [{ id: 2 }, { id: 1 }],
      '[{"id":1},{"id":2}]',
      false,
    )).toBe(false);
  });
});
