import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppError } from '../../src/contracts';
import { createBackend } from '../../src/backend';

describe.each([
  { name: 'mockBackend', useMock: true },
  { name: 'realBackend', useMock: false },
])('$name contract', ({ useMock }) => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('exposes every backend service', () => {
    const backend = createBackend({ useMock });
    expect(Object.keys(backend).sort()).toEqual([
      'auth',
      'chat',
      'code',
      'events',
      'history',
      'interview',
      'notes',
      'packs',
      'progress',
      'report',
      'resume',
      'settings',
      'voice',
    ].sort());
  });

  it('registers and logs in through the AuthApi', async () => {
    const backend = createBackend({ useMock });
    const username = `contract-${crypto.randomUUID()}`;
    const registration = await backend.auth.register(username, 'contract-password', 'Contract User');
    expect(registration.profile.username).toBe(username);
    expect(registration.recoveryKey).toHaveLength(24);
    backend.auth.lock();
    await expect(backend.auth.login(username, 'contract-password'))
      .resolves.toMatchObject({ id: registration.profile.id, isGuest: false });
    backend.auth.lock();
  });

  it('returns AUTH_INVALID with one message for unknown users and wrong passwords', async () => {
    const backend = createBackend({ useMock });
    const username = `invalid-${crypto.randomUUID()}`;
    await backend.auth.register(username, 'contract-password');
    backend.auth.lock();
    const wrongPassword = backend.auth.login(username, 'incorrect-password');
    const unknownUser = backend.auth.login(`missing-${crypto.randomUUID()}`, 'incorrect-password');
    const [wrongError, missingError] = await Promise.all([
      wrongPassword.catch((error: unknown) => error),
      unknownUser.catch((error: unknown) => error),
    ]);
    expect(wrongError).toMatchObject({ name: 'AppError', code: 'AUTH_INVALID' });
    expect(missingError).toMatchObject({ name: 'AppError', code: 'AUTH_INVALID' });
    expect((wrongError as AppError).message).toBe((missingError as AppError).message);
    backend.auth.lock();
  });

  it('rejects invalid credentials with VALIDATION', async () => {
    const backend = createBackend({ useMock });
    await expect(backend.auth.register('', 'short')).rejects.toMatchObject({
      name: 'AppError',
      code: 'VALIDATION',
    } satisfies Partial<AppError>);
  });

  it('provides fixture shapes when using the mock backend', async () => {
    if (!useMock) return;
    const backend = createBackend({ useMock });
    const [profiles, sessions, problems, dashboard] = await Promise.all([
      backend.auth.listProfiles(),
      backend.history.list(),
      backend.code.problems(),
      backend.progress.dashboard(),
    ]);
    const questions = await backend.interview.plan({
      mode: 'technical',
      style: 'standard',
      topics: ['TypeScript'],
      questionCount: 5,
      voice: false,
    });

    expect(profiles).toHaveLength(3);
    expect(questions.questions).toHaveLength(12);
    expect(sessions).toHaveLength(5);
    expect(problems).toHaveLength(6);
    expect(dashboard.radar).toHaveProperty('knowledge');
  });

  it('runs the scripted mock and real text interview event flows', async () => {
    const backend = createBackend({ useMock });
    if (!useMock) await backend.auth.guest();
    if (!useMock) {
      const shown: number[] = [];
      const states: string[] = [];
      let completed = false;
      const removeShown = backend.events.on('QUESTION_SHOWN', ({ index }) => shown.push(index));
      const removeState = backend.events.on('INTERVIEW_STATE', ({ state }) => states.push(state));
      const removeDone = backend.events.on('SESSION_DONE', () => {
        completed = true;
      });
      const plan = await backend.interview.plan({
        mode: 'technical',
        style: 'standard',
        topics: [],
        questionCount: 5,
        voice: false,
        jdText: 'TypeScript software engineering interview with testing, memory management, and system design experience.',
      });
      await backend.interview.start(plan.sessionId);
      for (let index = 0; index < plan.questions.length; index += 1) {
        const nextStep = new Promise<void>((resolve) => {
          const removeNextQuestion = backend.events.on('QUESTION_SHOWN', ({ index: nextIndex }) => {
            if (nextIndex === index + 1) {
              removeNextQuestion();
              removeSessionDone();
              resolve();
            }
          });
          const removeSessionDone = backend.events.on('SESSION_DONE', () => {
            removeNextQuestion();
            removeSessionDone();
            resolve();
          });
        });
        backend.interview.command(plan.sessionId, 'skip');
        await nextStep;
      }
      removeShown();
      removeState();
      removeDone();
      expect(shown).toHaveLength(plan.questions.length);
      expect(states).toContain('listening');
      expect(completed).toBe(true);
      return;
    }
    const seen: string[] = [];
    const partialTimes: number[] = [];
    const start = Date.now();
    const eventTypes = [
      'SPEECH_START',
      'PARTIAL_TRANSCRIPT',
      'ANSWER_END',
      'SCORED',
      'TTS_START',
      'TTS_END',
      'INTERVIEW_STATE',
      'SESSION_DONE',
    ] as const;
    const unsubscribers = eventTypes.map((type) =>
      backend.events.on(type, () => {
        seen.push(type);
        if (type === 'PARTIAL_TRANSCRIPT') partialTimes.push(Date.now());
      }),
    );
    const plan = await backend.interview.plan({
      mode: 'technical',
      style: 'standard',
      topics: useMock ? ['TypeScript'] : [],
      questionCount: 5,
      voice: true,
      ...(useMock ? {} : {
        jdText: 'TypeScript software engineering interview with testing, memory management, and system design experience.',
      }),
    });

    await backend.interview.start(plan.sessionId);
    unsubscribers.forEach((unsubscribe) => unsubscribe());

    expect(seen).toContain('SPEECH_START');
    expect(seen).toContain('ANSWER_END');
    expect(seen).toContain('SCORED');
    expect(seen).toContain('TTS_START');
    expect(seen).toContain('TTS_END');
    expect(seen).toContain('SESSION_DONE');
    expect(seen.filter((type) => type === 'PARTIAL_TRANSCRIPT')).toHaveLength(15);
    expect(seen.filter((type) => type === 'INTERVIEW_STATE'))
      .toHaveLength(useMock ? 4 : 5);
    expect(Date.now() - start).toBeGreaterThanOrEqual(2_900);
    expect(partialTimes.at(-1)! - partialTimes[0]).toBeGreaterThanOrEqual(2_700);
    expect(partialTimes.at(-1)! - partialTimes[0]).toBeLessThan(4_000);
  });

  it('streams chat tokens at approximately 30 ms per token', async () => {
    const backend = createBackend({ useMock });
    if (!useMock) await backend.auth.guest();
    const threadId = await backend.chat.newThread();
    const tokens: number[] = [];
    const finished = new Promise<void>((resolve) => {
      backend.events.on('CHAT_TOKEN', ({ done }) => {
        if (done) resolve();
        else tokens.push(Date.now());
      });
    });
    await backend.chat.send(threadId, 'How should I structure my answer?');
    await finished;
    if (useMock) expect(tokens).toHaveLength(5);
    else expect(tokens.length).toBeGreaterThan(1);
    expect(tokens[1] - tokens[0]).toBeGreaterThanOrEqual(20);
    expect(tokens[1] - tokens[0]).toBeLessThan(300);
  });
});
