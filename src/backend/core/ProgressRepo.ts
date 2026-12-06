import { AppError, type AnswerRecord, type CodeResult, type ID, type Question } from '../../contracts';
import {
  getDecrypted,
  putEncrypted,
  requireActiveSession,
  type EncryptedRecord,
} from './crypto';
import { db, type OwnedRow, type TalkReadyDatabase, type UserRow } from './db';
import { progressBadges } from '../progress/badges';
import { scheduleReview } from '../progress/spacedRepetition';

export interface SrsCardRow extends OwnedRow {
  dueAt: number;
  topic: string;
  question: Question;
  answerId: ID;
  score: number;
  intervalDays: number;
  ease: number;
  repetitions: number;
  lapses: number;
  lastReviewedAt?: number;
}

export interface ProgressTopicRow {
  userId: ID;
  topic: string;
  mastery?: number;
  latestScore?: number;
  updatedAt?: number;
}

export class ProgressRepo {
  private readonly database: TalkReadyDatabase;

  constructor(database = db) {
    this.database = database;
  }

  async recordFinishedSession(
    answers: readonly AnswerRecord[],
    now = Date.now(),
  ): Promise<void> {
    const { userId } = requireActiveSession();
    const user = await this.database.users.get(userId);
    if (!user) throw new AppError('NOT_FOUND', 'Profile not found');
    const byTopic = new Map<string, AnswerRecord>();
    for (const answer of answers) byTopic.set(answer.question.topic, answer);
    const cards: OwnedRow[] = [];
    for (const answer of answers) {
      if (answer.score.final >= 60) continue;
      const card: SrsCardRow = {
        id: `srs:${answer.id}`,
        userId,
        dueAt: now + 24 * 60 * 60 * 1000,
        topic: answer.question.topic,
        question: answer.question,
        answerId: answer.id,
        score: answer.score.final,
        intervalDays: 1,
        ease: 2.5,
        repetitions: 0,
        lapses: 0,
      };
      cards.push(user.isGuest
        ? card
        : await putEncrypted<SrsCardRow, 'question'>(card, ['question']) as unknown as OwnedRow);
    }

    try {
      await this.database.transaction(
        'rw',
        this.database.progress,
        this.database.srsCards,
        this.database.badges,
        this.database.answers,
        this.database.sessions,
        async () => {
          for (const [topic, answer] of byTopic) {
            const previous = await this.database.progress.get([userId, topic]);
            const oldMastery = typeof previous?.mastery === 'number' ? previous.mastery : 50;
            await this.database.progress.put({
              ...(previous ?? {}),
              userId,
              topic,
              mastery: oldMastery * 0.7 + answer.score.content * 0.3,
              latestScore: answer.score.final,
              updatedAt: now,
            });
          }
          if (cards.length) await this.database.srsCards.bulkPut(cards);
        },
      );
      await this.awardEligibleBadges(answers, now);
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError('STORAGE_FULL', 'Interview progress could not be saved');
    }
  }

  async dueCards(limit = 50, now = Date.now()): Promise<{ id: ID; question: Question }[]> {
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
      throw new AppError('VALIDATION', 'Review card limit must be between 1 and 500');
    }
    const { userId } = requireActiveSession();
    const owner = await this.owner(userId);
    const rows = await this.database.srsCards.where('userId').equals(userId).toArray();
    const due = rows
      .filter((row) => typeof row.dueAt === 'number' && row.dueAt <= now)
      .sort((left, right) => Number(left.dueAt) - Number(right.dueAt))
      .slice(0, limit);
    const decoded = owner.isGuest
      ? due as unknown as SrsCardRow[]
      : await Promise.all(due.map((row) => getDecrypted<SrsCardRow, 'question'>(
        row as unknown as EncryptedRecord<SrsCardRow, 'question'>,
        ['question'],
      )));
    return decoded.map((card) => ({ id: card.id, question: card.question }));
  }

  async reviewCard(cardId: ID, score: number, now = Date.now()): Promise<void> {
    if (!Number.isFinite(score) || score < 0 || score > 100) {
      throw new AppError('VALIDATION', 'Review score must be between 0 and 100');
    }
    const { userId } = requireActiveSession();
    const owner = await this.owner(userId);
    const row = await this.database.srsCards.get(cardId);
    if (!row || row.userId !== userId) throw new AppError('NOT_FOUND', 'Review card was not found');
    const card = owner.isGuest
      ? row as unknown as SrsCardRow
      : await getDecrypted<SrsCardRow, 'question'>(
        row as unknown as EncryptedRecord<SrsCardRow, 'question'>,
        ['question'],
      );
    const schedule = scheduleReview(card, score, now);
    const next: SrsCardRow = {
      ...card,
      score,
      ...schedule,
    };
    const stored = owner.isGuest
      ? next
      : await putEncrypted<SrsCardRow, 'question'>(next, ['question']);
    await this.database.srsCards.put(stored as unknown as OwnedRow);
  }

  async mastery(): Promise<ProgressTopicRow[]> {
    const { userId } = requireActiveSession();
    const rows = await this.database.progress.where('userId').equals(userId).toArray();
    return rows.map((row) => ({
      userId: String(row.userId),
      topic: String(row.topic),
      ...(typeof row.mastery === 'number' ? { mastery: row.mastery } : {}),
      ...(typeof row.latestScore === 'number' ? { latestScore: row.latestScore } : {}),
      ...(typeof row.updatedAt === 'number' ? { updatedAt: row.updatedAt } : {}),
    }));
  }

  async badges(): Promise<{ key: string; label: string; awardedAt: number }[]> {
    const { userId } = requireActiveSession();
    const rows = await this.database.badges.where('userId').equals(userId).toArray();
    return rows.map((row) => ({
      key: String(row.badgeKey),
      label: String(row.label),
      awardedAt: Number(row.awardedAt),
    })).sort((left, right) => left.awardedAt - right.awardedAt);
  }

  async recordCodeAttempt(result: CodeResult, offline: boolean, now = Date.now()): Promise<void> {
    if (!offline || result.total === 0 || result.passed !== result.total) return;
    await this.putBadge(progressBadges.offlineCode.key, progressBadges.offlineCode.label, now);
  }

  private async owner(userId: ID): Promise<UserRow> {
    const row = await this.database.users.get(userId);
    if (!row) throw new AppError('NOT_FOUND', 'Profile not found');
    return row;
  }

  private async putBadge(badgeKey: string, label: string, awardedAt: number): Promise<void> {
    const { userId } = requireActiveSession();
    const existing = await this.database.badges.where('userId').equals(userId).toArray();
    if (existing.some((row) => row.badgeKey === badgeKey)) return;
    await this.database.badges.put({
      id: `${userId}:${badgeKey}`,
      userId,
      badgeKey,
      label,
      awardedAt,
    });
  }

  private async awardEligibleBadges(answers: readonly AnswerRecord[], now: number): Promise<void> {
    const { userId } = requireActiveSession();
    const [answerRows, sessionRows, badgeRows] = await Promise.all([
      this.database.answers.toCollection().toArray(),
      this.database.sessions.where('userId').equals(userId).toArray(),
      this.database.badges.where('userId').equals(userId).toArray(),
    ]);
    const userAnswers = answerRows.filter((row) => row.userId === userId);
    const badgeKeys = new Set(badgeRows.map((row) => String(row.badgeKey)));
    const latestFillerRate = answers.length
      ? Math.max(...answers.map((answer) => answer.score.signals.d.fillersPerMin))
      : Number.POSITIVE_INFINITY;
    const highScores = userAnswers.filter((row) => {
      const score = row.score as AnswerRecord['score'] | undefined;
      return typeof score?.final === 'number' && score.final > 80;
    }).length;
    const dayKeys = new Set(sessionRows
      .filter((row) => row.status === 'completed' || row.status === 'in_progress')
      .map((row) => localDayKey(Number(row.startedAt))));
    dayKeys.add(localDayKey(now));
    const streak = countCurrentStreak(dayKeys, now);
    const eligible = [
      [progressBadges.firstInterview.key, progressBadges.firstInterview.label, userAnswers.length > 0],
      [progressBadges.sevenDayStreak.key, progressBadges.sevenDayStreak.label, streak >= 7],
      [progressBadges.lowFillers.key, progressBadges.lowFillers.label, latestFillerRate < 3 && answers.length > 0],
      [progressBadges.highScores.key, progressBadges.highScores.label, highScores >= 3],
    ] as const;
    for (const [badgeKey, label, condition] of eligible) {
      if (!condition || badgeKeys.has(badgeKey)) continue;
      await this.database.badges.put({
        id: `${userId}:${badgeKey}`,
        userId,
        badgeKey,
        label,
        awardedAt: now,
      });
      badgeKeys.add(badgeKey);
    }
  }
}

function localDayKey(timestamp: number): string {
  const date = new Date(timestamp);
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

function countCurrentStreak(dayKeys: ReadonlySet<string>, now: number): number {
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  const todayKey = localDayKey(day.getTime());
  const yesterday = new Date(day);
  yesterday.setDate(yesterday.getDate() - 1);
  const firstKey = dayKeys.has(todayKey) ? todayKey : localDayKey(yesterday.getTime());
  if (!dayKeys.has(firstKey)) return 0;
  let count = 0;
  const cursor = firstKey === todayKey ? day : yesterday;
  while (dayKeys.has(localDayKey(cursor.getTime()))) {
    count += 1;
    cursor.setDate(cursor.getDate() - 1);
  }
  return count;
}
