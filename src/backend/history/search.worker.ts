interface SearchDocument {
  sessionId: string;
  text: string;
}

interface SearchRequest {
  id: number;
  type: 'index' | 'search' | 'clear';
  documents?: SearchDocument[];
  query?: string;
}

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<SearchRequest>) => void) | null;
  postMessage(message: unknown): void;
};
let documents: SearchDocument[] = [];

scope.onmessage = (event) => {
  const request = event.data;
  if (request.type === 'clear') {
    documents = [];
    scope.postMessage({ id: request.id, type: 'ready' });
    return;
  }
  if (request.type === 'index') {
    documents = (request.documents ?? []).map(({ sessionId, text }) => ({
      sessionId,
      text: text.toLocaleLowerCase(),
    }));
    scope.postMessage({ id: request.id, type: 'ready' });
    return;
  }
  const query = request.query?.trim().toLocaleLowerCase() ?? '';
  const ids = query
    ? [...new Set(documents
      .filter((document) => document.text.includes(query))
      .map((document) => document.sessionId))]
    : [];
  scope.postMessage({ id: request.id, type: 'results', ids });
};
