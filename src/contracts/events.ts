import type {
  Coaching,
  Question,
  ScoreBreakdown,
  SessionSummary,
  WordTiming,
  AppError,
  ID,
} from './index';

export interface EventMap {
  SPEECH_START: undefined;
  PARTIAL_TRANSCRIPT: { text: string };
  ANSWER_END: { transcript: string; words: WordTiming[]; audioMs: number };
  MIC_LEVEL: { rms: number };
  TTS_START: undefined;
  TTS_END: undefined;
  TTS_CAPTION: { sentence: string };
  INTERVIEW_STATE: { sessionId: ID; state: 'idle' | 'speaking' | 'listening' | 'scoring' | 'done'; index: number; total: number };
  QUESTION_SHOWN: { question: Question; index: number };
  SCORED: { answerId: ID; score: ScoreBreakdown; coaching: Coaching };
  HINT_GIVEN: { level: number; text: string };
  SESSION_DONE: { summary: SessionSummary };
  CHAT_TOKEN: { threadId: ID; messageId: ID; token: string; done: boolean };
  CODE_OUTPUT: { runId: ID; stream: 'stdout' | 'stderr'; chunk: string };
  PACK_PROGRESS: { packId: string; file: string; pct: number; stage: string };
  MODEL_STATUS: { model: string; status: 'missing' | 'loading' | 'ready' | 'error'; pct?: number };
  LOCK_CHANGED: { locked: boolean };
  CONNECTIVITY: { online: boolean; runnerReachable: boolean };
  ERROR: { code: AppError['code']; message: string };
}

export type BackendEventName = keyof EventMap;

export interface EventBus {
  on<K extends BackendEventName>(
    type: K,
    handler: (payload: EventMap[K]) => void,
  ): () => void;
  emit<K extends BackendEventName>(type: K, payload: EventMap[K]): void;
  off<K extends BackendEventName>(
    type: K,
    handler: (payload: EventMap[K]) => void,
  ): void;
}
