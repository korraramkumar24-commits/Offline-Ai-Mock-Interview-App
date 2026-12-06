import type { AnswerRecord, SessionSummary } from '../../contracts';

export interface ProgressStats {
  trend: { t: number; score: number }[];
  weeklyDelivery: { week: number; pace: number; fillers: number; pauses: number; clarity: number }[];
  streakDays: number;
  codingProgress: number;
  resumeScoreHistory: { t: number; score: number }[];
}

export function calculateProgressStats(
  sessions: readonly SessionSummary[],
  answers: readonly AnswerRecord[],
  codingProgress: number,
  resumeScoreHistory: readonly { t: number; score: number }[],
  now = Date.now(),
): ProgressStats {
  const completed = sessions
    .filter((session) => session.status === 'completed')
    .sort((left, right) => left.startedAt - right.startedAt);
  const trend = completed.map((session, index) => {
    const window = completed.slice(Math.max(0, index - 9), index + 1);
    return {
      t: session.endedAt ?? session.startedAt,
      score: Math.round(window.reduce((sum, item) => sum + item.totalScore, 0) / window.length),
    };
  });
  const weekly = new Map<number, AnswerRecord[]>();
  const weekMs = 7 * 24 * 60 * 60 * 1000;
  for (const answer of answers) {
    const week = Math.floor((now - answer.createdAt) / weekMs);
    if (week < 0 || week > 7) continue;
    const current = weekly.get(week) ?? [];
    current.push(answer);
    weekly.set(week, current);
  }
  const weeklyDelivery = [...weekly].sort(([left], [right]) => left - right).map(([week, group]) => ({
    week,
    pace: average(group.map((answer) => Math.max(
      0,
      100 - Math.abs(answer.score.signals.d.wpm - 135) * 100 / 135,
    ))),
    fillers: average(group.map((answer) => answer.score.signals.d.fillersPerMin)),
    pauses: average(group.map((answer) => answer.score.signals.d.longPauses)),
    clarity: average(group.map((answer) => answer.score.signals.d.avgConfidence * 100)),
  }));
  const days = new Set(sessions
    .filter((session) => session.status === 'completed')
    .map((session) => localDayKey(session.endedAt ?? session.startedAt)));
  return {
    trend,
    weeklyDelivery,
    streakDays: currentStreak(days, now),
    codingProgress,
    resumeScoreHistory: [...resumeScoreHistory].sort((left, right) => left.t - right.t),
  };
}

export function currentStreak(days: ReadonlySet<string>, now: number): number {
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  const first = days.has(localDayKey(today.getTime()))
    ? today
    : days.has(localDayKey(yesterday.getTime()))
      ? yesterday
      : undefined;
  if (!first) return 0;
  const cursor = new Date(first);
  let streak = 0;
  while (days.has(localDayKey(cursor.getTime()))) {
    streak += 1;
    cursor.setDate(cursor.getDate() - 1);
  }
  return streak;
}

function localDayKey(timestamp: number): string {
  const date = new Date(timestamp);
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

function average(values: readonly number[]): number {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
}
