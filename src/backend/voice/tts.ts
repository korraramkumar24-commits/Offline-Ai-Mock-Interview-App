import { AppError } from '../../contracts';
import type { EventBus } from '../../contracts/events';
import type {
  TtsWorkerRequest,
  TtsWorkerResponse,
} from './ttsProtocol';

export interface TtsWorkerLike {
  onmessage: ((event: MessageEvent<TtsWorkerResponse>) => void) | null;
  onerror: (() => void) | null;
  postMessage(message: TtsWorkerRequest, transfer?: Transferable[]): void;
  terminate(): void;
}

interface TtsServiceOptions {
  speechSynthesis?: SpeechSynthesis;
  initialSpeed?: number;
  setMuted(muted: boolean): void;
  createWorker?: () => TtsWorkerLike;
  createAudioContext?: () => AudioContext;
}

interface PendingSynthesis {
  resolve(audio: { samples: ArrayBuffer; sampleRate: number } | null): void;
  reject(error: AppError): void;
}

const wait = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

function splitSentences(text: string): string[] {
  return (text.match(/[^.!?]+[.!?]+|[^.!?]+$/g) ?? [])
    .map((sentence) => sentence.trim())
    .filter(Boolean);
}

function pauseFor(sentence: string, index: number): number {
  let hash = index;
  for (let position = 0; position < sentence.length; position += 1) {
    hash = (hash * 31 + sentence.charCodeAt(position)) >>> 0;
  }
  return 120 + (hash % 181);
}

function createTtsWorker(): TtsWorkerLike {
  return new Worker(new URL('./tts.worker.ts', import.meta.url), {
    type: 'module',
  }) as TtsWorkerLike;
}

export class TtsService {
  private readonly events: EventBus;
  private readonly options: TtsServiceOptions;
  private speedMultiplier: number;
  private speechGeneration = 0;
  private speechActive = false;
  private speechResolver: (() => void) | null = null;
  private currentUtterance: SpeechSynthesisUtterance | null = null;
  private currentSource: AudioBufferSourceNode | null = null;
  private audioContext: AudioContext | null = null;
  private piperCheck: Promise<TtsWorkerLike | null> | null = null;
  private piperWorker: TtsWorkerLike | null = null;
  private piperInitResolve: ((worker: TtsWorkerLike | null) => void) | null = null;
  private readonly pendingSynthesis = new Map<number, PendingSynthesis>();
  private readonly audioCache = new Map<string, { samples: ArrayBuffer; sampleRate: number }>();
  private nextRequestId = 1;

  constructor(events: EventBus, options: TtsServiceOptions) {
    this.events = events;
    this.options = options;
    this.speedMultiplier = options.initialSpeed ?? 1;
  }

  async speak(text: string, options?: { speed?: number }): Promise<void> {
    if (options?.speed !== undefined && (!Number.isFinite(options.speed) || options.speed <= 0)) {
      throw new AppError('VALIDATION', 'Speech speed must be greater than zero');
    }
    const sentences = splitSentences(text);
    if (sentences.length === 0) return;
    this.stopSpeaking();
    const generation = ++this.speechGeneration;
    this.speechActive = true;
    this.options.setMuted(true);
    this.events.emit('TTS_START', undefined);

    try {
      const piper = await this.getPiperWorker();
      if (generation !== this.speechGeneration) return;

      const synthesis = this.options.speechSynthesis
        ?? (typeof speechSynthesis === 'undefined' ? undefined : speechSynthesis);
      const voice = synthesis?.getVoices().find((candidate) => candidate.localService);
      const canSpeak = Boolean(
        !piper && synthesis && voice && typeof SpeechSynthesisUtterance !== 'undefined',
      );
      let playedAudio = false;

      for (let index = 0; index < sentences.length; index += 1) {
        if (generation !== this.speechGeneration) return;
        const sentence = sentences[index];
        this.events.emit('TTS_CAPTION', { sentence });
        const variation = [0.95, 1.05, 1][(generation + index) % 3];
        const rate = Math.max(
          0.5,
          Math.min(2, (options?.speed ?? 1) * this.speedMultiplier * variation),
        );
        if (piper) {
          await this.playPiperSentence(piper, sentence, rate, generation);
          playedAudio = true;
        } else if (canSpeak && synthesis && voice) {
          await this.playSentence(synthesis, voice, sentence, rate, generation);
          playedAudio = true;
        }
        if (index < sentences.length - 1 && playedAudio) {
          await wait(pauseFor(sentence, index));
        }
      }
      if (playedAudio) await wait(250);
    } catch (error) {
      const failure = error instanceof AppError
        ? error
        : new AppError('INTERNAL', 'Local speech output failed');
      if (generation === this.speechGeneration) {
        this.events.emit('ERROR', { code: failure.code, message: failure.message });
      }
      throw failure;
    } finally {
      if (generation === this.speechGeneration && this.speechActive) {
        this.speechActive = false;
        this.options.setMuted(false);
        this.events.emit('TTS_END', undefined);
      }
    }
  }

  stopSpeaking(): void {
    if (!this.speechActive) return;
    this.speechGeneration += 1;
    this.speechActive = false;
    this.speechResolver?.();
    this.speechResolver = null;
    this.currentUtterance = null;
    this.currentSource?.stop();
    this.currentSource = null;
    if (this.audioContext && this.audioContext.state !== 'closed') {
      void this.audioContext.close().catch(() => undefined);
    }
    this.audioContext = null;
    const synthesis = this.options.speechSynthesis
      ?? (typeof speechSynthesis === 'undefined' ? undefined : speechSynthesis);
    synthesis?.cancel();
    this.disposePiperWorker();
    this.options.setMuted(false);
    this.events.emit('TTS_END', undefined);
  }

  setSpeedMultiplier(multiplier: number): void {
    if (!Number.isFinite(multiplier) || multiplier <= 0) {
      throw new AppError('VALIDATION', 'Speech speed multiplier must be greater than zero');
    }
    this.speedMultiplier = multiplier;
  }

  private getPiperWorker(): Promise<TtsWorkerLike | null> {
    if (this.piperCheck) return this.piperCheck;
    this.piperCheck = new Promise((resolve) => {
      let worker: TtsWorkerLike;
      try {
        worker = (this.options.createWorker ?? createTtsWorker)();
      } catch {
        this.events.emit('MODEL_STATUS', { model: 'piper-tts', status: 'missing' });
        resolve(null);
        return;
      }

      this.piperWorker = worker;
      let initialized = false;
      const finish = (readyWorker: TtsWorkerLike | null): void => {
        if (initialized) return;
        initialized = true;
        this.piperInitResolve = null;
        if (!readyWorker) {
          worker.terminate();
          if (this.piperWorker === worker) this.piperWorker = null;
        }
        resolve(readyWorker);
      };
      this.piperInitResolve = finish;
      worker.onmessage = (event) => {
        if (this.piperWorker !== worker) return;
        if (event.data.type === 'status') {
          this.events.emit('MODEL_STATUS', {
            model: 'piper-tts',
            status: event.data.status,
          });
          if (event.data.status === 'ready') finish(worker);
          if (event.data.status === 'missing') finish(null);
          return;
        }
        if (event.data.type === 'audio') {
          this.pendingSynthesis.get(event.data.requestId)?.resolve({
            samples: event.data.samples,
            sampleRate: event.data.sampleRate,
          });
          this.pendingSynthesis.delete(event.data.requestId);
          return;
        }
        this.events.emit('ERROR', {
          code: event.data.code,
          message: event.data.message,
        });
        if (event.data.requestId !== undefined) {
          this.pendingSynthesis.get(event.data.requestId)?.reject(
            new AppError(event.data.code, event.data.message),
          );
          this.pendingSynthesis.delete(event.data.requestId);
        } else {
          this.events.emit('MODEL_STATUS', { model: 'piper-tts', status: 'error' });
          finish(null);
        }
      };
      worker.onerror = () => {
        if (this.piperWorker !== worker) return;
        this.events.emit('ERROR', {
          code: 'INTERNAL',
          message: 'Local Piper voice worker failed',
        });
        this.events.emit('MODEL_STATUS', { model: 'piper-tts', status: 'error' });
        finish(null);
      };
      try {
        worker.postMessage({ type: 'init' });
      } catch {
        finish(null);
      }
    });
    return this.piperCheck;
  }

  private async playPiperSentence(
    worker: TtsWorkerLike,
    text: string,
    speed: number,
    generation: number,
  ): Promise<void> {
    const cacheKey = `${text}\u0000${speed}`;
    let audio = this.audioCache.get(cacheKey);
    if (!audio) {
      audio = await new Promise<{ samples: ArrayBuffer; sampleRate: number }>((resolve, reject) => {
        const requestId = this.nextRequestId++;
        this.pendingSynthesis.set(requestId, {
          resolve: (value) => {
            if (value) resolve(value);
            else reject(new AppError('INTERNAL', 'Piper synthesis was cancelled'));
          },
          reject,
        });
        worker.postMessage({ type: 'synthesize', requestId, text, speed });
      });
      this.audioCache.set(cacheKey, audio);
      if (this.audioCache.size > 16) {
        const oldestKey = this.audioCache.keys().next().value;
        if (oldestKey !== undefined) this.audioCache.delete(oldestKey);
      }
    } else {
      this.audioCache.delete(cacheKey);
      this.audioCache.set(cacheKey, audio);
    }
    if (generation !== this.speechGeneration) return;
    const context = this.audioContext && this.audioContext.state !== 'closed'
      ? this.audioContext
      : (this.options.createAudioContext ?? (() => new AudioContext()))();
    this.audioContext = context;
    if (context.state === 'suspended') await context.resume();
    const samples = new Float32Array(audio.samples);
    const buffer = context.createBuffer(1, samples.length, audio.sampleRate);
    buffer.copyToChannel(samples, 0);
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(context.destination);
    this.currentSource = source;
    await new Promise<void>((resolve, reject) => {
      source.onended = () => {
        if (this.currentSource === source) this.currentSource = null;
        resolve();
      };
      try {
        source.start();
      } catch {
        reject(new AppError('INTERNAL', 'Piper audio playback failed'));
      }
    });
  }

  private disposePiperWorker(): void {
    this.piperInitResolve?.(null);
    this.piperInitResolve = null;
    for (const pending of this.pendingSynthesis.values()) {
      pending.resolve(null);
    }
    this.pendingSynthesis.clear();
    this.piperWorker?.postMessage({ type: 'stop' });
    this.piperWorker?.terminate();
    this.piperWorker = null;
    this.piperCheck = null;
  }

  private async playSentence(
    synthesis: SpeechSynthesis,
    voice: SpeechSynthesisVoice,
    text: string,
    rate: number,
    generation: number,
  ): Promise<void> {
    await new Promise<void>((resolve) => {
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.voice = voice;
      utterance.rate = rate;
      const finish = (): void => {
        if (this.speechResolver === finish) this.speechResolver = null;
        if (this.currentUtterance === utterance) this.currentUtterance = null;
        resolve();
      };
      this.speechResolver = finish;
      this.currentUtterance = utterance;
      utterance.onend = finish;
      utterance.onerror = () => {
        if (generation === this.speechGeneration) {
          this.events.emit('ERROR', {
            code: 'INTERNAL',
            message: 'Local speech output failed',
          });
        }
        finish();
      };
      if (generation === this.speechGeneration) synthesis.speak(utterance);
      else finish();
    });
  }
}
