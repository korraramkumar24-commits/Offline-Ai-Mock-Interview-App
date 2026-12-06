import { cosine, hashEmbedding } from '../nlp/retrieval';
import type { ScoringChunk } from './content';

export interface StarSignals {
  situation: boolean;
  task: boolean;
  action: boolean;
  result: boolean;
  semantic: number;
  score: number;
}

const CUES = {
  situation: /\b(?:when|during|while|at the time|in my|on a project|faced with|the situation)\b/i,
  task: /\b(?:my task|my role|responsible for|goal was|needed to|was asked to|had to)\b/i,
  action: /\b(?:i (?:built|created|designed|implemented|led|organized|reduced|improved|analyzed|coordinated|decided|tested|worked))\b/i,
  result: /\b(?:result(?:ed)?|achieved|improved|increased|reduced|delivered|saved|completed|as a result|outcome)\b/i,
} as const;

function normalizedSemantic(
  answer: string,
  chunks: readonly ScoringChunk[],
  answerEmbedding?: ArrayLike<number>,
): number {
  if (!chunks.length) return 50;
  const answerVector = answerEmbedding?.length ? answerEmbedding : hashEmbedding(answer);
  const best = Math.max(...chunks.map((chunk) => cosine(
    answerVector,
    chunk.embedding?.length ? chunk.embedding : hashEmbedding(chunk.content),
  )));
  return Math.max(0, Math.min(100, (best - 0.3) / 0.5 * 100));
}

export function scoreStar(
  answer: string,
  chunks: readonly ScoringChunk[],
  answerEmbedding?: ArrayLike<number>,
): StarSignals {
  const cues = {
    situation: CUES.situation.test(answer),
    task: CUES.task.test(answer),
    action: CUES.action.test(answer),
    result: CUES.result.test(answer),
  };
  const semantic = normalizedSemantic(answer, chunks, answerEmbedding);
  const cueCoverage = Object.values(cues).filter(Boolean).length / 4 * 100;
  return {
    ...cues,
    semantic,
    score: Math.round(cueCoverage * 0.7 + semantic * 0.3),
  };
}
