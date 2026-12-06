import type { QType } from '../../contracts';
import { bundledPhrasebank } from './phrasebankData';

export type PhraseBank = Partial<Record<QType, string[]>>;

export async function loadPhrasebank(): Promise<PhraseBank> {
  return bundledPhrasebank;
}

export function takePhraseVariant(
  type: QType,
  phrasebank: PhraseBank,
  usedVariants: Set<string>,
): string | undefined {
  const variants = phrasebank[type] ?? [];
  for (const variant of variants) {
    const key = `${type}:${variant}`;
    if (!usedVariants.has(key)) {
      usedVariants.add(key);
      return variant;
    }
  }
  return undefined;
}

export function formatPhraseVariant(
  variant: string,
  replacements: { topic: string; keyword1: string; keyword2: string },
): string {
  return variant
    .replaceAll('{topic}', replacements.topic)
    .replaceAll('{keyword1}', replacements.keyword1)
    .replaceAll('{keyword2}', replacements.keyword2);
}
