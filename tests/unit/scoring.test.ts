import { describe, expect, it, vi } from 'vitest';
import type { Question, WordTiming } from '../../src/contracts';
import { computeDeliverySignals } from '../../src/backend/scoring/delivery';
import { scoreContent } from '../../src/backend/scoring/content';
import { buildCoaching } from '../../src/backend/scoring/coaching';
import { scoreFinal, scoreDeliveryComponents } from '../../src/backend/scoring/final';
import { scoreStar } from '../../src/backend/scoring/star';
import { porterStem } from '../../src/backend/scoring/stemmer';
import { hashEmbedding } from '../../src/backend/nlp/retrieval';

const question: Question = {
  id: 'question-polymorphism',
  type: 'explain',
  text: 'Explain polymorphism and give an example.',
  expectedKeywords: ['polymorphism', 'interface', 'implementation'],
  difficulty: 1,
  source: 'template',
  topic: 'Object-oriented programming',
};

const chunk = {
  content: 'Polymorphism is the ability to use one interface with different implementations. For example, a payment interface can support cards and wallets. Its purpose is to let callers use a common operation while each implementation handles its own behavior.',
  embedding: hashEmbedding('Polymorphism is the ability to use one interface with different implementations.'),
};

describe('deterministic delivery scoring', () => {
  it('handles empty words and tiny durations without non-finite values', () => {
    const signals = computeDeliverySignals([], 1);
    expect(signals.seconds).toBe(0.001);
    expect(signals.wpm).toBe(0);
    expect(signals.fillersPerMin).toBe(0);
    expect(signals.avgConfidence).toBe(0.5);
    expect(Object.values(signals).some((value) => typeof value === 'number' && !Number.isFinite(value)))
      .toBe(false);
  });

  it('counts filler phrases at word boundaries and pauses over two seconds', () => {
    const words: WordTiming[] = [
      { text: 'Like', start: 0, end: 0.3, conf: 0.9 },
      { text: 'you', start: 0.4, end: 0.5, conf: 0.8 },
      { text: 'know', start: 0.5, end: 0.7, conf: 0.8 },
      { text: 'likely', start: 3.1, end: 3.5, conf: 0.7 },
      { text: 'basically', start: 3.6, end: 4, conf: 0.9 },
    ];
    const signals = computeDeliverySignals(words, 4_000);
    expect(signals.fillerMap.like).toBe(1);
    expect(signals.fillerMap['you know']).toBe(1);
    expect(signals.fillerMap.basically).toBe(1);
    expect(signals.longPauses).toBe(1);
    expect(signals.avgConfidence).toBeCloseTo(0.82);
  });
});

describe('content and final scoring', () => {
  it('Porter-stems common inflections', () => {
    expect(porterStem('running')).toBe('run');
    expect(porterStem('relational')).toBe('relat');
    expect(porterStem('polymorphisms')).toBe('polymorph');
  });

  it('scores a grounded model answer above an unrelated answer', () => {
    const answer = 'Polymorphism lets one interface support different implementations. For example, a payment interface can select a card implementation. Its purpose is to let callers use a common operation.';
    const modelSignals = scoreContent(answer, question.expectedKeywords, [chunk]);
    const randomSignals = scoreContent(
      'The weather was sunny and I enjoyed a long walk by the river.',
      question.expectedKeywords,
      [chunk],
    );
    const timings: WordTiming[] = answer.split(/\s+/).map((text, index) => ({
      text,
      start: index * 0.45,
      end: (index + 1) * 0.45,
      conf: 0.95,
    }));
    const modelScore = scoreFinal(
      modelSignals,
      computeDeliverySignals(timings, timings.length * 450),
      question.type,
    );
    const randomScore = scoreFinal(
      randomSignals,
      computeDeliverySignals([{ text: 'Unrelated', start: 0, end: 0.3, conf: 0.7 }], 300),
      question.type,
    );

    expect(modelScore.final).toBeGreaterThan(70);
    expect(randomScore.final).toBeLessThan(45);
    expect(modelScore.signals.c.keywordCoverage).toBe(100);
    expect(scoreFinal(modelSignals, computeDeliverySignals(timings, 10_000), question.type))
      .toEqual(scoreFinal(modelSignals, computeDeliverySignals(timings, 10_000), question.type));
  });

  it('uses STAR coverage for HR scoring and keeps text-mode delivery neutral', () => {
    const starAnswer = 'During a customer migration, my task was to protect availability. I implemented staged rollouts and monitoring. As a result, we reduced failed requests.';
    const star = scoreStar(starAnswer, [chunk], chunk.embedding);
    expect(star.situation && star.task && star.action && star.result).toBe(true);
    expect(star.score).toBeGreaterThan(80);

    const content = scoreContent(starAnswer, question.expectedKeywords, [chunk]);
    const delivery = computeDeliverySignals([], 0);
    const neutral = scoreFinal(content, delivery, 'hr', { neutralDelivery: true });
    expect(neutral.delivery).toBe(50);
    expect(scoreDeliveryComponents(delivery, 'hr').clarityScore).toBe(50);
  });
});

describe('coaching templates', () => {
  it('reports strengths, missed terms, answer structure, and drills', async () => {
    const answer = 'Polymorphism uses an interface for multiple implementations. For example, a payment method can have card and wallet implementations. It helps callers stay independent.';
    const content = scoreContent(answer, question.expectedKeywords, [chunk]);
    const delivery = computeDeliverySignals(
      answer.split(/\s+/).map((text, index) => ({ text, start: index * 0.4, end: (index + 1) * 0.4 })),
      20_000,
    );
    const score = scoreFinal(content, delivery, question.type);
    const coaching = await buildCoaching({ answer, question, score, chunks: [chunk] });
    expect(coaching.missedKeywords).toEqual([]);
    expect(coaching.wentWell.length).toBeGreaterThan(0);
    expect(coaching.sayItBetter).toContain('Polymorphism is');
    expect(coaching.drills).toHaveLength(3);
  });

  it('falls back to template coaching after the optional rewriter times out', async () => {
    vi.useFakeTimers();
    const score = scoreFinal(
      scoreContent('short answer', question.expectedKeywords, [chunk]),
      computeDeliverySignals([], 0),
      question.type,
    );
    const pending = buildCoaching({
      answer: 'short answer',
      question,
      score,
      chunks: [chunk],
    }, { rewriter: () => new Promise<never>(() => undefined), timeoutMs: 3_000 });
    await vi.advanceTimersByTimeAsync(3_000);
    await expect(pending).resolves.toMatchObject({
      drills: expect.any(Array),
      missedKeywords: expect.arrayContaining(['polymorphism']),
    });
    vi.useRealTimers();
  });
});
