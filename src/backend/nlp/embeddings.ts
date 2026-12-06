import type { EventBus } from '../../contracts/events';
import { hashEmbedding } from './retrieval';
import type { EmbedRequest, EmbedResponse } from './embed.worker';

interface WorkerLike {
  onmessage: ((event: MessageEvent<EmbedResponse>) => void) | null;
  onerror: (() => void) | null;
  postMessage(message: EmbedRequest): void;
  terminate(): void;
}

function createWorker(): WorkerLike {
  return new Worker(new URL('./embed.worker.ts', import.meta.url), {
    type: 'module',
  }) as WorkerLike;
}

export async function embedTexts(
  texts: readonly string[],
  events: EventBus,
  workerFactory: () => WorkerLike = createWorker,
): Promise<Float32Array[]> {
  if (!texts.length) return [];
  let worker: WorkerLike;
  try {
    worker = workerFactory();
  } catch {
    events.emit('MODEL_STATUS', { model: 'minilm-embeddings', status: 'missing' });
    return texts.map((text) => hashEmbedding(text));
  }

  return new Promise((resolve) => {
    let completed = false;
    const timer = setTimeout(() => {
      finish(texts.map((text) => hashEmbedding(text)), 'error');
    }, 120_000);
    const finish = (vectors: Float32Array[], status?: 'ready' | 'missing' | 'error'): void => {
      if (completed) return;
      completed = true;
      clearTimeout(timer);
      worker.terminate();
      if (status) events.emit('MODEL_STATUS', { model: 'minilm-embeddings', status });
      resolve(vectors);
    };

    worker.onmessage = (event) => {
      const response = event.data;
      if (response.type === 'status') {
        events.emit('MODEL_STATUS', {
          model: 'minilm-embeddings',
          status: response.status,
          pct: response.pct,
        });
        return;
      }
      if (response.type === 'error') {
        finish(texts.map((text) => hashEmbedding(text)), 'error');
        return;
      }
      if (
        response.vectors.length !== texts.length
        || response.vectors.some((vector) => !(vector instanceof Float32Array))
      ) {
        finish(texts.map((text) => hashEmbedding(text)), 'error');
        return;
      }
      finish(response.vectors, response.engine === 'minilm' ? 'ready' : 'missing');
    };
    worker.onerror = () => finish(texts.map((text) => hashEmbedding(text)), 'error');
    worker.postMessage({ type: 'embed', texts: [...texts] });
  });
}
