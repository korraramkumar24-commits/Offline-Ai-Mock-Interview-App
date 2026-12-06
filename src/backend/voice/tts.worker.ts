import type { TtsWorkerRequest, TtsWorkerResponse } from './ttsProtocol';

const RUNTIME_ROOT = '/wasm/sherpa-onnx/tts/';
const MODEL_DIRECTORY = ['talkready', 'models', 'tts'] as const;
const MODEL_FILES = [
  ['piper-model.onnx', '/models/tts/model.onnx'],
  ['piper-tokens.txt', '/models/tts/tokens.txt'],
  ['piper-lexicon.txt', '/models/tts/lexicon.txt'],
] as const;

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
}

interface GeneratedAudio {
  samples: Float32Array;
  sampleRate: number;
}

interface OfflineTts {
  generate(options: { text: string; speed: number }): GeneratedAudio;
  free(): void;
}

interface SherpaWorkerGlobal {
  importScripts(...urls: string[]): void;
  Module?: SherpaModule;
  createOfflineTts?: (
    module: SherpaModule,
    config: Record<string, unknown>,
  ) => OfflineTts;
}

interface WorkerMessageTarget {
  postMessage(message: TtsWorkerResponse, transfer: Transferable[]): void;
}

const workerGlobal = self as typeof self & SherpaWorkerGlobal;
const workerScope = self as unknown as WorkerMessageTarget;
let tts: OfflineTts | null = null;

function post(message: TtsWorkerResponse, transfer?: Transferable[]): void {
  workerScope.postMessage(message, transfer ?? []);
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
    throw new Error('OPFS Piper model files could not be read', { cause: error });
  }
}

function initializeTts(module: SherpaModule): void {
  try {
    if (!workerGlobal.createOfflineTts) {
      post({
        type: 'error',
        code: 'MODEL_MISSING',
        message: 'The pinned sherpa-onnx TTS adapter is missing',
      });
      return;
    }
    tts = workerGlobal.createOfflineTts(module, {
      offlineTtsModelConfig: {
        offlineTtsVitsModelConfig: {
          model: '/models/tts/model.onnx',
          tokens: '/models/tts/tokens.txt',
          lexicon: '/models/tts/lexicon.txt',
          noiseScale: 0.667,
          noiseScaleW: 0.8,
          lengthScale: 1,
        },
        numThreads: 1,
        debug: 0,
        provider: 'cpu',
      },
      maxNumSentences: 1,
    });
    post({ type: 'status', status: 'ready' });
  } catch {
    post({
      type: 'error',
      code: 'MODEL_MISSING',
      message: 'The local Piper voice pack could not be initialized',
    });
  }
}

async function initialize(): Promise<void> {
  post({ type: 'status', status: 'loading' });
  let files: Map<string, Uint8Array> | null;
  try {
    files = await loadModelFiles();
  } catch {
    post({
      type: 'error',
      code: 'INTERNAL',
      message: 'Local Piper model storage could not be read',
    });
    return;
  }
  if (!files) {
    post({ type: 'status', status: 'missing' });
    return;
  }

  const module: SherpaModule = {
    noInitialRun: true,
    locateFile: (path) => `${RUNTIME_ROOT}${path}`,
    preRun: [
      () => {
        if (!module.FS) throw new Error('Sherpa WASM filesystem is unavailable');
        module.FS.mkdir('/models');
        module.FS.mkdir('/models/tts');
        for (const [name, destination] of MODEL_FILES) {
          const contents = files.get(name);
          if (!contents) throw new Error('A Piper model file is missing');
          module.FS.writeFile(destination, contents);
        }
      },
    ],
    onRuntimeInitialized: () => initializeTts(module),
    onAbort: () => post({
      type: 'error',
      code: 'INTERNAL',
      message: 'Sherpa-onnx TTS WASM initialization failed',
    }),
  };
  workerGlobal.Module = module;
  try {
    workerGlobal.importScripts(
      `${RUNTIME_ROOT}sherpa-onnx-tts.js`,
      `${RUNTIME_ROOT}sherpa-onnx-wasm-main-tts.js`,
    );
  } catch {
    post({
      type: 'error',
      code: 'MODEL_MISSING',
      message: 'The self-hosted sherpa-onnx TTS WASM runtime is not installed',
    });
  }
}

async function handleRequest(request: TtsWorkerRequest): Promise<void> {
  switch (request.type) {
    case 'init':
      await initialize();
      return;
    case 'synthesize': {
      if (!tts) {
        post({
          type: 'error',
          code: 'MODEL_MISSING',
          message: 'The local Piper voice is not ready',
          requestId: request.requestId,
        });
        return;
      }
      try {
        const audio = tts.generate({ text: request.text, speed: request.speed });
        const samples = new ArrayBuffer(audio.samples.length * Float32Array.BYTES_PER_ELEMENT);
        new Float32Array(samples).set(audio.samples);
        post(
          {
            type: 'audio',
            requestId: request.requestId,
            samples,
            sampleRate: audio.sampleRate,
          },
          [samples],
        );
      } catch {
        post({
          type: 'error',
          code: 'INTERNAL',
          message: 'Piper could not synthesize the sentence',
          requestId: request.requestId,
        });
      }
      return;
    }
    case 'stop':
      tts?.free();
      tts = null;
      return;
  }
}

self.onmessage = (event: MessageEvent<TtsWorkerRequest>) => {
  void handleRequest(event.data).catch(() => {
    post({ type: 'error', code: 'INTERNAL', message: 'Piper worker failed' });
  });
};
