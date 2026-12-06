import type { ContentSignals, DeliverySignals, QType, ScoreBreakdown } from '../../contracts';

export interface DeliveryComponentScores {
  paceScore: number;
  fillerScore: number;
  pauseScore: number;
  lengthScore: number;
  clarityScore: number;
}

const LENGTH_TARGETS: Readonly<Partial<Record<QType, readonly [number, number]>>> = {
  rapid_fire: [5, 20],
  definition: [15, 55],
  explain: [20, 65],
  fill_gap: [5, 25],
  example: [25, 75],
  why: [25, 75],
  compare: [35, 100],
  scenario: [40, 110],
  challenge: [35, 100],
  interview_style: [40, 120],
  followup: [20, 75],
  hr: [45, 150],
  resume: [40, 120],
  coding: [30, 120],
};

function clamp(value: number, min = 0, max = 100): number {
  return Math.min(max, Math.max(min, value));
}

function rangeScore(value: number, min: number, max: number, upperTail: number): number {
  if (value >= min && value <= max) return 100;
  if (value < min) return clamp(value / min * 100);
  return clamp((upperTail - value) / (upperTail - max) * 100);
}

export function paceScore(wpm: number): number {
  return clamp(100 - Math.abs(wpm - 135) * (100 / 135));
}

export function fillerScore(fillersPerMin: number): number {
  return clamp((10 - fillersPerMin) / 8 * 100);
}

export function pauseScore(longPauses: number, seconds: number): number {
  const pauseRate = seconds > 0 ? longPauses / (seconds / 60) : longPauses;
  return clamp((6 - pauseRate) / 5 * 100);
}

export function lengthScore(seconds: number, questionType: QType): number {
  const [minimum, maximum] = LENGTH_TARGETS[questionType] ?? [30, 90];
  return rangeScore(seconds, minimum, maximum, maximum * 2);
}

export function clarityScore(avgConfidence: number): number {
  return clamp(avgConfidence * 100);
}

export function scoreDeliveryComponents(
  signals: DeliverySignals,
  questionType: QType,
): DeliveryComponentScores {
  return {
    paceScore: paceScore(signals.wpm),
    fillerScore: fillerScore(signals.fillersPerMin),
    pauseScore: pauseScore(signals.longPauses, signals.seconds),
    lengthScore: lengthScore(signals.seconds, questionType),
    clarityScore: clarityScore(signals.avgConfidence),
  };
}

export function finalScore(
  content: ContentSignals,
  delivery: DeliverySignals,
  questionType: QType,
  options: { neutralDelivery?: boolean } = {},
): ScoreBreakdown {
  const deliveryComponents = scoreDeliveryComponents(delivery, questionType);
  const contentScore = clamp(
    content.keywordCoverage * 0.5 + content.semantic * 0.3 + content.completeness * 0.2,
  );
  const deliveryScore = options.neutralDelivery
    ? 50
    : deliveryComponents.paceScore * 0.3
      + deliveryComponents.fillerScore * 0.3
      + deliveryComponents.pauseScore * 0.2
      + deliveryComponents.lengthScore * 0.1
      + deliveryComponents.clarityScore * 0.1;
  return {
    content: contentScore,
    delivery: deliveryScore,
    final: Math.round(0.6 * contentScore + 0.4 * deliveryScore),
    signals: { c: content, d: delivery },
  };
}

export const scoreFinal = finalScore;
