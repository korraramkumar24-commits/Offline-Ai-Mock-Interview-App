import type {
  BackendApi,
  ChatApi,
  CodeApi,
  HistoryApi,
  InterviewApi,
  NotesApi,
  PackApi,
  ProgressApi,
  ReportApi,
  ResumeApi,
  Settings,
  SettingsApi,
  VoiceApi,
  AuthApi,
} from '../../contracts';
import { AppError } from '../../contracts';
import { InMemoryEventBus } from '../core/events';
import {
  fixtureAnswer,
  fixtureAnswers,
  fixtureProblems,
  fixtureQuestions,
  fixtureResume,
  fixtureSession,
  fixtureUser,
  fixtureUsers,
  fixtureSessions,
} from './fixtures';

const wait = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

export function createMockBackend(): BackendApi {
  const events = new InMemoryEventBus();
  let unlocked = true;
  let currentProfile = fixtureUser;
  const profiles = [...fixtureUsers];
  const passwords = new Map(profiles.map((profile) => [profile.username, 'password']));
  const recoveryKeys = new Map<string, string>();
  let mockRecoverySequence = 0;
  let settings: Settings = {
    silenceMs: 1800,
    ttsSpeed: 1,
    fontScale: 1,
    highContrast: false,
    recordAudio: false,
    language: 'en',
    autoLockMin: 15,
  };
  const sessions = new Map(fixtureSessions.map((session) => [session.id, session]));
  const answers = new Map(fixtureAnswers.map((answer) => [answer.id, answer]));
  const threads = new Map<string, {
    id: string;
    role: 'user' | 'assistant';
    content: string;
    sources?: string[];
    createdAt: number;
  }[]>();

  const auth: AuthApi = {
    register: async (username, password, displayName) => {
      const normalizedUsername = username.trim().toLocaleLowerCase();
      if (!normalizedUsername || normalizedUsername === 'guest' || password.length < 8) {
        throw new AppError('VALIDATION', 'Username is required and password must be at least 8 characters');
      }
      if (profiles.some((profile) => profile.username === normalizedUsername)) {
        throw new AppError('VALIDATION', 'A profile with that username already exists');
      }
      const profile = {
        ...fixtureUser,
        id: `user-${normalizedUsername}`,
        username: normalizedUsername,
        displayName: displayName?.trim() || normalizedUsername,
        createdAt: Date.now(),
      };
      profiles.push(profile);
      passwords.set(normalizedUsername, password);
      const recoveryKey = `MOCK-RECOVERY-${String(++mockRecoverySequence).padStart(10, '0')}`;
      recoveryKeys.set(normalizedUsername, recoveryKey);
      currentProfile = profile;
      unlocked = true;
      return {
        profile,
        recoveryKey,
      };
    },
    login: async (username, password) => {
      const normalizedUsername = username.trim().toLocaleLowerCase();
      const profile = profiles.find((candidate) => candidate.username === normalizedUsername);
      if (!profile || passwords.get(normalizedUsername) !== password) {
        throw new AppError('AUTH_INVALID', 'Invalid username or password');
      }
      unlocked = true;
      currentProfile = profile;
      events.emit('LOCK_CHANGED', { locked: false });
      return profile;
    },
    loginWithRecoveryKey: async (username, key, newPassword) => {
      const normalizedUsername = username.trim().toLocaleLowerCase();
      const profile = profiles.find((candidate) => candidate.username === normalizedUsername);
      if (!profile || recoveryKeys.get(normalizedUsername) !== key) {
        throw new AppError('AUTH_INVALID', 'Invalid recovery key');
      }
      if (newPassword.length < 8) throw new AppError('VALIDATION', 'Password must be at least 8 characters');
      passwords.set(normalizedUsername, newPassword);
      currentProfile = profile;
      unlocked = true;
      events.emit('LOCK_CHANGED', { locked: false });
      return profile;
    },
    guest: async () => {
      currentProfile = { ...fixtureUser, id: 'guest', username: 'guest', isGuest: true };
      unlocked = true;
      events.emit('LOCK_CHANGED', { locked: false });
      return currentProfile;
    },
    lock: () => {
      unlocked = false;
      events.emit('LOCK_CHANGED', { locked: true });
    },
    isUnlocked: () => unlocked,
    current: () => (unlocked ? currentProfile : null),
    listProfiles: async () => profiles.map(({ id, username, displayName }) => ({ id, username, displayName })),
    lockoutRemainingMs: () => 0,
    onLockChange: (fn) => events.on('LOCK_CHANGED', ({ locked }) => fn(locked)),
  };

  const voice: VoiceApi = {
    deviceCheck: async () => ({
      micOk: true,
      noiseDb: 32,
      localVoices: ['local-en'],
      webgpu: false,
      ramGb: 8,
      tier: 'base',
    }),
    startListening: async () => {
      events.emit('SPEECH_START', undefined);
      const chunks = [
        'TypeScript', ' uses', ' structural', ' typing', ' because', ' values', ' are',
        ' compatible', ' by', ' their', ' members', ' rather', ' than', ' declared',
        ' identity.',
      ];
      for (const text of chunks) {
        await wait(200);
        events.emit('PARTIAL_TRANSCRIPT', { text });
      }
      events.emit('ANSWER_END', {
        transcript: 'TypeScript uses structural typing.',
        words: [],
        audioMs: 3_000,
      });
    },
    stopListening: () => undefined,
    setSilenceMs: (ms) => { settings = { ...settings, silenceMs: ms }; },
    speak: async (text) => {
      events.emit('TTS_START', undefined);
      events.emit('TTS_CAPTION', { sentence: text });
      await wait(100);
      events.emit('TTS_END', undefined);
    },
    stopSpeaking: () => undefined,
    setSpeedMultiplier: (m) => { settings = { ...settings, ttsSpeed: m }; },
    micLevel: (fn) => events.on('MIC_LEVEL', ({ rms }) => fn(rms)),
  };

  const notes: NotesApi = {
    importFile: async () => ({
      noteSetId: 'note-1',
      topics: 3,
      chunks: 12,
      possibleQuestions: 18,
    }),
    listNoteSets: async () => [
      { id: 'note-1', title: 'Interview Notes', source: 'notes.pdf', topics: ['TypeScript', 'React'] },
    ],
    deleteNoteSet: async () => undefined,
  };

  const chat: ChatApi = {
    newThread: async () => {
      const id = `thread-${threads.size + 1}`;
      threads.set(id, []);
      return id;
    },
    send: async (threadId, text) => {
      const messageId = `message-${Date.now()}`;
      const history = threads.get(threadId) ?? [];
      history.push({ id: `q-${messageId}`, role: 'user', content: text, createdAt: Date.now() });
      threads.set(threadId, history);
      const tokens = ['That ', 'is ', 'a ', 'good ', 'point.'];
      void (async () => {
        for (const token of tokens) {
          await wait(30);
          events.emit('CHAT_TOKEN', { threadId, messageId, token, done: false });
        }
        events.emit('CHAT_TOKEN', { threadId, messageId, token: '', done: true });
      })();
      return { messageId };
    },
    history: async (threadId) => threads.get(threadId) ?? [],
    engine: () => 'rules',
  };

  const interview: InterviewApi = {
    plan: async (cfg) => {
      const sessionId = `session-${crypto.randomUUID()}`;
      sessions.set(sessionId, {
        id: sessionId,
        startedAt: Date.now(),
        mode: cfg.mode,
        totalScore: 0,
        contentAvg: 0,
        deliveryAvg: 0,
        questionCount: cfg.questionCount,
        status: 'in_progress',
      });
      return { sessionId, questions: fixtureQuestions };
    },
    start: async (sessionId) => {
      events.emit('INTERVIEW_STATE', { sessionId, state: 'speaking', index: 0, total: 1 });
      events.emit('QUESTION_SHOWN', { question: fixtureQuestions[0], index: 0 });
      await voice.speak(fixtureQuestions[0].text);
      events.emit('INTERVIEW_STATE', { sessionId, state: 'listening', index: 0, total: 1 });
      await voice.startListening();
      events.emit('INTERVIEW_STATE', { sessionId, state: 'scoring', index: 0, total: 1 });
      await wait(200);
      events.emit('SCORED', {
        answerId: fixtureAnswer.id,
        score: fixtureAnswer.score,
        coaching: fixtureAnswer.coaching,
      });
      const done = { ...fixtureSession, id: sessionId, status: 'completed' as const };
      sessions.set(sessionId, done);
      events.emit('INTERVIEW_STATE', { sessionId, state: 'done', index: 1, total: 1 });
      events.emit('SESSION_DONE', { summary: done });
    },
    submitText: async (sessionId, text) => {
      if (!sessions.has(sessionId)) throw new AppError('NOT_FOUND', 'Interview session was not found');
      const transcript = text.trim();
      if (!transcript) throw new AppError('VALIDATION', 'Answer text cannot be empty');
      const tokens = transcript.match(/\S+/g) ?? [];
      const millisecondsPerWord = 400;
      events.emit('SPEECH_START', undefined);
      events.emit('PARTIAL_TRANSCRIPT', { text: transcript });
      events.emit('ANSWER_END', {
        transcript,
        words: tokens.map((word, index) => ({
          text: word,
          start: (index * millisecondsPerWord) / 1000,
          end: ((index + 1) * millisecondsPerWord) / 1000,
        })),
        audioMs: tokens.length * millisecondsPerWord,
      });
    },
    command: () => undefined,
    retry: async (answerId) => answers.get(answerId) ?? fixtureAnswer,
    resumeUnfinished: async () => null,
    finish: async (sessionId) => {
      const summary = sessions.get(sessionId) ?? fixtureSession;
      return { ...summary, status: 'completed', endedAt: Date.now() };
    },
  };

  const resume: ResumeApi = {
    analyze: async () => fixtureResume,
    list: async () => [{ id: fixtureResume.id, fileName: 'resume.pdf', atsScore: fixtureResume.atsScore, createdAt: Date.now() }],
    get: async () => fixtureResume,
    remove: async () => undefined,
  };

  const code: CodeApi = {
    languages: async () => [
      { id: 'javascript', label: 'JavaScript', mode: 'offline' },
      { id: 'python', label: 'Python', mode: 'offline' },
    ],
    problems: async (filter) => fixtureProblems
      .filter((problem) => filter?.difficulty === undefined || problem.difficulty === filter.difficulty)
      .filter((problem) => filter?.topic === undefined || problem.topics.includes(filter.topic))
      .map(({ id, title, difficulty, topics }) => ({ id, title, difficulty, topics })),
    getProblem: async (id) => {
      const problem = fixtureProblems.find((candidate) => candidate.id === id);
      if (!problem) throw new AppError('NOT_FOUND', 'Problem not found');
      return problem;
    },
    run: async () => ({ stdout: 'ok\n', stderr: '', exitCode: 0, timeMs: 12, timedOut: false }),
    submit: async () => ({
      passed: 1,
      total: 1,
      score: 100,
      perTest: [{ index: 0, hidden: false, ok: true, timeMs: 12 }],
      timedOut: false,
    }),
    killAll: () => undefined,
  };

  const history: HistoryApi = {
    list: async (filter, page) => {
      const matched = [...sessions.values()]
        .filter((session) => filter?.mode === undefined || session.mode === filter.mode)
        .filter((session) => filter?.from === undefined || session.startedAt >= filter.from)
        .filter((session) => filter?.to === undefined || session.startedAt <= filter.to)
        .filter((session) => filter?.minScore === undefined || session.totalScore >= filter.minScore)
        .filter((session) => filter?.maxScore === undefined || session.totalScore <= filter.maxScore);
      return page ? matched.slice(page.offset, page.offset + page.limit) : matched;
    },
    detail: async (sessionId) => ({
      summary: sessions.get(sessionId) ?? fixtureSession,
      answers: [...answers.values()].filter((answer) => answer.sessionId === sessionId),
    }),
    compare: async () => ({
      deltaTotal: 4,
      byTopic: { TypeScript: 6 },
      bySignal: { confidence: 3 },
    }),
    exportCsv: async () => new Blob(['session_id,total_score\n']),
    remove: async (sessionId) => { sessions.delete(sessionId); },
  };

  const progress: ProgressApi = {
    dashboard: async () => ({
      trend: [{ t: Date.now() - 86400000, score: 76 }, { t: Date.now(), score: 82 }],
      topicMastery: { TypeScript: 82, SystemDesign: 68 },
      radar: { knowledge: 82, clarity: 78, pace: 75, fillers: 88, structure: 80 },
      streakDays: 3,
      weakest: ['SystemDesign'],
      todaysPlan: { dueCards: 4, suggestion: 'Practice TypeScript follow-ups.' },
    }),
    dueCards: async () => fixtureQuestions.map((question) => ({ id: `card-${question.id}`, question })),
    reviewCard: async () => undefined,
    badges: async () => [{ key: 'first-session', label: 'First Session', awardedAt: Date.now() }],
  };

  const report: ReportApi = {
    buildSessionPdf: async () => new Blob(['mock pdf'], { type: 'application/pdf' }),
    buildProgressPdf: async () => new Blob(['mock pdf'], { type: 'application/pdf' }),
    save: async () => undefined,
  };

  const packs: PackApi = {
    list: async () => [],
    importFile: async (file) => {
      events.emit('PACK_PROGRESS', { packId: file.name, file: file.name, pct: 100, stage: 'complete' });
    },
    remove: async () => undefined,
    readiness: async () => ({ offlineReady: true, missing: [] }),
    storage: async () => ({ usage: 0, quota: 0, persisted: true }),
    requestPersistence: async () => true,
  };

  const settingsApi: SettingsApi = {
    get: async () => settings,
    update: async (patch) => { settings = { ...settings, ...patch }; return settings; },
    exportData: async () => new Blob(['mock-export']),
    importData: async () => undefined,
    eraseAll: async () => {
      sessions.clear();
      threads.clear();
      answers.clear();
    },
  };

  return {
    auth,
    voice,
    notes,
    chat,
    interview,
    resume,
    code,
    history,
    progress,
    report,
    packs,
    settings: settingsApi,
    events,
  };
}
