import {
  env,
  pipeline,
  type FeatureExtractionPipeline,
} from '@huggingface/transformers';
import { hashEmbedding } from './retrieval';

export type EmbedRequest = { type: 'embed'; texts: string[] };
export type EmbedResponse =
  | { type: 'status'; status: 'loading' | 'ready' | 'missing'; pct?: number }
  | { type: 'result'; vectors: Float32Array[]; engine: 'minilm' | 'hash' }
  | { type: 'error'; message: string };

const MODEL_NAME = 'all-MiniLM-L6-v2';
let extractorPromise: Promise<FeatureExtractionPipeline> | null = null;

function post(message: EmbedResponse): void {
  self.postMessage(message);
}

function loadExtractor(): Promise<FeatureExtractionPipeline> {
  if (extractorPromise) return extractorPromise;
  env.allowRemoteModels = false;
  env.allowLocalModels = true;
  env.localModelPath = '/models/embeddings/';
  extractorPromise = pipeline('feature-extraction', MODEL_NAME, {
    local_files_only: true,
    device: 'wasm',
  });
  return extractorPromise;
}

async function embed(request: EmbedRequest): Promise<void> {
  post({ type: 'status', status: 'loading', pct: 0 });
  let extractor: FeatureExtractionPipeline;
  try {
    extractor = await loadExtractor();
  } catch {
    post({ type: 'status', status: 'missing' });
    post({
      type: 'result',
      vectors: request.texts.map((text) => hashEmbedding(text)),
      engine: 'hash',
    });
    return;
  }

  const vectors: Float32Array[] = [];
  for (let index = 0; index < request.texts.length; index += 1) {
    const result = await extractor(request.texts[index], {
      pooling: 'mean',
      normalize: true,
    });
    vectors.push(Float32Array.from(result.data));
    post({
      type: 'status',
      status: 'loading',
      pct: Math.round(((index + 1) / request.texts.length) * 100),
    });
  }
  post({ type: 'status', status: 'ready', pct: 100 });
  post({ type: 'result', vectors, engine: 'minilm' });
}

self.onmessage = (event: MessageEvent<EmbedRequest>) => {
  void embed(event.data).catch(() => {
    post({ type: 'error', message: 'Local note embeddings could not be generated' });
  });
};
