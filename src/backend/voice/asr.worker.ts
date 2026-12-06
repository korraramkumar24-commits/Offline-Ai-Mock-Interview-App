import type { WordTiming } from '../../contracts';
import type { AsrRequest, AsrResponse } from './asrProtocol';

const SHERPA_ONNX_VERSION = '2.0.3';
const SHERPA_ONNX_REVISION = '38016c6e0622e90bf417c35e8b47e0eb805af417';
const RUNTIME_ROOT = '/wasm/sherpa-onnx/vad-asr/';
const MODEL_DIRECTORY = ['talkready', 'models', 'asr'] as const;
const MODEL_FILES = [
  ['whisper-encoder.onnx', '/models/whisper-encoder.onnx'],
  ['whisper-decoder.onnx', '/models/whisper-decoder.onnx'],
  ['whisper-tokens.txt', '/models/tokens.txt'],
  ['silero_vad.onnx', '/models/silero_vad.onnx'],
] as const;
const VAD_WINDOW_SIZE = 512;
const PARTIAL_INTERVAL = 16_000;
const MAX_PRE_ROLL = 4_800;

interface SherpaFileSystem {
  mkdir(path: string): void;
  writeFile(path: string, data: Uint8Array): void;
}

interface SherpaModule {
  FS?: SherpaFileSystem;
  preRun?: Array<() => void>;
  locateFile?: (path: string) => string;
  onRuntimeInitialized?: () => void;
  onAbort?: () => void;
  noInitialRun?: boolean;
  setStatus?: (status: string) => void;
  [key: string]: unknown;
}

interface SherpaResult {
  text: string;
  tokens?: string[];
  timestamps?: unknown;
  words?: unknown;
}

interface OfflineStream {
  acceptWaveform(sampleRate: number, samples: Float32Array): void;
  free(): void;
}

interface OfflineRecognizer {
  createStream(): OfflineStream;
  decode(stream: OfflineStream): void;
  getResult(stream: OfflineStream): SherpaResult;
  free(): void;
}

interface SileroVad {
  config: { sileroVad: { windowSize: number } };
  acceptWaveform(samples: Float32Array): void;
  isDetected(): boolean;
  reset(): void;
  free(): void;
}

interface SherpaWorkerGlobal {
  importScripts(...urls: string[]): void;
  Module?: SherpaModule;
  OfflineRecognizer?: new (
    config: Record<string, unknown>,
    module: SherpaModule,
  ) => OfflineRecognizer;
  createVad?: (
    module: SherpaModule,
    config: Record<string, unknown>,
  ) => SileroVad;
}

const workerGlobal = self as typeof self & SherpaWorkerGlobal;
let runtimeModule: SherpaModule | null = null;
let recognizer: OfflineRecognizer | null = null;
let vad: SileroVad | null = null;
let speechActive = false;
let silenceMs = 1800;
let language: 'en' | 'hi' | 'te' = 'en';
let pendingSamples: Float32Array<ArrayBufferLike> = new Float32Array(0);
let preRoll: Float32Array<ArrayBufferLike> = new Float32Array(0);
let speechSamples: Float32Array<ArrayBufferLike> = new Float32Array(0);
let nextPartialAt = PARTIAL_INTERVAL;
let lastPartial = '';

function post(message: AsrResponse): void {
  self.postMessage(message);
}

function appError(
  code: 'MODEL_MISSING' | 'INTERNAL',
  message: string,
): void {
  post({ type: 'status', status: code === 'MODEL_MISSING' ? 'missing' : 'error' });
  post({ type: 'error', code, message });
}

function isNotFound(error: unknown): boolean {
  return typeof error === 'object'
    && error !== null
    && 'name' in error
    && error.name === 'NotFoundError';
}

async function loadModelFiles(): Promise<Map<string, Uint8Array> | null> {
  if (!navigator.storage?.getDirectory) return null;
  try {
    let directory = await navigator.storage.getDirectory();
    for (const name of MODEL_DIRECTORY) {
      directory = await directory.getDirectoryHandle(name);
    }
    const files = new Map<string, Uint8Array>();
    for (const [name] of MODEL_FILES) {
      const handle = await directory.getFileHandle(name);
      files.set(name, new Uint8Array(await (await handle.getFile()).arrayBuffer()));
    }
    return files;
  } catch (error) {
    if (isNotFound(error)) return null;
    throw new Error('OPFS ASR model files could not be read', { cause: error });
  }
}

function createVadConfig(durationMs: number): Record<string, unknown> {
  return {
    sileroVad: {
      model: '/models/silero_vad.onnx',
      threshold: 0.5,
      minSilenceDuration: durationMs / 1000,
      minSpeechDuration: 0.25,
      maxSpeechDuration: 20,
      windowSize: VAD_WINDOW_SIZE,
    },
    tenVad: {
      model: '',
      threshold: 0.5,
      minSilenceDuration: durationMs / 1000,
      minSpeechDuration: 0.25,
      maxSpeechDuration: 20,
      windowSize: 256,
    },
    sampleRate: 16_000,
    numThreads: 1,
    provider: 'cpu',
    debug: 0,
    bufferSizeInSeconds: 30,
  };
}

function whisperConfig(): Record<string, unknown> {
  return {
    featConfig: { sampleRate: 16_000, featureDim: 80 },
    modelConfig: {
      whisper: {
        encoder: '/models/whisper-encoder.onnx',
        decoder: '/models/whisper-decoder.onnx',
        language,
        task: 'transcribe',
        tailPaddings: 2000,
        enableTokenTimestamps: 1,
      },
      tokens: '/models/tokens.txt',
      numThreads: self.crossOriginIsolated
        ? Math.max(1, Math.min(4, navigator.hardwareConcurrency ?? 1))
        : 1,
      provider: 'cpu',
      debug: false,
    },
    decodingMethod: 'greedy_search',
    maxActivePaths: 4,
  };
}

function createRecognizerModule(files: Map<string, Uint8Array>): SherpaModule {
  const module: SherpaModule = {
    noInitialRun: true,
    locateFile: (path) => `${RUNTIME_ROOT}${path}`,
    preRun: [
      () => {
        if (!module.FS) throw new Error('Sherpa WASM filesystem is unavailable');
        module.FS.mkdir('/models');
        for (const [name, destination] of MODEL_FILES) {
          const contents = files.get(name);
          if (!contents) throw new Error('An ASR model file is missing');
          module.FS.writeFile(destination, contents);
        }
      },
    ],
    setStatus: () => post({ type: 'status', status: 'loading' }),
    onRuntimeInitialized: () => initializeRecognizer(module),
    onAbort: () => appError('INTERNAL', 'Sherpa-onnx WASM initialization failed'),
  };
  return module;
}

function initializeRecognizer(module: SherpaModule): void {
  try {
    const Recognizer = workerGlobal.OfflineRecognizer;
    const createVad = workerGlobal.createVad;
    if (!Recognizer || !createVad) {
      appError('MODEL_MISSING', 'The pinned sherpa-onnx WASM adapters are missing');
      return;
    }
    runtimeModule = module;
    recognizer = new Recognizer(whisperConfig(), module);
    vad = createVad(module, createVadConfig(silenceMs));
    post({ type: 'status', status: 'ready' });
  } catch {
    appError('MODEL_MISSING', 'The local Whisper or Silero VAD pack could not be initialized');
  }
}

function parseNumberArray(value: unknown): number[] {
  let candidate = value;
  if (typeof candidate === 'string') {
    try {
      candidate = JSON.parse(candidate) as unknown;
    } catch {
      return [];
    }
  }
  if (!Array.isArray(candidate)) return [];
  return candidate.filter((item): item is number => typeof item === 'number' && Number.isFinite(item));
}

function getWordTimings(result: SherpaResult, durationSeconds: number): WordTiming[] {
  if (Array.isArray(result.words)) {
    const words = result.words.filter((word): word is Record<string, unknown> => (
      typeof word === 'object'
      && word !== null
      && 'text' in word
      && typeof word.text === 'string'
      && 'start' in word
      && typeof word.start === 'number'
      && 'end' in word
      && typeof word.end === 'number'
    ));
    if (words.length > 0) {
      return words.map((word) => ({
        text: String(word.text),
        start: Number(word.start),
        end: Number(word.end),
        ...(typeof word.conf === 'number' ? { conf: word.conf } : {}),
      }));
    }
  }

  const timestamps = parseNumberArray(result.timestamps);
  if (!result.tokens || timestamps.length !== result.tokens.length) return [];
  return result.tokens.map((text, index) => ({
    text,
    start: timestamps[index],
    end: timestamps[index + 1] ?? durationSeconds,
  }));
}

function appendSamples(left: Float32Array, right: Float32Array): Float32Array {
  const combined = new Float32Array(left.length + right.length);
  combined.set(left);
  combined.set(right, left.length);
  return combined;
}

function rememberPreRoll(samples: Float32Array): void {
  const combined = appendSamples(preRoll, samples);
  preRoll = combined.length > MAX_PRE_ROLL
    ? combined.slice(combined.length - MAX_PRE_ROLL)
    : combined;
}

function decode(samples: Float32Array): SherpaResult {
  if (!recognizer) throw new Error('Offline recognizer is not initialized');
  const stream = recognizer.createStream();
  try {
    stream.acceptWaveform(16_000, samples);
    recognizer.decode(stream);
    return recognizer.getResult(stream);
  } finally {
    stream.free();
  }
}

function finalizeSpeech(): void {
  if (!speechActive || speechSamples.length === 0) return;
  const durationSeconds = speechSamples.length / 16_000;
  const result = decode(speechSamples);
  post({
    type: 'final',
    transcript: result.text,
    words: getWordTimings(result, durationSeconds),
    audioMs: Math.round(durationSeconds * 1000),
  });
  speechActive = false;
  speechSamples = new Float32Array(0);
  preRoll = new Float32Array(0);
  pendingSamples = new Float32Array(0);
  nextPartialAt = PARTIAL_INTERVAL;
  lastPartial = '';
  vad?.reset();
}

function processWindow(samples: Float32Array): void {
  if (!vad) throw new Error('Silero VAD is not initialized');
  vad.acceptWaveform(samples);
  if (vad.isDetected()) {
    if (!speechActive) {
      speechActive = true;
      speechSamples = preRoll;
      post({ type: 'speech-start' });
    }
    speechSamples = appendSamples(speechSamples, samples);
    if (speechSamples.length >= nextPartialAt) {
      const partial = decode(speechSamples).text;
      if (partial && partial !== lastPartial) {
        lastPartial = partial;
        post({ type: 'partial', text: partial });
      }
      nextPartialAt += PARTIAL_INTERVAL;
    }
  } else if (speechActive) {
    finalizeSpeech();
  } else {
    rememberPreRoll(samples);
  }
}

function processAudio(buffer: ArrayBuffer): void {
  const incoming = new Float32Array(buffer);
  pendingSamples = appendSamples(pendingSamples, incoming);
  while (pendingSamples.length >= VAD_WINDOW_SIZE) {
    const window = pendingSamples.slice(0, VAD_WINDOW_SIZE);
    pendingSamples = pendingSamples.slice(VAD_WINDOW_SIZE);
    processWindow(window);
  }
}

function setSilenceDuration(ms: number): void {
  if (!Number.isFinite(ms) || ms < 0) return;
  silenceMs = ms;
  if (!runtimeModule || !workerGlobal.createVad) return;
  vad?.free();
  vad = workerGlobal.createVad(runtimeModule, createVadConfig(silenceMs));
}

async function initialize(request: Extract<AsrRequest, { type: 'init' }>): Promise<void> {
  post({ type: 'status', status: 'loading', pct: 0 });
  silenceMs = request.silenceMs;
  language = request.language;
  let files: Map<string, Uint8Array> | null;
  try {
    files = await loadModelFiles();
  } catch {
    appError('INTERNAL', 'Local ASR model storage could not be read');
    return;
  }
  if (!files) {
    appError(
      'MODEL_MISSING',
      `Install the Whisper ${language} model and Silero VAD files to OPFS before using offline ASR.`,
    );
    return;
  }

  const module = createRecognizerModule(files);
  workerGlobal.Module = module;
  try {
    workerGlobal.importScripts(
      `${RUNTIME_ROOT}sherpa-onnx-asr.js`,
      `${RUNTIME_ROOT}sherpa-onnx-vad.js`,
      `${RUNTIME_ROOT}sherpa-onnx-wasm-main-vad-asr.js`,
    );
  } catch {
    appError(
      'MODEL_MISSING',
      `Pinned sherpa-onnx ${SHERPA_ONNX_VERSION} (${SHERPA_ONNX_REVISION.slice(0, 12)}) WASM runtime is not installed locally.`,
    );
  }
}

async function handleRequest(request: AsrRequest): Promise<void> {
  switch (request.type) {
    case 'init':
      await initialize(request);
      return;
    case 'audio':
      processAudio(request.samples);
      return;
    case 'silence':
      setSilenceDuration(request.silenceMs);
      return;
    case 'stop':
      finalizeSpeech();
      recognizer?.free();
      vad?.free();
      recognizer = null;
      vad = null;
      runtimeModule = null;
      return;
  }
}

self.onmessage = (event: MessageEvent<AsrRequest>) => {
  void handleRequest(event.data).catch(() => {
    appError('INTERNAL', 'Offline speech recognition failed');
  });
};
