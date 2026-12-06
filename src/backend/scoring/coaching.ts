import type { Coaching, Question, ScoreBreakdown } from '../../contracts';
import { findMatchedKeywords, type ScoringChunk } from './content';

export type CoachingRewriter = (template: Coaching) => Promise<Partial<Coaching>>;

export interface CoachingInput {
  answer: string;
  question: Question;
  score: ScoreBreakdown;
  chunks: readonly ScoringChunk[];
}

function summary(chunk: ScoringChunk | undefined): string {
  if (!chunk) return 'No matching note section is available for a grounded rewrite.';
  const clean = chunk.content.replace(/\s+/g, ' ').trim();
  return (clean.match(/[^.!?]+[.!?]+|[^.!?]+$/)?.[0] ?? clean).trim().slice(0, 320);
}

function buildTemplate(input: CoachingInput): Coaching {
  const { answer, question, score, chunks } = input;
  const matched = findMatchedKeywords(answer, question.expectedKeywords);
  const missedKeywords = question.expectedKeywords.filter((keyword) => !matched.includes(keyword));
  const wordCount = answer.match(/[\p{L}\p{N}]+/gu)?.length ?? 0;
  const improve: string[] = [];
  const wentWell: string[] = [];

  if (score.signals.c.keywordCoverage >= 75) wentWell.push('You covered most of the expected ideas.');
  else improve.push('Connect your explanation to more of the expected key terms.');
  if (wordCount >= 12) wentWell.push('You gave enough detail to develop the answer.');
  else improve.push('Add one or two supporting details before you finish.');
  if (score.signals.d.fillersPerMin > 3) {
    improve.push(`Reduce filler words (${score.signals.d.fillersPerMin.toFixed(1)} per minute).`);
  } else {
    wentWell.push('Your filler-word use stayed controlled.');
  }
  if (score.signals.d.longPauses > 0) {
    improve.push('Use a short signpost when you need time to think through a pause.');
  }
  if (!/\b(?:for example|for instance|such as|e\.g\.)\b/i.test(answer)) {
    improve.push('Make the idea concrete with a concise example.');
  }
  if (!wentWell.length) wentWell.push('You completed an attempt and have a clear next step.');

  const bestChunk = chunks[0];
  const structureTip = question.type === 'hr' || question.type === 'resume'
    ? 'Use Situation, Task, Action, and Result; keep the context brief and make your own actions specific.'
    : 'Start with a direct definition, explain why it matters, then support it with an example.';
  return {
    wentWell,
    improve,
    missedKeywords,
    structureTip,
    sayItBetter: summary(bestChunk),
    drills: [
      'Give a focused 30-second answer using one key idea and one example.',
      'Repeat the answer with a no-filler challenge.',
      'Practice at a steady pace, pausing briefly between main points.',
    ],
  };
}

async function rewordWithinTimeout(
  template: Coaching,
  rewriter: CoachingRewriter,
  timeoutMs: number,
): Promise<Partial<Coaching> | undefined> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      rewriter(template),
      new Promise<undefined>((resolve) => {
        timeout = setTimeout(() => resolve(undefined), timeoutMs);
      }),
    ]);
  } catch {
    return undefined;
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

export async function buildCoaching(
  input: CoachingInput,
  options: { rewriter?: CoachingRewriter; timeoutMs?: number } = {},
): Promise<Coaching> {
  const template = buildTemplate(input);
  if (!options.rewriter) return template;
  const reworded = await rewordWithinTimeout(
    template,
    options.rewriter,
    options.timeoutMs ?? 3_000,
  );
  if (!reworded) return template;
  return {
    wentWell: reworded.wentWell ?? template.wentWell,
    improve: reworded.improve ?? template.improve,
    missedKeywords: template.missedKeywords,
    structureTip: reworded.structureTip ?? template.structureTip,
    sayItBetter: reworded.sayItBetter ?? template.sayItBetter,
    drills: reworded.drills ?? template.drills,
  };
}
