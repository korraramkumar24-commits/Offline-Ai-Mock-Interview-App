export interface SearchChunk {
  id: string;
  content: string;
  topic: string;
  title?: string;
  embedding?: Float32Array | number[];
  [key: string]: unknown;
}

export interface RetrievalResult<T extends SearchChunk> {
  chunk: T;
  score: number;
}

const EMBEDDING_DIMENSIONS = 384;

function hashToken(token: string): number {
  let hash = 2166136261;
  for (let index = 0; index < token.length; index += 1) {
    hash ^= token.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

export function hashEmbedding(text: string, dimensions = EMBEDDING_DIMENSIONS): Float32Array {
  const vector = new Float32Array(dimensions);
  const terms = text.toLocaleLowerCase().match(/[\p{L}\p{N}_+-]+/gu) ?? [];
  const counts = new Map<string, number>();
  for (const term of terms) counts.set(term, (counts.get(term) ?? 0) + 1);
  for (const [term, count] of counts) {
    const hash = hashToken(term);
    const index = hash % dimensions;
    const sign = (hash & 1) === 0 ? 1 : -1;
    vector[index] += sign * (1 + Math.log(count));
  }
  const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
  if (norm) for (let index = 0; index < vector.length; index += 1) vector[index] /= norm;
  return vector;
}

export function cosine(left: ArrayLike<number>, right: ArrayLike<number>): number {
  if (!left.length || !right.length || left.length !== right.length) return 0;
  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;
  for (let index = 0; index < left.length; index += 1) {
    const a = left[index];
    const b = right[index];
    if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
    dot += a * b;
    leftNorm += a * a;
    rightNorm += b * b;
  }
  if (!leftNorm || !rightNorm) return 0;
  return dot / Math.sqrt(leftNorm * rightNorm);
}

export function retrieveChunks<T extends SearchChunk>(
  query: string,
  chunks: readonly T[],
  topK = 5,
): RetrievalResult<T>[] {
  if (!Number.isInteger(topK) || topK < 1) return [];
  const queryVector = hashEmbedding(query);
  return chunks
    .map((chunk) => {
      const vector = chunk.embedding?.length
        ? chunk.embedding
        : hashEmbedding(`${chunk.topic} ${chunk.content}`);
      const semantic = cosine(queryVector, vector);
      const queryTerms = new Set(
        query.toLocaleLowerCase().match(/[\p{L}\p{N}_+-]+/gu) ?? [],
      );
      const bodyTerms = new Set(
        `${chunk.topic} ${chunk.content}`.toLocaleLowerCase().match(/[\p{L}\p{N}_+-]+/gu) ?? [],
      );
      let overlap = 0;
      for (const term of queryTerms) if (bodyTerms.has(term)) overlap += 1;
      const lexical = queryTerms.size ? overlap / queryTerms.size : 0;
      return { chunk, score: semantic * 0.6 + lexical * 0.4 };
    })
    .sort((left, right) => right.score - left.score || left.chunk.id.localeCompare(right.chunk.id))
    .slice(0, topK);
}
