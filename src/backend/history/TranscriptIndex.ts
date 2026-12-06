import { AppError } from '../../contracts';

interface SearchDocument {
  sessionId: string;
  text: string;
}

type SearchWorkerResponse =
  | { id: number; type: 'ready' }
  | { id: number; type: 'results'; ids: string[] };

interface PendingSearch {
  resolve(value: string[]): void;
  reject(error: Error): void;
}

export class TranscriptIndex {
  private worker: Worker | undefined;
  private requestId = 0;
  private pending = new Map<number, PendingSearch>();
  private documents: SearchDocument[] = [];
  private ready: Promise<void> = Promise.resolve();

  async build(documents: SearchDocument[]): Promise<void> {
    this.documents = documents.map(({ sessionId, text }) => ({ sessionId, text: text.toLocaleLowerCase() }));
    const worker = this.getWorker();
    if (!worker) return;
    this.ready = this.send({ type: 'index', documents }).then(() => undefined);
  }

  async search(query: string): Promise<Set<string>> {
    await this.ready;
    const normalized = query.trim().toLocaleLowerCase();
    if (!normalized) return new Set();
    const worker = this.getWorker();
    if (!worker) {
      return new Set(this.documents
        .filter((document) => document.text.includes(normalized))
        .map((document) => document.sessionId));
    }
    const response = await this.send({ type: 'search', query: normalized });
    return new Set(response);
  }

  clear(): void {
    this.worker?.terminate();
    this.worker = undefined;
    this.documents = [];
    this.ready = Promise.resolve();
    for (const [id, pending] of this.pending) {
      pending.reject(new AppError('NOT_UNLOCKED', 'Transcript search index is unavailable while locked'));
      this.pending.delete(id);
    }
  }

  private getWorker(): Worker | undefined {
    if (this.worker) return this.worker;
    if (typeof Worker === 'undefined') return undefined;
    try {
      const worker = new Worker(new URL('./search.worker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = (event: MessageEvent<SearchWorkerResponse>) => {
        const pending = this.pending.get(event.data.id);
        if (!pending) return;
        this.pending.delete(event.data.id);
        if (event.data.type === 'ready') pending.resolve([]);
        else pending.resolve(event.data.ids);
      };
      worker.onerror = () => {
        for (const [id, pending] of this.pending) {
          pending.reject(new AppError('INTERNAL', 'Transcript search worker failed'));
          this.pending.delete(id);
        }
        worker.terminate();
        this.worker = undefined;
      };
      this.worker = worker;
      return worker;
    } catch {
      return undefined;
    }
  }

  private send(request: { type: 'index'; documents: SearchDocument[] } | { type: 'search'; query: string }): Promise<string[]> {
    const worker = this.getWorker();
    if (!worker) return Promise.resolve([]);
    const id = ++this.requestId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      try {
        worker.postMessage({ ...request, id });
      } catch {
        this.pending.delete(id);
        reject(new AppError('INTERNAL', 'Transcript search request could not be sent'));
      }
    });
  }
}
