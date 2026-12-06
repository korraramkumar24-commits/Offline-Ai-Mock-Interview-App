import type { DeliverySignals, WordTiming } from '../../contracts';

const FILLER_PHRASES = [
  'you know',
  'so yeah',
  'basically',
  'actually',
  'um',
  'uh',
  'like',
] as const;

function countWords(text: string): number {
  return text.match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu)?.length ?? 0;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function computeDeliverySignals(
  words: readonly WordTiming[],
  audioMs: number,
): DeliverySignals {
  const validWords = words
    .filter((word) => Number.isFinite(word.start) && Number.isFinite(word.end) && word.end >= word.start)
    .slice()
    .sort((left, right) => left.start - right.start || left.end - right.end);
  const transcript = validWords.map((word) => word.text).join(' ');
  const speechWordCount = countWords(transcript);
  const measuredSpan = validWords.length
    ? Math.max(0, validWords[validWords.length - 1].end - validWords[0].start)
    : 0;
  const seconds = Math.max(0, Number.isFinite(audioMs) ? audioMs / 1000 : 0, measuredSpan);
  const rateDuration = Math.max(seconds, 0.25);
  const effectiveWordsPerMinute = speechWordCount / (rateDuration / 60);
  const fillerMap: Record<string, number> = Object.fromEntries(
    FILLER_PHRASES.map((phrase) => [phrase, 0]),
  );
  const normalizedTranscript = transcript.toLocaleLowerCase();
  for (const phrase of FILLER_PHRASES) {
    const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
    const matches = normalizedTranscript.match(new RegExp(`(?:^|[^\\p{L}\\p{N}])${escaped}(?=$|[^\\p{L}\\p{N}])`, 'giu'));
    fillerMap[phrase] = matches?.length ?? 0;
  }
  const fillerCount = Object.values(fillerMap).reduce((sum, count) => sum + count, 0);
  let longPauses = 0;
  for (let index = 1; index < validWords.length; index += 1) {
    if (validWords[index].start - validWords[index - 1].end > 2) longPauses += 1;
  }
  const confidences = validWords
    .map((word) => word.conf)
    .filter((confidence): confidence is number => (
      typeof confidence === 'number' && Number.isFinite(confidence)
    ))
    .map((confidence) => clamp(confidence, 0, 1));

  return {
    wpm: speechWordCount === 0 ? 0 : effectiveWordsPerMinute,
    fillersPerMin: seconds > 0 ? fillerCount / (rateDuration / 60) : 0,
    fillerMap,
    longPauses,
    seconds,
    avgConfidence: confidences.length
      ? confidences.reduce((sum, confidence) => sum + confidence, 0) / confidences.length
      : 0.5,
  };
}
