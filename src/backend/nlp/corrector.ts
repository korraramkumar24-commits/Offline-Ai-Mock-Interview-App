function normalize(value: string): string {
  return value.toLocaleLowerCase().replace(/[^a-z0-9]/g, '');
}

function levenshteinSimilarity(left: string, right: string): number {
  if (left === right) return 1;
  const previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let row = 1; row <= left.length; row += 1) {
    let diagonal = previous[0];
    previous[0] = row;
    for (let column = 1; column <= right.length; column += 1) {
      const above = previous[column];
      previous[column] = Math.min(
        previous[column] + 1,
        previous[column - 1] + 1,
        diagonal + (left[row - 1] === right[column - 1] ? 0 : 1),
      );
      diagonal = above;
    }
  }
  return 1 - previous[right.length] / Math.max(left.length, right.length, 1);
}

function jaroWinklerSimilarity(left: string, right: string): number {
  if (left === right) return 1;
  if (!left || !right) return 0;
  const range = Math.max(0, Math.floor(Math.max(left.length, right.length) / 2) - 1);
  const leftMatches = new Array<boolean>(left.length).fill(false);
  const rightMatches = new Array<boolean>(right.length).fill(false);
  let matches = 0;

  for (let index = 0; index < left.length; index += 1) {
    const start = Math.max(0, index - range);
    const end = Math.min(index + range + 1, right.length);
    for (let candidate = start; candidate < end; candidate += 1) {
      if (rightMatches[candidate] || left[index] !== right[candidate]) continue;
      leftMatches[index] = true;
      rightMatches[candidate] = true;
      matches += 1;
      break;
    }
  }
  if (matches === 0) return 0;

  let transpositions = 0;
  let rightIndex = 0;
  for (let index = 0; index < left.length; index += 1) {
    if (!leftMatches[index]) continue;
    while (!rightMatches[rightIndex]) rightIndex += 1;
    if (left[index] !== right[rightIndex]) transpositions += 1;
    rightIndex += 1;
  }

  const halfTranspositions = transpositions / 2;
  const jaro = (
    matches / left.length
    + matches / right.length
    + (matches - halfTranspositions) / matches
  ) / 3;
  let prefix = 0;
  while (prefix < Math.min(4, left.length, right.length) && left[prefix] === right[prefix]) {
    prefix += 1;
  }
  return jaro + prefix * 0.1 * (1 - jaro);
}

function similarity(left: string, right: string): number {
  return Math.max(levenshteinSimilarity(left, right), jaroWinklerSimilarity(left, right));
}

export function correctTranscriptTerms(transcript: string, keywords: readonly string[]): string {
  const words = transcript.match(/[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*/g);
  if (!words?.length || !keywords.length) return transcript;

  const normalizedKeywords = keywords
    .map((keyword) => ({ original: keyword, normalized: normalize(keyword) }))
    .filter((keyword) => keyword.normalized.length > 0)
    .sort((left, right) => right.normalized.length - left.normalized.length);
  const corrected: string[] = [];

  for (let index = 0; index < words.length;) {
    let best: { end: number; keyword: string; score: number } | undefined;
    for (let span = Math.min(3, words.length - index); span >= 1; span -= 1) {
      const candidate = normalize(words.slice(index, index + span).join(''));
      for (const keyword of normalizedKeywords) {
        const score = similarity(candidate, keyword.normalized);
        if (score >= 0.85 && (!best || score > best.score)) {
          best = { end: index + span, keyword: keyword.original, score };
        }
      }
    }
    if (best) {
      corrected.push(best.keyword);
      index = best.end;
    } else {
      corrected.push(words[index]);
      index += 1;
    }
  }

  const punctuation = transcript.match(/[^A-Za-z0-9]+$/)?.[0] ?? '';
  return corrected.join(' ') + punctuation;
}
