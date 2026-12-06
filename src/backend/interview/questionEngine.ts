import type { QType, Question } from '../../contracts';
import { cosine, hashEmbedding } from '../nlp/retrieval';

export interface QuestionChunk {
  id: string;
  topic: string;
  content: string;
  keywords: string[];
  definitions: string[];
}

export interface LlmQuestionCandidate {
  question: string;
  expected_keywords: string[];
  difficulty: number;
}

export interface QuestionWithEmbedding extends Question {
  embedding?: Float32Array;
}

type QuestionTemplate = (chunk: QuestionChunk) => QuestionWithEmbedding | null;

function expectedKeywords(chunk: QuestionChunk): string[] {
  const content = chunk.content.toLocaleLowerCase();
  return [...new Set(chunk.keywords.map((keyword) => keyword.trim()).filter(
    (keyword) => keyword.length > 1 && content.includes(keyword.toLocaleLowerCase()),
  ))].slice(0, 5);
}

function makeQuestion(
  chunk: QuestionChunk,
  type: QType,
  text: string,
  difficulty: Question['difficulty'],
): QuestionWithEmbedding | null {
  const keywords = expectedKeywords(chunk);
  if (keywords.length < 2) return null;
  return {
    id: `${chunk.id}:${type}`,
    type,
    text,
    expectedKeywords: keywords,
    difficulty,
    source: 'template',
    topic: chunk.topic,
    chunkId: chunk.id,
    embedding: hashEmbedding(text),
  };
}

export const definition = (chunk: QuestionChunk): QuestionWithEmbedding | null =>
  makeQuestion(chunk, 'definition', `What is ${chunk.topic}, and what problem does it solve?`, 1);

export const explainSimply = (chunk: QuestionChunk): QuestionWithEmbedding | null =>
  makeQuestion(chunk, 'explain', `Explain ${chunk.topic} in simple terms.`, 1);

export const example = (chunk: QuestionChunk): QuestionWithEmbedding | null =>
  makeQuestion(chunk, 'example', `Give a practical example of ${chunk.topic}.`, 1);

export const why = (chunk: QuestionChunk): QuestionWithEmbedding | null =>
  makeQuestion(chunk, 'why', `Why is ${chunk.topic} useful, and what trade-off should you consider?`, 2);

export const compare = (chunk: QuestionChunk): QuestionWithEmbedding | null =>
  makeQuestion(
    chunk,
    'compare',
    `Compare ${chunk.keywords[0] ?? chunk.topic} with ${chunk.keywords[1] ?? 'an alternative approach'}.`,
    2,
  );

export const scenario = (chunk: QuestionChunk): QuestionWithEmbedding | null =>
  makeQuestion(chunk, 'scenario', `How would you apply ${chunk.topic} to solve a realistic problem?`, 3);

export const fillTheGap = (chunk: QuestionChunk): QuestionWithEmbedding | null =>
  makeQuestion(chunk, 'fill_gap', `Complete this idea: ${chunk.topic} depends on which key concepts?`, 1);

export const rapidFire = (chunk: QuestionChunk): QuestionWithEmbedding | null =>
  makeQuestion(chunk, 'rapid_fire', `Name two important facts about ${chunk.topic}.`, 2);

export const challenge = (chunk: QuestionChunk): QuestionWithEmbedding | null =>
  makeQuestion(chunk, 'challenge', `What could go wrong when using ${chunk.topic}, and how would you detect it?`, 3);

export const interviewStyle = (chunk: QuestionChunk): QuestionWithEmbedding | null =>
  makeQuestion(chunk, 'interview_style', `Walk me through ${chunk.topic} as you would in an interview.`, 2);

export const followUp = (chunk: QuestionChunk): QuestionWithEmbedding | null =>
  makeQuestion(chunk, 'followup', `What assumptions about ${chunk.topic} would you verify before implementing it?`, 3);

export const QUESTION_TEMPLATES: Readonly<Record<
  'definition' | 'explain' | 'example' | 'why' | 'compare' | 'scenario' | 'fill_gap'
  | 'rapid_fire' | 'challenge' | 'interview_style' | 'followup',
  QuestionTemplate
>> = {
  definition,
  explain: explainSimply,
  example,
  why,
  compare,
  scenario,
  fill_gap: fillTheGap,
  rapid_fire: rapidFire,
  challenge,
  interview_style: interviewStyle,
  followup: followUp,
};

export function generateQuestions(chunk: QuestionChunk): QuestionWithEmbedding[] {
  return Object.values(QUESTION_TEMPLATES)
    .map((template) => template(chunk))
    .filter((question): question is QuestionWithEmbedding => question !== null);
}

function isImperative(text: string): boolean {
  return /^(describe|explain|compare|give|walk|tell|list|name|imagine|complete|discuss|outline)\b/i
    .test(text.trim());
}

function hasOneSentence(text: string): boolean {
  const terminals = text.match(/[.!?](?=\s|$)/g) ?? [];
  return terminals.length <= 1;
}

function stableId(text: string): string {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16);
}

export function validateLlmQuestion(
  candidate: LlmQuestionCandidate,
  chunk: QuestionChunk,
  recentQuestions: readonly (string | QuestionWithEmbedding)[] = [],
): QuestionWithEmbedding | null {
  const text = candidate.question.trim();
  if (!text || !hasOneSentence(text)) return null;
  if (!text.endsWith('?') && !isImperative(text)) return null;
  const keywords = [...new Set(candidate.expected_keywords.map((keyword) => keyword.trim()).filter(
    (keyword) => keyword.length > 1
      && chunk.content.toLocaleLowerCase().includes(keyword.toLocaleLowerCase()),
  ))];
  if (keywords.length < 2) return null;
  const embedding = hashEmbedding(text);
  for (const recent of recentQuestions) {
    const recentText = typeof recent === 'string' ? recent : recent.text;
    const recentEmbedding = typeof recent === 'string'
      ? hashEmbedding(recentText)
      : recent.embedding ?? hashEmbedding(recentText);
    if (cosine(embedding, recentEmbedding) >= 0.9) return null;
  }
  const difficulty = candidate.difficulty;
  if (![1, 2, 3].includes(difficulty)) return null;
  return {
    id: `llm:${chunk.id}:${stableId(text)}`,
    type: 'interview_style',
    text,
    expectedKeywords: keywords,
    difficulty: difficulty as Question['difficulty'],
    source: 'llm',
    topic: chunk.topic,
    chunkId: chunk.id,
    embedding,
  };
}
