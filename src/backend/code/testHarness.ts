import type { CodeResult, RunResult } from '../../contracts';

export interface ProblemTest {
  input: string;
  expected: string;
  seedSql?: string;
}

export interface ProblemDefinition {
  id: string;
  title: string;
  difficulty: 1 | 2 | 3;
  topics: string[];
  statement: string;
  starter: Record<string, string>;
  visibleTests: ProblemTest[];
  hiddenTests: ProblemTest[];
  timeLimitMs: number;
  hints: string[];
  functionName: string;
  seedSql: string;
  orderMatters?: boolean;
  unorderedResult?: boolean;
}

export interface TestExecution {
  result: RunResult;
  actualValue?: unknown;
  passedOverride?: boolean;
}

export type TestExecutor = (
  test: ProblemTest,
  seedSql: string,
) => Promise<TestExecution>;

export async function evaluateProblem(
  problem: ProblemDefinition,
  execute: TestExecutor,
  scoreQuality: (source: string) => number,
  source: string,
): Promise<CodeResult> {
  const tests = [
    ...problem.visibleTests.map((test) => ({ test, hidden: false })),
    ...problem.hiddenTests.map((test) => ({ test, hidden: true })),
  ];
  const perTest: CodeResult['perTest'] = [];
  let timedOut = false;
  for (const { test, hidden } of tests) {
    if (timedOut) {
      perTest.push({ index: perTest.length, hidden, ok: false, timeMs: 0 });
      continue;
    }
    const execution = await execute(test, test.seedSql ?? problem.seedSql);
    const result = execution.result;
    const ok = result.exitCode === 0
      && !result.timedOut
      && (execution.passedOverride ?? compareExpected(
        execution.actualValue ?? result.stdout,
        test.expected,
        problem.unorderedResult ?? false,
      ));
    timedOut ||= result.timedOut;
    perTest.push({
      index: perTest.length,
      hidden,
      ok,
      ...(!hidden ? { actual: result.stdout.slice(0, 4_096) } : {}),
      timeMs: Math.max(0, result.timeMs),
    });
  }
  const passed = perTest.filter((test) => test.ok).length;
  const passRate = tests.length ? passed / tests.length * 100 : 0;
  const averageTime = perTest.length
    ? perTest.reduce((sum, test) => sum + test.timeMs, 0) / perTest.length
    : 0;
  const efficiency = Math.max(0, Math.min(100, 100 - averageTime / problem.timeLimitMs * 100));
  const quality = Math.max(0, Math.min(100, scoreQuality(source)));
  const score = Math.round(passRate * 0.7 + efficiency * 0.15 + quality * 0.15);
  return { passed, total: tests.length, score, perTest, timedOut };
}

export function compareExpected(
  actual: unknown,
  expectedJson: string,
  unordered = false,
): boolean {
  let expected: unknown;
  try {
    expected = JSON.parse(expectedJson) as unknown;
  } catch {
    return String(actual).trim() === expectedJson.trim();
  }
  const normalizedActual = normalize(actual, unordered);
  const normalizedExpected = normalize(expected, unordered);
  return JSON.stringify(normalizedActual) === JSON.stringify(normalizedExpected);
}

function normalize(value: unknown, unordered: boolean): unknown {
  if (Array.isArray(value)) {
    const normalized = value.map((item) => normalize(item, unordered));
    if (!unordered) return normalized;
    return normalized.sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)));
  }
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => [key, normalize(item, unordered)]),
  );
}

export function codeQualityScore(source: string, functionName: string): number {
  const lines = source.split(/\r?\n/).filter((line) => line.trim() && !line.trim().startsWith('//'));
  const named = functionName
    ? new RegExp(`\\b(?:function\\s+${escapeRegExp(functionName)}|def\\s+${escapeRegExp(functionName)})\\b`).test(source)
      || /\b(?:SELECT|WITH)\b/i.test(source)
    : true;
  const lengthScore = Math.max(0, 100 - Math.max(0, lines.length - 25) * 2);
  const hardcoded = /\breturn\s+(?:['"][^'"]{0,80}['"]|\d+|(?:\[\s*\]|\{\s*\}))\s*;?\s*(?:\}|$)/m.test(source);
  return Math.max(0, Math.min(100, (named ? 35 : 0) + lengthScore * 0.45 + (hardcoded ? 0 : 20)));
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
