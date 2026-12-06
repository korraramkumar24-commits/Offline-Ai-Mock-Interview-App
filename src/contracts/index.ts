export type ID = string;
export type Unsub = () => void;

export class AppError extends Error {
  public code:
    | 'AUTH_INVALID'
    | 'AUTH_LOCKED'
    | 'NOT_UNLOCKED'
    | 'NOT_FOUND'
    | 'VALIDATION'
    | 'MIC_DENIED'
    | 'MODEL_MISSING'
    | 'RUNNER_UNAVAILABLE'
    | 'TIMEOUT'
    | 'STORAGE_FULL'
    | 'CHECKSUM_MISMATCH'
    | 'INTERNAL';

  constructor(
    code:
      | 'AUTH_INVALID'
      | 'AUTH_LOCKED'
      | 'NOT_UNLOCKED'
      | 'NOT_FOUND'
      | 'VALIDATION'
      | 'MIC_DENIED'
      | 'MODEL_MISSING'
      | 'RUNNER_UNAVAILABLE'
      | 'TIMEOUT'
      | 'STORAGE_FULL'
      | 'CHECKSUM_MISMATCH'
      | 'INTERNAL',
    message: string,
  ) {
    super(message);
    this.code = code;
    this.name = 'AppError';
  }
}

export interface UserProfile {
  id: ID;
  username: string;
  displayName: string;
  createdAt: number;
  isGuest: boolean;
}

export interface WordTiming {
  text: string;
  start: number;
  end: number;
  conf?: number;
}

export type QType =
  | 'definition'
  | 'explain'
  | 'example'
  | 'why'
  | 'compare'
  | 'scenario'
  | 'fill_gap'
  | 'rapid_fire'
  | 'challenge'
  | 'interview_style'
  | 'followup'
  | 'hr'
  | 'resume'
  | 'coding';

export interface Question {
  id: ID;
  type: QType;
  text: string;
  expectedKeywords: string[];
  difficulty: 1 | 2 | 3;
  source: 'template' | 'llm' | 'resume' | 'jd';
  topic: string;
  chunkId?: ID;
}

export interface ContentSignals {
  keywordCoverage: number;
  semantic: number;
  completeness: number;
}

export interface DeliverySignals {
  wpm: number;
  fillersPerMin: number;
  fillerMap: Record<string, number>;
  longPauses: number;
  seconds: number;
  avgConfidence: number;
}

export interface ScoreBreakdown {
  content: number;
  delivery: number;
  final: number;
  signals: { c: ContentSignals; d: DeliverySignals };
}

export interface Coaching {
  wentWell: string[];
  improve: string[];
  missedKeywords: string[];
  structureTip: string;
  sayItBetter: string;
  drills: string[];
}

export interface AnswerRecord {
  id: ID;
  sessionId: ID;
  question: Question;
  transcript: string;
  audioMs: number;
  score: ScoreBreakdown;
  coaching: Coaching;
  followupOf?: ID;
  createdAt: number;
}

export type InterviewMode = 'technical' | 'hr' | 'resume' | 'coding' | 'mixed' | 'rapid';
export type InterviewStyle = 'friendly' | 'standard' | 'strict' | 'rapid';

export interface SessionConfig {
  mode: InterviewMode;
  style: InterviewStyle;
  topics: string[];
  questionCount: 5 | 10 | 15;
  voice: boolean;
  noteSetId?: ID;
  resumeId?: ID;
  jdText?: string;
}

export interface SessionSummary {
  id: ID;
  startedAt: number;
  endedAt?: number;
  mode: InterviewMode;
  totalScore: number;
  contentAvg: number;
  deliveryAvg: number;
  questionCount: number;
  status: 'in_progress' | 'completed' | 'abandoned';
}

export interface AuthApi {
  register(
    u: string,
    p: string,
    displayName?: string,
  ): Promise<{ profile: UserProfile; recoveryKey: string }>;
  login(u: string, p: string): Promise<UserProfile>;
  loginWithRecoveryKey(u: string, key: string, newPassword: string): Promise<UserProfile>;
  guest(): Promise<UserProfile>;
  lock(): void;
  isUnlocked(): boolean;
  current(): UserProfile | null;
  listProfiles(): Promise<Pick<UserProfile, 'id' | 'username' | 'displayName'>[]>;
  lockoutRemainingMs(username: string): number;
  onLockChange(fn: (locked: boolean) => void): Unsub;
}

export interface VoiceApi {
  deviceCheck(): Promise<{
    micOk: boolean;
    noiseDb: number;
    localVoices: string[];
    webgpu: boolean;
    ramGb: number;
    tier: 'base' | 'base-plus' | 'full';
  }>;
  startListening(): Promise<void>;
  stopListening(): void;
  setSilenceMs(ms: number): void;
  speak(text: string, options?: { speed?: number }): Promise<void>;
  stopSpeaking(): void;
  setSpeedMultiplier(m: number): void;
  micLevel(fn: (rms: number) => void): Unsub;
}

export interface NotesApi {
  importFile(file: File): Promise<{
    noteSetId: ID;
    topics: number;
    chunks: number;
    possibleQuestions: number;
  }>;
  listNoteSets(): Promise<{ id: ID; title: string; source: string; topics: string[] }[]>;
  deleteNoteSet(id: ID): Promise<void>;
}

export interface ChatApi {
  newThread(): Promise<ID>;
  send(threadId: ID, text: string): Promise<{ messageId: ID }>;
  history(
    threadId: ID,
  ): Promise<
    {
      id: ID;
      role: 'user' | 'assistant';
      content: string;
      sources?: string[];
      createdAt: number;
    }[]
  >;
  engine(): 'rules' | 'llm';
}

export interface InterviewApi {
  plan(
    cfg: SessionConfig,
  ): Promise<{ sessionId: ID; questions: Question[] }>;
  start(sessionId: ID): Promise<void>;
  submitText(sessionId: ID, text: string): Promise<void>;
  command(
    sessionId: ID,
    c: 'repeat' | 'hint' | 'skip' | 'pause' | 'resume' | 'stop',
  ): void;
  retry(answerId: ID): Promise<AnswerRecord>;
  resumeUnfinished(): Promise<SessionSummary | null>;
  finish(sessionId: ID): Promise<SessionSummary>;
}

export interface ResumeApi {
  analyze(file: File, roleTarget?: string, jdText?: string): Promise<ResumeAnalysis>;
  list(): Promise<{ id: ID; fileName: string; atsScore: number; createdAt: number }[]>;
  get(id: ID): Promise<ResumeAnalysis>;
  remove(id: ID): Promise<void>;
}

export interface ResumeAnalysis {
  id: ID;
  atsScore: number;
  parts: {
    structure: number;
    skillsMatch: number;
    bulletQuality: number;
    impact: number;
    hygiene: number;
  };
  sections: Record<string, string>;
  skills: { name: string; category: string }[];
  issues: {
    severity: 'high' | 'medium' | 'low';
    rule: string;
    message: string;
    fix: string;
  }[];
  missingKeywords: string[];
  contact: { email?: string; phone?: string; links: string[] };
}

export interface CodeApi {
  languages(): Promise<{ id: string; label: string; mode: 'offline' | 'remote' | 'unavailable' }[]>;
  problems(filter?: { difficulty?: number; topic?: string }): Promise<ProblemMeta[]>;
  getProblem(id: string): Promise<Problem>;
  run(req: {
    language: string;
    code: string;
    stdin?: string;
    timeoutMs?: number;
  }): Promise<RunResult>;
  submit(req: {
    problemId: string;
    language: string;
    code: string;
    sessionId?: ID;
  }): Promise<CodeResult>;
  killAll(): void;
}

export interface RunResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  timeMs: number;
  timedOut: boolean;
}

export interface ProblemMeta {
  id: string;
  title: string;
  difficulty: 1 | 2 | 3;
  topics: string[];
}

export interface Problem extends ProblemMeta {
  statement: string;
  starter: Record<string, string>;
  visibleTests: { input: string; expected: string }[];
  timeLimitMs: number;
  hints: string[];
}

export interface CodeResult {
  passed: number;
  total: number;
  score: number;
  perTest: {
    index: number;
    hidden: boolean;
    ok: boolean;
    actual?: string;
    timeMs: number;
  }[];
  timedOut: boolean;
}

export interface HistoryApi {
  list(
    f?: {
      from?: number;
      to?: number;
      mode?: InterviewMode;
      topic?: string;
      minScore?: number;
      maxScore?: number;
      q?: string;
    },
    page?: { offset: number; limit: number },
  ): Promise<SessionSummary[]>;
  detail(sessionId: ID): Promise<{ summary: SessionSummary; answers: AnswerRecord[] }>;
  compare(
    a: ID,
    b: ID,
  ): Promise<{
    deltaTotal: number;
    byTopic: Record<string, number>;
    bySignal: Record<string, number>;
  }>;
  exportCsv(sessionId?: ID): Promise<Blob>;
  remove(sessionId: ID): Promise<void>;
}

export interface ProgressApi {
  dashboard(): Promise<{
    trend: { t: number; score: number }[];
    topicMastery: Record<string, number>;
    radar: Record<'knowledge' | 'clarity' | 'pace' | 'fillers' | 'structure', number>;
    streakDays: number;
    weakest: string[];
    todaysPlan: { dueCards: number; suggestion: string };
  }>;
  dueCards(limit?: number): Promise<{ id: ID; question: Question }[]>;
  reviewCard(cardId: ID, score: number): Promise<void>;
  badges(): Promise<{ key: string; label: string; awardedAt: number }[]>;
}

export interface ReportApi {
  buildSessionPdf(sessionId: ID): Promise<Blob>;
  buildProgressPdf(): Promise<Blob>;
  save(blob: Blob, filename: string): Promise<void>;
}

export interface PackApi {
  list(): Promise<{ id: string; kind: string; version: string; size: number; installedAt: number }[]>;
  importFile(file: File): Promise<void>;
  remove(id: string): Promise<void>;
  readiness(): Promise<{ offlineReady: boolean; missing: string[] }>;
  storage(): Promise<{ usage: number; quota: number; persisted: boolean }>;
  requestPersistence(): Promise<boolean>;
}

export interface SettingsApi {
  get(): Promise<Settings>;
  update(p: Partial<Settings>): Promise<Settings>;
  exportData(passphrase: string): Promise<Blob>;
  importData(file: File, passphrase: string): Promise<void>;
  eraseAll(): Promise<void>;
}

export interface Settings {
  silenceMs: number;
  ttsSpeed: number;
  fontScale: number;
  highContrast: boolean;
  recordAudio: boolean;
  runnerUrl?: string;
  language: 'en' | 'hi' | 'te';
  autoLockMin: number;
}

import type { EventBus } from './events';

export interface BackendApi {
  auth: AuthApi;
  voice: VoiceApi;
  notes: NotesApi;
  chat: ChatApi;
  interview: InterviewApi;
  resume: ResumeApi;
  code: CodeApi;
  history: HistoryApi;
  progress: ProgressApi;
  report: ReportApi;
  packs: PackApi;
  settings: SettingsApi;
  events: EventBus;
}
