import type { Question, ScoreBreakdown } from '../../contracts';

export interface FollowupContext {
  question: Question;
  answer: string;
  score: ScoreBreakdown;
  followupsUsed: number;
  style: 'friendly' | 'standard' | 'strict' | 'rapid';
}

export function chooseFollowup(context: FollowupContext): string | undefined {
  const limit = context.style === 'strict' ? 2 : 1;
  if (context.followupsUsed >= limit) return undefined;
  const words = context.answer.match(/[\p{L}\p{N}]+/gu) ?? [];
  if (words.length < 8) return 'Can you give an example?';

  if (context.score.signals.c.keywordCoverage < 100) {
    const missed = context.question.expectedKeywords.find((keyword) => (
      !context.answer.toLocaleLowerCase().includes(keyword.toLocaleLowerCase())
    ));
    if (missed) return `How does ${missed} connect to your answer?`;
  }
  if (!/\b(?:for example|for instance|such as|e\.g\.)\b/i.test(context.answer)) {
    return 'What is one example that illustrates your point?';
  }
  return undefined;
}
