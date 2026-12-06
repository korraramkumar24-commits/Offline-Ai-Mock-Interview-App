import { beforeEach, describe, expect, it } from 'vitest';
import { AuthService } from '../../src/backend/auth/AuthService';
import { AuthRepo } from '../../src/backend/core/AuthRepo';
import { AnswerRepo } from '../../src/backend/core/AnswerRepo';
import { db } from '../../src/backend/core/db';
import { SessionRepo } from '../../src/backend/core/SessionRepo';
import { createMockBackend } from '../../src/backend/mock/mockBackend';
import { HistoryService } from '../../src/backend/history/HistoryService';
import type { AnswerRecord, Question } from '../../src/contracts';

beforeEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
});

describe('HistoryApi', () => {
  it('filters, searches, compares, exports, and removes session history', async () => {
    const events = createMockBackend().events;
    const auth = new AuthService(new AuthRepo(), events);
    await auth.guest();
    const sessions = new SessionRepo();
    const answers = new AnswerRepo();
    const history = new HistoryService(events, sessions, answers);
    const first = sessionFixture('history-a', 1_000, 80, 'technical');
    const second = sessionFixture('history-b', 2_000, 60, 'hr');
    await sessions.add(first);
    await sessions.add(second);
    await answers.add(answerFixture(first.id, 'answer-a', 'Hashing maps input to a fixed-size digest.', 80));
    await answers.add(answerFixture(second.id, 'answer-b', 'A hash function creates a digest.', 60));

    await expect(history.list({
      mode: 'technical',
      minScore: 70,
      topic: 'hash',
    })).resolves.toMatchObject([{ id: first.id, totalScore: 80 }]);
    await expect(history.list({ q: 'fixed-size digest' })).resolves.toMatchObject([
      { id: first.id },
    ]);

    const detail = await history.detail(first.id);
    expect(detail.answers[0].transcript).toContain('fixed-size digest');
    await expect(history.compare(first.id, second.id)).resolves.toMatchObject({
      deltaTotal: 20,
      byTopic: { Hashing: 20 },
    });

    const csv = await history.exportCsv(first.id);
    expect(await csv.text()).toContain('"Hashing","What is hashing?","Hashing maps input to a fixed-size digest."');

    await history.remove(first.id);
    await expect(history.detail(first.id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(db.answers.where('sessionId').equals(first.id).count()).resolves.toBe(0);

    history.dispose();
    auth.dispose();
  });
});

function sessionFixture(
  id: string,
  startedAt: number,
  totalScore: number,
  mode: 'technical' | 'hr',
) {
  return {
    id,
    userId: 'guest',
    startedAt,
    endedAt: startedAt + 500,
    mode,
    status: 'completed' as const,
    totalScore,
    contentAvg: totalScore,
    deliveryAvg: totalScore,
    questionCount: 1,
    config: {
      mode,
      style: 'standard' as const,
      topics: ['Hashing'],
      questionCount: 5 as const,
      voice: false,
    },
    questionIds: ['question-1'],
    questionPlan: [questionFixture()],
    usedVariants: [],
  };
}

function questionFixture(): Question {
  return {
    id: 'question-1',
    type: 'definition',
    text: 'What is hashing?',
    expectedKeywords: ['hash function', 'digest'],
    difficulty: 1,
    source: 'template',
    topic: 'Hashing',
  };
}

function answerFixture(
  sessionId: string,
  id: string,
  transcript: string,
  score: number,
): AnswerRecord {
  return {
    id,
    sessionId,
    question: questionFixture(),
    transcript,
    audioMs: 1_000,
    score: {
      content: score,
      delivery: score,
      final: score,
      signals: {
        c: { keywordCoverage: score, semantic: score, completeness: score },
        d: {
          wpm: 120,
          fillersPerMin: 1,
          fillerMap: {},
          longPauses: 0,
          seconds: 1,
          avgConfidence: 0.9,
        },
      },
    },
    coaching: {
      wentWell: [],
      improve: [],
      missedKeywords: [],
      structureTip: '',
      sayItBetter: '',
      drills: [],
    },
    createdAt: 1_500,
  };
}
