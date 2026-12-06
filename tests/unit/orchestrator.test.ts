import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Question, SessionConfig, VoiceApi } from '../../src/contracts';
import { AuthService } from '../../src/backend/auth/AuthService';
import { AnswerRepo } from '../../src/backend/core/AnswerRepo';
import { InMemoryEventBus } from '../../src/backend/core/events';
import { clearAllTables, db } from '../../src/backend/core/db';
import { ProgressRepo } from '../../src/backend/core/ProgressRepo';
import { SessionRepo } from '../../src/backend/core/SessionRepo';
import { NoteRepo } from '../../src/backend/core/NoteRepo';
import { InterviewOrchestrator } from '../../src/backend/interview/orchestrator';
import type { PromptBank } from '../../src/backend/interview/promptBank';

const config: SessionConfig = {
  mode: 'technical',
  style: 'standard',
  topics: ['Polymorphism'],
  questionCount: 5,
  voice: false,
};

const promptBank: PromptBank = {
  greeting: { friendly: ['Hi {name}.'], standard: ['Welcome {name}.'], strict: ['Begin {name}.'], rapid: ['Ready {name}?'] },
  reaction: { friendly: ['Good effort.'], standard: ['Thank you.'], strict: ['Noted.'], rapid: ['Next.'] },
  'reaction-high': { friendly: ['Excellent.'], standard: ['Strong answer.'], strict: ['Strong.'], rapid: ['Good.'] },
  'reaction-low': { friendly: ['Keep building.'], standard: ['Add detail.'], strict: ['Be precise.'], rapid: ['Add detail.'] },
  transition: { friendly: ['Let us continue.'], standard: ['Next question.'], strict: ['Proceed.'], rapid: ['Next.'] },
};

function questions(): Question[] {
  return Array.from({ length: 5 }, (_, index) => ({
    id: `question-${index}`,
    type: index === 0 ? 'definition' : 'example',
    text: `Explain polymorphism in part ${index + 1}.`,
    expectedKeywords: ['polymorphism', 'interface', 'implementation'],
    difficulty: 1,
    source: 'template',
    topic: 'Polymorphism',
  }));
}

function makeVoice(): VoiceApi {
  return {
    deviceCheck: async () => ({
      micOk: false,
      noiseDb: -100,
      localVoices: [],
      webgpu: false,
      ramGb: 4,
      tier: 'base',
    }),
    startListening: vi.fn().mockResolvedValue(undefined),
    stopListening: vi.fn(),
    setSilenceMs: vi.fn(),
    speak: vi.fn().mockResolvedValue(undefined),
    stopSpeaking: vi.fn(),
    setSpeedMultiplier: vi.fn(),
    micLevel: () => () => undefined,
  };
}

describe('persisted interview orchestration', () => {
  let auth: AuthService | undefined;

  beforeEach(async () => {
    await clearAllTables();
  });

  afterEach(async () => {
    auth?.dispose();
    auth = undefined;
    await clearAllTables();
    vi.useRealTimers();
  });

  async function createRun() {
    const events = new InMemoryEventBus();
    auth = new AuthService(undefined, events);
    const { profile } = await auth.register(`orchestrator-${crypto.randomUUID()}`, 'secure-password');
    let timestamp = 1_700_000_000_000;
    const now = () => timestamp++;
    const sessionId = crypto.randomUUID();
    const sessionRepo = new SessionRepo();
    const answerRepo = new AnswerRepo();
    const voice = makeVoice();
    const plan = questions();
    await sessionRepo.add({
      id: sessionId,
      userId: profile.id,
      startedAt: now(),
      mode: config.mode,
      status: 'in_progress',
      totalScore: 0,
      contentAvg: 0,
      deliveryAvg: 0,
      questionCount: plan.length,
      config,
      questionIds: plan.map((question) => question.id),
      questionPlan: plan,
    });
    const orchestrator = new InterviewOrchestrator(
      events,
      voice,
      sessionRepo,
      answerRepo,
      new NoteRepo(),
      new ProgressRepo(),
      {
        loadPromptBank: async () => promptBank,
        getDisplayName: () => profile.displayName,
        now,
      },
    );
    return { events, orchestrator, answerRepo, sessionRepo, sessionId, voice };
  }

  it('completes five text answers, persists raw signals, and finishes progress', async () => {
    const { events, orchestrator, answerRepo, sessionRepo, sessionId } = await createRun();
    const states: string[] = [];
    const shown: number[] = [];
    const done = vi.fn();
    events.on('INTERVIEW_STATE', ({ state }) => states.push(state));
    events.on('QUESTION_SHOWN', ({ index }) => shown.push(index));
    events.on('SESSION_DONE', done);

    await orchestrator.start(sessionId);
    for (let index = 0; index < 5; index += 1) {
      await orchestrator.submitText(
        sessionId,
        'Polymorphism means an interface supports multiple implementations. For example, an interface can represent implementations.',
      );
    }

    const savedAnswers = await answerRepo.listForSession(sessionId);
    const session = await sessionRepo.get(sessionId);
    const rawRows = await db.answers.where('sessionId').equals(sessionId).toArray();
    expect(savedAnswers).toHaveLength(5);
    expect(savedAnswers.every((answer) => answer.score.signals.c.keywordCoverage === 100)).toBe(true);
    expect(savedAnswers.every((answer) => Number.isFinite(answer.score.signals.d.wpm))).toBe(true);
    expect(JSON.stringify(rawRows)).not.toContain('Polymorphism means an interface');
    expect(session.status).toBe('completed');
    expect(session.totalScore).toBeGreaterThan(0);
    expect(done).toHaveBeenCalledOnce();
    expect(shown).toEqual([0, 1, 2, 3, 4]);
    expect(states).toContain('listening');
    expect(states).toContain('done');
    expect(await db.progress.count()).toBe(1);
  });

  it('resumes after the last saved answer and ignores ANSWER_END outside LISTEN', async () => {
    const { events, orchestrator, answerRepo, sessionId, sessionRepo, voice } = await createRun();
    await events.emit('ANSWER_END', {
      transcript: 'unsolicited',
      words: [],
      audioMs: 0,
    });
    expect(await db.answers.count()).toBe(0);

    await orchestrator.start(sessionId);
    await orchestrator.submitText(
      sessionId,
      'Polymorphism means an interface supports multiple implementations. For example, an interface can represent implementations.',
    );
    const resumed = new InterviewOrchestrator(
      events,
      voice,
      sessionRepo,
      answerRepo,
      new NoteRepo(),
      new ProgressRepo(),
      { loadPromptBank: async () => promptBank },
    );
    await expect(resumed.resumeUnfinished()).resolves.toMatchObject({
      id: sessionId,
      status: 'in_progress',
    });
    const shown: number[] = [];
    events.on('QUESTION_SHOWN', ({ index }) => shown.push(index));
    await resumed.start(sessionId);
    expect(shown).toEqual([1]);
    await resumed.submitText(
      sessionId,
      'Polymorphism means an interface supports multiple implementations. For example, an interface can represent implementations.',
    );
    expect((await answerRepo.listForSession(sessionId))).toHaveLength(2);
  });

  it('re-asks the same question and links the retry to its earlier answer', async () => {
    const { events, orchestrator, answerRepo, sessionId } = await createRun();
    await orchestrator.start(sessionId);
    await orchestrator.submitText(
      sessionId,
      'Polymorphism means an interface supports multiple implementations. For example, an interface can represent implementations.',
    );
    const previous = (await answerRepo.listForSession(sessionId))[0];
    const repeatedQuestion = new Promise<void>((resolve) => {
      events.on('QUESTION_SHOWN', ({ question }) => {
        if (question.id === previous.question.id) resolve();
      });
    });
    const listeningAgain = new Promise<void>((resolve) => {
      events.on('INTERVIEW_STATE', ({ state }) => {
        if (state === 'listening') resolve();
      });
    });
    const retried = orchestrator.retry(previous.id);
    await Promise.all([repeatedQuestion, listeningAgain]);
    await orchestrator.submitText(
      sessionId,
      'Polymorphism means an interface supports multiple implementations. For example, an interface can represent implementations.',
    );
    await expect(retried).resolves.toMatchObject({
      question: { id: previous.question.id },
      followupOf: previous.id,
    });
  });
});
