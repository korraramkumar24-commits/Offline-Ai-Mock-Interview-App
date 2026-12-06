import type { WordTiming } from '../../contracts';

export type AsrRequest =
  | { type: 'init'; silenceMs: number; language: 'en' | 'hi' | 'te' }
  | { type: 'audio'; samples: ArrayBuffer }
  | { type: 'silence'; silenceMs: number }
  | { type: 'stop' };

export type AsrResponse =
  | { type: 'status'; status: 'loading' | 'ready' | 'missing' | 'error'; pct?: number }
  | { type: 'speech-start' }
  | { type: 'partial'; text: string }
  | { type: 'final'; transcript: string; words: WordTiming[]; audioMs: number }
  | { type: 'error'; code: 'MODEL_MISSING' | 'INTERNAL'; message: string };
