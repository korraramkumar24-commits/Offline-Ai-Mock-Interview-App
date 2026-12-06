import { describe, expect, it } from 'vitest';
import { calculateProgressStats } from '../../src/backend/progress/stats';
import { qualityFromScore, scheduleReview } from '../../src/backend/progress/spacedRepetition';

describe('spaced repetition', () => {
  it('maps scores to the documented quality thresholds', () => {
    expect([29, 30, 50, 65, 80, 90].map(qualityFromScore)).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it('schedules first, second, and later successful reviews', () => {
    const now = 1_000_000;
    const first = scheduleReview(
      { intervalDays: 0, ease: 2.5, repetitions: 0, lapses: 0 },
      90,
      now,
    );
    const second = scheduleReview(first, 80, now);
    const third = scheduleReview(second, 70, now);

    expect([first.intervalDays, second.intervalDays, third.intervalDays]).toEqual([1, 3, 8]);
    expect(third.repetitions).toBe(3);
    expect(third.dueAt).toBe(now + 8 * 24 * 60 * 60 * 1000);
  });

  it('resets repetitions and increases lapses after low quality', () => {
    const schedule = scheduleReview(
      { intervalDays: 12, ease: 1.3, repetitions: 4, lapses: 2 },
      64,
      500,
    );

    expect(schedule).toMatchObject({
      intervalDays: 1,
      ease: 1.3,
      repetitions: 0,
      lapses: 3,
      lastReviewedAt: 500,
      dueAt: 500 + 24 * 60 * 60 * 1000,
    });
  });

  it('rejects invalid review scores', () => {
    expect(() => scheduleReview(
      { intervalDays: 1, ease: 2.5, repetitions: 0, lapses: 0 },
      101,
      0,
    )).toThrow(RangeError);
  });
});

describe('progress statistics', () => {
  it('uses a moving average and limits streaks to today or yesterday', () => {
    const now = new Date(2026, 3, 10, 12).getTime();
    const start = new Date(2026, 3, 8, 12).getTime();
    const stats = calculateProgressStats([
      {
        id: 's1',
        startedAt: start,
        endedAt: start,
        mode: 'technical',
        totalScore: 60,
        contentAvg: 60,
        deliveryAvg: 60,
        questionCount: 1,
        status: 'completed',
      },
      {
        id: 's2',
        startedAt: now,
        endedAt: now,
        mode: 'technical',
        totalScore: 80,
        contentAvg: 80,
        deliveryAvg: 80,
        questionCount: 1,
        status: 'completed',
      },
    ], [], 0, [], now);

    expect(stats.trend.map((entry) => entry.score)).toEqual([60, 70]);
    expect(stats.streakDays).toBe(1);
    expect(stats.weeklyDelivery).toEqual([]);
  });
});
