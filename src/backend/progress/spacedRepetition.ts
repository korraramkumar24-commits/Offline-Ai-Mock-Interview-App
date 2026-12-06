export interface ReviewSchedule {
  intervalDays: number;
  ease: number;
  repetitions: number;
  lapses: number;
  dueAt: number;
  lastReviewedAt: number;
}

export function qualityFromScore(score: number): 0 | 1 | 2 | 3 | 4 | 5 {
  if (score >= 90) return 5;
  if (score >= 80) return 4;
  if (score >= 65) return 3;
  if (score >= 50) return 2;
  if (score >= 30) return 1;
  return 0;
}

export function scheduleReview(
  current: Pick<ReviewSchedule, 'intervalDays' | 'ease' | 'repetitions' | 'lapses'>,
  score: number,
  now: number,
): ReviewSchedule {
  if (!Number.isFinite(score) || score < 0 || score > 100) {
    throw new RangeError('Review score must be between 0 and 100');
  }
  const quality = qualityFromScore(score);
  let repetitions = current.repetitions;
  let lapses = current.lapses;
  let intervalDays: number;
  let ease = current.ease;
  if (quality < 3) {
    repetitions = 0;
    lapses += 1;
    intervalDays = 1;
  } else {
    intervalDays = repetitions === 0
      ? 1
      : repetitions === 1
        ? 3
        : Math.max(1, Math.round(current.intervalDays * ease));
    repetitions += 1;
    ease = Math.max(
      1.3,
      ease + 0.1 - (5 - quality) * (0.08 + (5 - quality) * 0.02),
    );
  }
  return {
    intervalDays,
    ease,
    repetitions,
    lapses,
    dueAt: now + intervalDays * 24 * 60 * 60 * 1000,
    lastReviewedAt: now,
  };
}
