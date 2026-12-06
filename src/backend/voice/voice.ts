import {
  AppError,
  type Settings,
  type VoiceApi,
  type WordTiming,
} from '../../contracts';
import type { EventBus } from '../../contracts/events';
import { requireActiveSession } from '../core/crypto';
import { db } from '../core/db';
import { correctTranscriptTerms } from '../nlp/corrector';
import { MicrophoneCapture, requestMicrophoneStream } from './mic';
import { TtsService, type TtsWorkerLike } from './tts';
import type { AsrRequest, AsrResponse } from './asrProtocol';

interface WorkerLike {
  onmessage: ((event: MessageEvent<AsrResponse>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  postMessage(message: AsrRequest, transfer?: Transferable[]): void;
  terminate(): void;
}

interface MicrophoneLike {
  start(): Promise<void>;
  setMuted(muted: boolean): void;
  stop(): void;
}

interface VoiceServiceOptions {
  createAsrWorker?: () => WorkerLike;
  createMicrophone?: (callbacks: {
    onFrame(frame: { samples: Float32Array; sampleRate: 16_000 }): void;
    onLevel(rms: number): void;
  }) => MicrophoneLike;
  loadKeywords?: () => Promise<string[]>;
  loadVoiceSettings?: () => Promise<Pick<Settings, 'language' | 'silenceMs'>>;
  onIdleNudge?: () => void;
  initialSpeed?: number;
  speechSynthesis?: SpeechSynthesis;
  createTtsWorker?: () => TtsWorkerLike;
  createAudioContext?: () => AudioContext;
  runBenchmark?: () => Promise<number>;
}

const wait = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

function defaultLoadKeywords(): Promise<string[]> {
  const { userId } = requireActiveSession();
  return db.noteSets.where('userId').equals(userId).toArray().then(async (noteSets) => {
    const chunks = await Promise.all(
      noteSets.map((noteSet) => db.chunks.where('noteSetId').equals(noteSet.id).toArray()),
    );
    const keywords = new Set<string>();
    for (const noteSetChunks of chunks) {
      for (const chunk of noteSetChunks) {
        if (typeof chunk.topic === 'string') keywords.add(chunk.topic);
        if (Array.isArray(chunk.keywords)) {
          for (const keyword of chunk.keywords) {
            if (typeof keyword === 'string') keywords.add(keyword);
          }
        }
      }
    }
    return [...keywords];
  });
}

function createAsrWorker(): WorkerLike {
  return new Worker(new URL('./asr.worker.ts', import.meta.url), {
    type: 'module',
  }) as WorkerLike;
}

function createMicrophone(callbacks: {
  onFrame(frame: { samples: Float32Array; sampleRate: 16_000 }): void;
  onLevel(rms: number): void;
}): MicrophoneLike {
  return new MicrophoneCapture(callbacks);
}

export class VoiceService implements VoiceApi {
  private readonly events: EventBus;
  private readonly options: VoiceServiceOptions;
  private worker: WorkerLike | null = null;
  private microphone: MicrophoneLike | null = null;
  private silenceMs = 1800;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly tts: TtsService;

  constructor(events: EventBus, options: VoiceServiceOptions = {}) {
    this.events = events;
    this.options = options;
    this.tts = new TtsService(events, {
      speechSynthesis: options.speechSynthesis,
      initialSpeed: options.initialSpeed,
      createWorker: options.createTtsWorker,
      createAudioContext: options.createAudioContext,
      setMuted: (muted) => this.microphone?.setMuted(muted),
    });
  }

  async deviceCheck(): ReturnType<VoiceApi['deviceCheck']> {
    let micOk = false;
    let noiseDb = -100;
    let stream: MediaStream | null = null;
    let context: AudioContext | null = null;
    try {
      stream = await requestMicrophoneStream();
      micOk = true;
      if (typeof AudioContext !== 'undefined') {
        context = new AudioContext();
        const source = context.createMediaStreamSource(stream);
        const analyser = context.createAnalyser();
        analyser.fftSize = 1024;
        source.connect(analyser);
        const values = new Float32Array(analyser.fftSize);
        let totalEnergy = 0;
        let samples = 0;
        const startedAt = performance.now();
        while (performance.now() - startedAt < 2000) {
          analyser.getFloatTimeDomainData(values);
          for (const value of values) {
            totalEnergy += value * value;
            samples += 1;
          }
          await wait(50);
        }
        const rms = Math.sqrt(totalEnergy / Math.max(samples, 1));
        noiseDb = 20 * Math.log10(Math.max(rms, 1e-5));
        source.disconnect();
      }
    } catch (error) {
      if (!(error instanceof AppError && error.code === 'MIC_DENIED')) {
        if (error instanceof AppError) throw error;
        throw new AppError('INTERNAL', 'Microphone device check failed');
      }
    } finally {
      stream?.getTracks().forEach((track) => track.stop());
      if (context && context.state !== 'closed') {
        await context.close().catch(() => undefined);
      }
    }

    const synthesis = this.options.speechSynthesis
      ?? (typeof speechSynthesis === 'undefined' ? undefined : speechSynthesis);
    const localVoices = synthesis?.getVoices()
      .filter((voice) => voice.localService)
      .map((voice) => voice.name) ?? [];
    const gpuNavigator = navigator as Navigator & {
      gpu?: { requestAdapter(): Promise<unknown> };
      deviceMemory?: number;
    };
    let adapter: unknown;
    try {
      adapter = await gpuNavigator.gpu?.requestAdapter();
    } catch {
      throw new AppError('INTERNAL', 'WebGPU device check failed');
    }
    const benchmark = await this.runBenchmark();
    const ramGb = gpuNavigator.deviceMemory ?? 4;
    const tier = ramGb >= 8 && benchmark >= 1_000_000
      ? 'full'
      : ramGb >= 4 && benchmark >= 250_000
        ? 'base-plus'
        : 'base';
    return {
      micOk,
      noiseDb,
      localVoices,
      webgpu: Boolean(adapter),
      ramGb,
      tier,
    };
  }

  async startListening(): Promise<void> {
    if (this.worker) return;
    let worker: WorkerLike;
    try {
      worker = (this.options.createAsrWorker ?? createAsrWorker)();
    } catch {
      throw new AppError('MODEL_MISSING', 'The local ASR worker is unavailable');
    }
    this.worker = worker;
    const ready = new Promise<void>((resolve, reject) => {
      worker.onmessage = (event) => {
        this.handleAsrResponse(event.data, resolve, reject);
      };
      worker.onerror = () => {
        reject(new AppError('MODEL_MISSING', 'The local ASR worker could not be loaded'));
      };
    });
    try {
      const settings = await this.options.loadVoiceSettings?.();
      const language = settings?.language ?? 'en';
      this.silenceMs = settings?.silenceMs ?? this.silenceMs;
      worker.postMessage({ type: 'init', silenceMs: this.silenceMs, language });
      await ready;
      const createCapture = this.options.createMicrophone ?? createMicrophone;
      const microphone = createCapture({
        onFrame: ({ samples }) => {
          if (!this.worker) return;
          const audioBuffer = new ArrayBuffer(samples.byteLength);
          new Float32Array(audioBuffer).set(samples);
          this.worker.postMessage(
            { type: 'audio', samples: audioBuffer },
            [audioBuffer],
          );
        },
        onLevel: (rms) => this.events.emit('MIC_LEVEL', { rms }),
      });
      await microphone.start();
      this.microphone = microphone;
      this.resetIdleTimer();
    } catch (error) {
      worker.terminate();
      if (this.worker === worker) this.worker = null;
      throw error instanceof AppError
        ? error
        : new AppError('INTERNAL', 'Voice recognition could not be started');
    }
  }

  stopListening(): void {
    this.clearIdleTimer();
    this.microphone?.stop();
    this.microphone = null;
    this.worker?.postMessage({ type: 'stop' });
    this.worker?.terminate();
    this.worker = null;
  }

  setSilenceMs(ms: number): void {
    if (!Number.isFinite(ms) || ms < 0) {
      throw new AppError('VALIDATION', 'Silence duration must be a non-negative number');
    }
    this.silenceMs = ms;
    this.worker?.postMessage({ type: 'silence', silenceMs: ms });
  }

  speak(text: string, options?: { speed?: number }): Promise<void> {
    return this.tts.speak(text, options);
  }

  stopSpeaking(): void {
    this.tts.stopSpeaking();
  }

  setSpeedMultiplier(multiplier: number): void {
    this.tts.setSpeedMultiplier(multiplier);
  }

  micLevel(fn: (rms: number) => void): () => void {
    return this.events.on('MIC_LEVEL', ({ rms }) => fn(rms));
  }

  private handleAsrResponse(
    response: AsrResponse,
    resolveReady: () => void,
    rejectReady: (error: Error) => void,
  ): void {
    switch (response.type) {
      case 'status':
        this.events.emit('MODEL_STATUS', {
          model: 'sherpa-onnx-asr',
          status: response.status,
          pct: response.pct,
        });
        if (response.status === 'ready') resolveReady();
        return;
      case 'error':
        if (response.code === 'MODEL_MISSING') {
          rejectReady(new AppError('MODEL_MISSING', response.message));
        } else {
          rejectReady(new AppError('INTERNAL', response.message));
        }
        return;
      case 'speech-start':
        this.events.emit('SPEECH_START', undefined);
        this.resetIdleTimer();
        return;
      case 'partial':
        this.events.emit('PARTIAL_TRANSCRIPT', { text: response.text });
        this.resetIdleTimer();
        return;
      case 'final':
        void this.emitFinal(response.transcript, response.words, response.audioMs).catch((error: unknown) => {
          const failure = error instanceof AppError
            ? error
            : new AppError('INTERNAL', 'Transcript post-processing failed');
          this.events.emit('ERROR', { code: failure.code, message: failure.message });
        });
        this.clearIdleTimer();
        return;
    }
  }

  private async emitFinal(
    transcript: string,
    words: WordTiming[],
    audioMs: number,
  ): Promise<void> {
    const keywords = await (this.options.loadKeywords ?? defaultLoadKeywords)();
    this.events.emit('ANSWER_END', {
      transcript: correctTranscriptTerms(transcript, keywords),
      words,
      audioMs,
    });
  }

  private resetIdleTimer(): void {
    this.clearIdleTimer();
    if (!this.options.onIdleNudge) return;
    this.idleTimer = setTimeout(() => this.options.onIdleNudge?.(), 6000);
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
  }

  private runBenchmark(): Promise<number> {
    if (this.options.runBenchmark) return this.options.runBenchmark();
    return new Promise((resolve, reject) => {
      let worker: Worker;
      try {
        worker = new Worker(new URL('./device.worker.ts', import.meta.url), {
          type: 'module',
        });
      } catch {
        reject(new AppError('INTERNAL', 'Device benchmark worker is unavailable'));
        return;
      }
      worker.onmessage = (event: MessageEvent<{ type: string; operationsPerSecond?: number }>) => {
        worker.terminate();
        if (
          event.data.type !== 'benchmark-result'
          || typeof event.data.operationsPerSecond !== 'number'
        ) {
          reject(new AppError('INTERNAL', 'Device benchmark returned an invalid result'));
          return;
        }
        resolve(event.data.operationsPerSecond);
      };
      worker.onerror = () => {
        worker.terminate();
        reject(new AppError('INTERNAL', 'Device benchmark failed'));
      };
      worker.postMessage({ type: 'benchmark' });
    });
  }
}
