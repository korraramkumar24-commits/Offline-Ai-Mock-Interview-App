export type TtsWorkerRequest =
  | { type: 'init' }
  | { type: 'synthesize'; requestId: number; text: string; speed: number }
  | { type: 'stop' };
export type TtsWorkerResponse =
  | { type: 'status'; status: 'loading' | 'ready' | 'missing' }
  | { type: 'audio'; requestId: number; samples: ArrayBuffer; sampleRate: number }
  | { type: 'error'; code: 'MODEL_MISSING' | 'INTERNAL'; message: string; requestId?: number };
