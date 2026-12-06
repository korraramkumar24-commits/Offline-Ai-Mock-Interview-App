import type { Question } from '../../contracts';
import { cosine, hashEmbedding } from '../nlp/retrieval';
import { takePhraseVariant, formatPhraseVariant, type PhraseBank } from './phrasebank';

export interface SelectQuestionsOptions {
  count: number;
  selectedTopics: readonly string[];
  weakTopics: readonly string[];
  dueTopics: readonly string[];
  recentSessionIds: ReadonlySet<string>;
  usedVariants?: Set<string>;
  phrasebank?: PhraseBank;
}

interface Candidate extends Question {
  lastAskedSession?: string;
  chunkContent?: string;
  embedding?: Float32Array;
}

const INITIAL_RAMP: Array<{ types: Question['type'][]; difficulty: 1 | 2 | 3 }> = [
  { types: ['definition'], difficulty: 1 },
  { types: ['example', 'why'], difficulty: 1 },
  { types: ['scenario', 'compare'], difficulty: 2 },
];

function normalizedText(text: string): string {
  return text.toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function embedding(question: Candidate | Question): Float32Array {
  const withEmbedding = question as Candidate;
  return withEmbedding.embedding ?? hashEmbedding(question.text);
}

function isNearDuplicate(question: Candidate, others: readonly (Candidate | Question)[]): boolean {
  const vector = embedding(question);
  return others.some((other) => cosine(vector, embedding(other)) >= 0.9);
}

function difficultyForIndex(index: number, count: number): 1 | 2 | 3 {
  const ramp = Math.max(1, Math.ceil(count / 3));
  return Math.min(3, 1 + Math.floor(index / ramp)) as 1 | 2 | 3;
}

function priority(
  question: Candidate,
  index: number,
  count: number,
  options: SelectQuestionsOptions,
  usedTypes: Set<Question['type']>,
): number {
  const topic = question.topic.toLocaleLowerCase();
  let score = 0;
  if (options.selectedTopics.some((value) => value.toLocaleLowerCase() === topic)) score += 100;
  if (options.weakTopics.some((value) => value.toLocaleLowerCase() === topic)) score += 60;
  if (options.dueTopics.some((value) => value.toLocaleLowerCase() === topic)) score += 40;
  if (question.source === 'resume' || question.id.startsWith('jd:')) score += 50;
  score -= Math.abs(question.difficulty - difficultyForIndex(index, count)) * 14;
  if (usedTypes.size < 3 && !usedTypes.has(question.type)) score += 28;
  return score;
}

function applyPhrase(
  question: Question,
  options: SelectQuestionsOptions,
): Question {
  if (!options.phrasebank || !options.usedVariants) return question;
  const variant = takePhraseVariant(question.type, options.phrasebank, options.usedVariants);
  if (!variant) return question;
  const [keyword1 = question.topic, keyword2 = question.topic] = question.expectedKeywords;
  return {
    ...question,
    text: formatPhraseVariant(variant, { topic: question.topic, keyword1, keyword2 }),
  };
}

export function selectQuestions(
  candidates: readonly Candidate[],
  options: SelectQuestionsOptions,
): Question[] {
  if (!Number.isInteger(options.count) || options.count < 1) return [];
  const recent = options.recentSessionIds;
  const recentQuestions = candidates.filter((question) => (
    question.lastAskedSession && recent.has(question.lastAskedSession)
  ));
  const remaining = candidates.filter((question) => (
    question.expectedKeywords.length >= 2
    && (!question.lastAskedSession || !recent.has(question.lastAskedSession))
    && !isNearDuplicate(question, recentQuestions)
  ));
  const selected: Question[] = [];
  const usedIds = new Set<string>();
  const usedTexts = new Set<string>();
  const usedTypes = new Set<Question['type']>();

  while (selected.length < options.count && remaining.length) {
    const index = selected.length;
    const ramp = INITIAL_RAMP[index];
    const preferred = ramp
      ? remaining.filter((question) => (
        ramp.types.includes(question.type) && question.difficulty === ramp.difficulty
      ))
      : [];
    const newTypes = usedTypes.size < 3
      ? remaining.filter((question) => !usedTypes.has(question.type))
      : [];
    const diversePreferred = preferred.filter((question) => !usedTypes.has(question.type));
    const pool = diversePreferred.length
      ? diversePreferred
      : preferred.length
        ? preferred
        : newTypes.length
          ? newTypes
          : remaining;
    pool.sort((left, right) => (
      priority(right, index, options.count, options, usedTypes)
        - priority(left, index, options.count, options, usedTypes)
        || left.id.localeCompare(right.id)
    ));
    const chosen = pool.find((question) => (
      !usedIds.has(question.id)
      && !usedTexts.has(normalizedText(question.text))
      && !isNearDuplicate(question, selected)
    ));
    if (!chosen) break;
    usedIds.add(chosen.id);
    usedTexts.add(normalizedText(chosen.text));
    usedTypes.add(chosen.type);
    selected.push(applyPhrase(chosen, options));
    const position = remaining.findIndex((question) => question.id === chosen.id);
    if (position >= 0) remaining.splice(position, 1);
  }
  return selected;
}
