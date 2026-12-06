import problems from './problems.json';
import { AppError, type CodeApi, type CodeResult, type Problem, type ProblemMeta, type RunResult } from '../../contracts';
import type { EventBus } from '../../contracts/events';
import { requireActiveSession } from '../core/crypto';
import { ProgressRepo } from '../core/ProgressRepo';
import { SessionRepo } from '../core/SessionRepo';
import { CodeRepo } from './CodeRepo';
import { compareSqlRows, type SqlRunResult } from './SqlRunner';
import { normalizeTimeout, type JsExecutionRequest } from './jsRunner';
import { RunnerManager, normalizeLanguage, type RunnerKind } from './runnerManager';
import {
  codeQualityScore,
  evaluateProblem,
  type ProblemDefinition,
  type ProblemTest,
  type TestExecution,
} from './testHarness';

const catalog = problems as ProblemDefinition[];
const RUN_OUTPUT_CHUNK = 1_024;
const MAX_SOURCE_BYTES = 100 * 1024;

export interface CodeRunnerManager {
  chooseRunner(language: string): Promise<RunnerKind>;
  languages(): Promise<Awaited<ReturnType<CodeApi['languages']>>>;
  killAll(): void;
  js: { run(request: JsExecutionRequest): Promise<RunResult>; killAll(): void };
  python: { run(code: string, stdin?: string, timeoutMs?: number): Promise<RunResult>; killAll(): void };
  sql: { run(code: string, seedSql?: string, timeoutMs?: number): Promise<SqlRunResult>; killAll(): void };
  remote: {
    run(base: string | undefined, language: string, code: string, stdin?: string, timeoutMs?: number): Promise<RunResult>;
    killAll(): void;
  };
}

export class CodeService implements CodeApi {
  private readonly events: EventBus;
  private readonly settings: import('../../contracts').SettingsApi;
  private readonly repository: CodeRepo;
  private readonly sessions: SessionRepo;
  private readonly progress: ProgressRepo;
  private readonly runners: CodeRunnerManager;

  constructor(
    events: EventBus,
    settings: import('../../contracts').SettingsApi,
    repository = new CodeRepo(),
    sessions = new SessionRepo(),
    progress = new ProgressRepo(),
    runners?: CodeRunnerManager,
  ) {
    this.events = events;
    this.settings = settings;
    this.repository = repository;
    this.sessions = sessions;
    this.progress = progress;
    this.runners = runners ?? new RunnerManager(settings, events);
  }

  languages(): Promise<Awaited<ReturnType<CodeApi['languages']>>> {
    return this.runners.languages();
  }

  async problems(filter?: { difficulty?: number; topic?: string }): Promise<ProblemMeta[]> {
    requireActiveSession();
    return catalog
      .filter((problem) => filter?.difficulty === undefined || problem.difficulty === filter.difficulty)
      .filter((problem) => filter?.topic === undefined
        || problem.topics.some((topic) => topic.toLocaleLowerCase() === filter.topic?.toLocaleLowerCase()))
      .map(({ id, title, difficulty, topics }) => ({ id, title, difficulty, topics: [...topics] }));
  }

  async getProblem(id: string): Promise<Problem> {
    requireActiveSession();
    const problem = catalog.find((candidate) => candidate.id === id);
    if (!problem) throw new AppError('NOT_FOUND', 'Coding problem was not found');
    return {
      id: problem.id,
      title: problem.title,
      difficulty: problem.difficulty,
      topics: [...problem.topics],
      statement: problem.statement,
      starter: { ...problem.starter },
      visibleTests: problem.visibleTests.map(({ input, expected }) => ({ input, expected })),
      timeLimitMs: problem.timeLimitMs,
      hints: [...problem.hints],
    };
  }

  async run(request: {
    language: string;
    code: string;
    stdin?: string;
    timeoutMs?: number;
  }): Promise<RunResult> {
    requireActiveSession();
    validateCode(request.code);
    const timeoutMs = normalizeTimeout(request.timeoutMs);
    const language = normalizeLanguage(request.language);
    const kind = await this.runners.chooseRunner(language);
    const result = await this.execute(kind, language, request.code, request.stdin ?? '', timeoutMs);
    this.emitOutput(crypto.randomUUID(), result);
    return result;
  }

  async submit(request: {
    problemId: string;
    language: string;
    code: string;
    sessionId?: string;
  }): Promise<CodeResult> {
    requireActiveSession();
    validateCode(request.code);
    const problem = catalog.find((candidate) => candidate.id === request.problemId);
    if (!problem) throw new AppError('NOT_FOUND', 'Coding problem was not found');
    const language = normalizeLanguage(request.language);
    const sqlProblem = Boolean(problem.seedSql);
    if ((language === 'sql') !== sqlProblem) {
      throw new AppError('VALIDATION', sqlProblem
        ? 'This problem requires SQL'
        : 'Choose JavaScript or Python for this problem');
    }
    if (!sqlProblem && language !== 'javascript' && language !== 'python') {
      throw new AppError(
        'VALIDATION',
        'Coding challenge submissions support JavaScript or Python; use Run for gateway languages',
      );
    }
    if (request.sessionId) await this.sessions.get(request.sessionId);
    const kind = await this.runners.chooseRunner(language);
    const result = await evaluateProblem(
      problem,
      async (test, seedSql) => this.executeTest(kind, language, problem, request.code, test, seedSql),
      (source) => codeQualityScore(source, problem.functionName),
      request.code,
    );
    const isOffline = kind !== 'remote';
    await this.repository.add({
      id: crypto.randomUUID(),
      ...(request.sessionId ? { sessionId: request.sessionId } : {}),
      language,
      createdAt: Date.now(),
      source_code: request.code,
      result_json: result,
      offline: isOffline,
    });
    await this.progress.recordCodeAttempt(result, isOffline, Date.now());
    return result;
  }

  killAll(): void {
    this.runners.killAll();
  }

  private async execute(
    kind: RunnerKind,
    language: ReturnType<typeof normalizeLanguage>,
    code: string,
    stdin: string,
    timeoutMs: number,
    problem?: ProblemDefinition,
    test?: ProblemTest,
    seedSql = '',
  ): Promise<RunResult> {
    if (kind === 'js') {
      const request = test && problem?.functionName
        ? { code, stdin, timeoutMs, functionName: problem.functionName, input: test.input }
        : { code, stdin, timeoutMs };
      return this.runners.js.run(request);
    }
    if (kind === 'py') {
      const wrapped = test && problem?.functionName
        ? pythonTestProgram(code, problem.functionName, test.input)
        : code;
      return this.runners.python.run(wrapped, stdin, timeoutMs);
    }
    if (kind === 'sql') {
      const result = await this.runners.sql.run(code, seedSql, timeoutMs);
      return {
        stdout: result.stdout,
        stderr: result.stderr,
        exitCode: result.exitCode,
        timeMs: result.timeMs,
        timedOut: result.timedOut,
      };
    }
    const settings = await this.settings.get();
    return this.runners.remote.run(settings.runnerUrl, language, code, stdin, timeoutMs);
  }

  private async executeTest(
    kind: RunnerKind,
    language: ReturnType<typeof normalizeLanguage>,
    problem: ProblemDefinition,
    code: string,
    test: ProblemTest,
    seedSql: string,
  ): Promise<TestExecution> {
    if (kind === 'sql') {
      const sqlResult = await this.runners.sql.run(code, seedSql, problem.timeLimitMs);
      let expected: unknown;
      try {
        expected = JSON.parse(test.expected) as unknown;
      } catch {
        expected = [];
      }
      const ok = compareSqlRows(
        sqlResult.rows,
        Array.isArray(expected) ? expected as Record<string, unknown>[] : [],
        problem.orderMatters ?? false,
      );
      return {
        result: {
          ...sqlResult,
          exitCode: sqlResult.exitCode,
        },
        actualValue: sqlResult.rows,
        passedOverride: ok,
      };
    }
    const result = await this.execute(
      kind,
      language,
      code,
      '',
      problem.timeLimitMs,
      problem,
      test,
      seedSql,
    );
    let actualValue: unknown = result.stdout.trim();
    if (result.exitCode === 0) {
      try {
        actualValue = JSON.parse(result.stdout.trim()) as unknown;
      } catch {
        actualValue = result.stdout.trim();
      }
    }
    return { result, actualValue };
  }

  private emitOutput(runId: string, result: RunResult): void {
    for (const stream of ['stdout', 'stderr'] as const) {
      const output = result[stream];
      for (let offset = 0; offset < output.length; offset += RUN_OUTPUT_CHUNK) {
        this.events.emit('CODE_OUTPUT', {
          runId,
          stream,
          chunk: output.slice(offset, offset + RUN_OUTPUT_CHUNK),
        });
      }
    }
  }
}

function validateCode(code: string): void {
  if (typeof code !== 'string' || !code.trim()) {
    throw new AppError('VALIDATION', 'Code cannot be empty');
  }
  if (new TextEncoder().encode(code).byteLength > MAX_SOURCE_BYTES) {
    throw new AppError('VALIDATION', 'Code exceeds the 100 KB runner limit');
  }
}

function pythonTestProgram(code: string, functionName: string, input: string): string {
  return [
    'import json',
    code,
    `__tr_args = json.loads(${JSON.stringify(input)})`,
    'if not isinstance(__tr_args, list): __tr_args = [__tr_args]',
    `print(json.dumps(${functionName}(*__tr_args), separators=(',', ':'), sort_keys=True))`,
  ].join('\n');
}
