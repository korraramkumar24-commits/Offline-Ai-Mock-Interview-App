import synonymsData from './synonyms.json';
import type { ContentSignals } from '../../contracts';
import { cosine, hashEmbedding } from '../nlp/retrieval';
import { porterStem } from './stemmer';

export interface ScoringChunk {
  content: string;
  embedding?: ArrayLike<number>;
}

const synonyms = synonymsData as Record<string, string[]>;
const tokenPattern = /[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu;
const definitionPattern = /\b(?:is|means|refers to|defined as|can be defined as)\b/i;
const examplePattern = /\b(?:for example|for instance|such as|e\.g\.|an example)\b/i;
const purposePattern = /\b(?:purpose|used to|designed to|helps? (?:to )?|allows? (?:you to )?|enables? |so that|in order to)\b/i;

function tokens(text: string): string[] {
  return text.toLocaleLowerCase().match(tokenPattern)?.map((token) => porterStem(token)) ?? [];
}

function tokenPhrasePresent(phrase: string, answerTokens: readonly string[]): boolean {
  const phraseTokens = tokens(phrase);
  if (!phraseTokens.length || phraseTokens.length > answerTokens.length) return false;
  for (let offset = 0; offset <= answerTokens.length - phraseTokens.length; offset += 1) {
    if (phraseTokens.every((token, index) => answerTokens[offset + index] === token)) return true;
  }
  return false;
}

function equivalentPhrases(keyword: string): string[] {
  const normalized = keyword.toLocaleLowerCase().trim();
  const matches = Object.entries(synonyms).filter(([canonical, aliases]) => (
    canonical.toLocaleLowerCase() === normalized
    || aliases.some((alias) => alias.toLocaleLowerCase() === normalized)
  ));
  return [
    keyword,
    ...matches.flatMap(([canonical, aliases]) => [canonical, ...aliases]),
  ];
}

export function findMatchedKeywords(
  answer: string,
  expectedKeywords: readonly string[],
): string[] {
  const answerTokens = tokens(answer);
  return expectedKeywords.filter((keyword) => (
    equivalentPhrases(keyword).some((phrase) => tokenPhrasePresent(phrase, answerTokens))
  ));
}

function semanticScore(
  answer: string,
  chunks: readonly ScoringChunk[],
  answerEmbedding?: ArrayLike<number>,
): number {
  if (!chunks.length) return 0;
  const vector = answerEmbedding?.length ? answerEmbedding : hashEmbedding(answer);
  let best = -1;
  for (const chunk of chunks) {
    const candidate = chunk.embedding?.length
      ? chunk.embedding
      : hashEmbedding(chunk.content);
    best = Math.max(best, cosine(vector, candidate));
  }
  return Math.round(Math.max(0, Math.min(1, (best - 0.3) / 0.5)) * 100);
}

export function scoreContent(
  answer: string,
  expectedKeywords: readonly string[],
  chunks: readonly ScoringChunk[],
  answerEmbedding?: ArrayLike<number>,
): ContentSignals {
  const matched = findMatchedKeywords(answer, expectedKeywords);
  const normalized = answer.trim();
  const completenessParts = [
    definitionPattern.test(normalized),
    examplePattern.test(normalized),
    purposePattern.test(normalized),
  ];
  return {
    keywordCoverage: expectedKeywords.length
      ? matched.length / expectedKeywords.length * 100
      : 0,
    semantic: semanticScore(answer, chunks, answerEmbedding),
    completeness: completenessParts.filter(Boolean).length / completenessParts.length * 100,
  };
}
