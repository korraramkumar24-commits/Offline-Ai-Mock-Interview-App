import { beforeEach, describe, expect, it } from 'vitest';
import { AuthService } from '../../src/backend/auth/AuthService';
import { AuthRepo } from '../../src/backend/core/AuthRepo';
import { CodeRepo } from '../../src/backend/code/CodeRepo';
import { AnswerRepo } from '../../src/backend/core/AnswerRepo';
import { db } from '../../src/backend/core/db';
import { ProgressRepo } from '../../src/backend/core/ProgressRepo';
import { SessionRepo } from '../../src/backend/core/SessionRepo';
import { createMockBackend } from '../../src/backend/mock/mockBackend';
import { ProgressService } from '../../src/backend/progress/ProgressService';
import { ResumeRepo } from '../../src/backend/resume/ResumeRepo';
import type { Question } from '../../src/contracts';

beforeEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
});

describe('ProgressApi', () => {
  it('builds the dashboard, lists due cards, reschedules reviews, and reports badges', async () => {
    const events = createMockBackend().events;
    const auth = new AuthService(new AuthRepo(), events);
    await auth.guest();
    const service = new ProgressService(
      new ProgressRepo(),
      new SessionRepo(),
      new AnswerRepo(),
      new CodeRepo(),
      new ResumeRepo(),
    );
    const question = questionFixture();
    await db.progress.put({ userId: 'guest', topic: 'Hashing', mastery: 25 });
    await db.srsCards.add({
      id: 'due-card',
      userId: 'guest',
      dueAt: 1,
      topic: 'Hashing',
      question,
      answerId: 'answer-1',
      score: 40,
      intervalDays: 1,
      ease: 2.5,
      repetitions: 0,
      lapses: 0,
    });

    await expect(service.dashboard()).resolves.toMatchObject({
      trend: [],
      topicMastery: { Hashing: 25 },
      radar: { knowledge: 0, clarity: 0, pace: 0, fillers: 0, structure: 0 },
      streakDays: 0,
      weakest: ['Hashing'],
      todaysPlan: { dueCards: 1 },
    });
    await expect(service.dueCards()).resolves.toEqual([{ id: 'due-card', question }]);
    await expect(service.dueCards(0)).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(service.reviewCard('due-card', 90)).resolves.toBeUndefined();
    await expect(service.dueCards()).resolves.toEqual([]);
    await expect(service.reviewCard('missing', 90)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(service.badges()).resolves.toEqual([]);

    auth.dispose();
  });
});

function questionFixture(): Question {
  return {
    id: 'question-1',
    type: 'definition',
    text: 'What is hashing?',
    expectedKeywords: ['hash function'],
    difficulty: 1,
    source: 'template',
    topic: 'Hashing',
  };
}
