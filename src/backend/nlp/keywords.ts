export interface KeywordChunk {
  content: string;
}

export interface ChunkKeywords {
  keywords: string[];
  definitions: string[];
}

const STOP_WORDS = new Set((
  'a an and are as at be been being but by can could did do does for from had has have he her ' +
  'here him his how i if in into is it its may me might more most must my no nor not of on or ' +
  'our she should so than that the their them then there these they this those through to too ' +
  'under up us was we were what when where which who why will with would you your'
).split(/\s+/));

function tokens(text: string): string[] {
  return text.toLocaleLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}_+-]*/gu) ?? [];
}

export function detectDefinitions(text: string): string[] {
  const definitions = new Set<string>();
  const pattern = /\b([A-Z][\p{L}\p{N}+-]*(?:\s+[A-Z]?[a-z][\p{L}\p{N}+-]*){0,3})\s+(?:is\s+(?:an?\s+)?|refers\s+to\s+|means\s+)/gu;
  for (const match of text.matchAll(pattern)) {
    const term = match[1].trim();
    if (term.length > 1) definitions.add(term);
  }
  return [...definitions];
}

function rakePhrases(text: string): Map<string, number> {
  const phrases = new Map<string, number>();
  let phrase: string[] = [];
  const addPhrase = (): void => {
    if (!phrase.length) return;
    const degree = phrase.length;
    const frequency = new Map<string, number>();
    for (const token of phrase) frequency.set(token, (frequency.get(token) ?? 0) + degree);
    for (const [token, score] of frequency) {
      phrases.set(token, (phrases.get(token) ?? 0) + score);
    }
    const key = phrase.join(' ');
    phrases.set(key, (phrases.get(key) ?? 0) + degree);
    phrase = [];
  };

  for (const token of tokens(text)) {
    if (STOP_WORDS.has(token)) addPhrase();
    else {
      phrase.push(token);
      if (phrase.length >= 4) addPhrase();
    }
  }
  addPhrase();
  return phrases;
}

export function extractKeywords(
  chunks: readonly KeywordChunk[],
  limit = 8,
): ChunkKeywords[] {
  const documentFrequency = new Map<string, number>();
  const perChunkTokens = chunks.map((chunk) => tokens(chunk.content));
  perChunkTokens.forEach((chunkTokens) => {
    for (const token of new Set(chunkTokens)) {
      documentFrequency.set(token, (documentFrequency.get(token) ?? 0) + 1);
    }
  });
  const safeLimit = Math.max(6, Math.min(10, Math.floor(limit)));

  return chunks.map((chunk, index) => {
    const counts = new Map<string, number>();
    for (const token of perChunkTokens[index]) {
      if (!STOP_WORDS.has(token)) counts.set(token, (counts.get(token) ?? 0) + 1);
    }
    const total = Math.max(1, perChunkTokens[index].length);
    const rake = rakePhrases(chunk.content);
    const candidates = new Map<string, number>();
    for (const [phrase, rakeScore] of rake) {
      const words = phrase.split(' ');
      const tfidf = words.reduce((score, token) => {
        const frequency = counts.get(token) ?? 0;
        const inverse = Math.log(1 + chunks.length / (1 + (documentFrequency.get(token) ?? 0)));
        return score + (frequency / total) * inverse;
      }, 0);
      candidates.set(phrase, rakeScore + tfidf * 20);
    }
    for (const [token, frequency] of counts) {
      if (token.length >= 3 && !candidates.has(token)) {
        candidates.set(token, frequency / total);
      }
    }

    const definitions = detectDefinitions(chunk.content);
    for (const term of definitions) {
      const key = term.toLocaleLowerCase();
      candidates.set(key, (candidates.get(key) ?? 0) + 100);
    }
    const ranked = [...candidates]
      .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
      .slice(0, safeLimit)
      .map(([phrase]) => phrase);
    return { keywords: ranked, definitions };
  });
}
