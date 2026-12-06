import type { Question } from '../../contracts';

export type HintLevel = 1 | 2 | 3;

export function buildHint(
  level: HintLevel,
  question: Question,
  noteSummary: string,
): string {
  if (level === 1) return 'Take a moment, then start with the main concept in the question.';
  if (level === 2) {
    const keyword = question.expectedKeywords[0] ?? question.topic;
    return `Consider how ${keyword} relates to the purpose of ${question.topic}.`;
  }
  return noteSummary || `A useful starting point is ${question.expectedKeywords.join(', ')}.`;
}
