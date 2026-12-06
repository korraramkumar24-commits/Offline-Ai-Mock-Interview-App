import { AppError, type AnswerRecord, type ProgressApi, type SessionSummary } from '../../contracts';
import { AnswerRepo } from '../core/AnswerRepo';
import { CodeRepo } from '../code/CodeRepo';
import { ProgressRepo } from '../core/ProgressRepo';
import { SessionRepo } from '../core/SessionRepo';
import { ResumeRepo } from '../resume/ResumeRepo';
import { calculateProgressStats } from './stats';

export class ProgressService implements ProgressApi {
  private readonly progress: ProgressRepo;
  private readonly sessions: SessionRepo;
  private readonly answers: AnswerRepo;
  private readonly code: CodeRepo;
  private readonly resumes: ResumeRepo;

  constructor(
    progress = new ProgressRepo(),
    sessions = new SessionRepo(),
    answers = new AnswerRepo(),
    code = new CodeRepo(),
    resumes = new ResumeRepo(),
  ) {
    this.progress = progress;
    this.sessions = sessions;
    this.answers = answers;
    this.code = code;
    this.resumes = resumes;
  }

  async dashboard(): Promise<Awaited<ReturnType<ProgressApi['dashboard']>>> {
    const rows = await this.sessions.listAll();
    const summaries = rows.map(toSummary);
    const completed = rows.filter((row) => row.status === 'completed');
    const allAnswers = await Promise.all(completed.map((session) => this.answers.listForSession(session.id)));
    const flatAnswers = allAnswers.flat();
    const [masteryRows, dueCards, codingProgress, resumeRows] = await Promise.all([
      this.progress.mastery(),
      this.progress.dueCards(500),
      this.code.countOfflineSuccesses(),
      this.resumes.list(),
    ]);
    const topicMastery = Object.fromEntries(masteryRows.map((row) => [
      row.topic,
      clamp(typeof row.mastery === 'number' ? row.mastery : 0),
    ]));
    const weakest = Object.entries(topicMastery)
      .sort((left, right) => left[1] - right[1] || left[0].localeCompare(right[0]))
      .slice(0, 3)
      .map(([topic]) => topic);
    const stats = calculateProgressStats(
      summaries,
      flatAnswers,
      codingProgress,
      resumeRows.map((resume) => ({ t: resume.createdAt, score: resume.atsScore })),
    );
    const radar = makeRadar(flatAnswers);
    const suggestion = dueCards.length
      ? `Review ${dueCards.length} due card${dueCards.length === 1 ? '' : 's'}.`
      : weakest.length
        ? `Practice ${weakest[0]} with a short interview session.`
        : 'Complete a short interview session today.';
    return {
      trend: stats.trend,
      topicMastery,
      radar,
      streakDays: stats.streakDays,
      weakest,
      todaysPlan: { dueCards: dueCards.length, suggestion },
    };
  }

  dueCards(limit?: number): ReturnType<ProgressApi['dueCards']> {
    return this.progress.dueCards(limit);
  }

  reviewCard(cardId: string, score: number): Promise<void> {
    return this.progress.reviewCard(cardId, score);
  }

  badges(): ReturnType<ProgressApi['badges']> {
    return this.progress.badges();
  }
}

function toSummary(row: Awaited<ReturnType<SessionRepo['listAll']>>[number]): SessionSummary {
  return {
    id: row.id,
    startedAt: row.startedAt,
    ...(row.endedAt !== undefined ? { endedAt: row.endedAt } : {}),
    mode: row.mode,
    totalScore: row.totalScore,
    contentAvg: row.contentAvg,
    deliveryAvg: row.deliveryAvg,
    questionCount: row.questionCount,
    status: row.status,
  };
}

function makeRadar(answers: readonly AnswerRecord[]): Record<'knowledge' | 'clarity' | 'pace' | 'fillers' | 'structure', number> {
  if (!answers.length) {
    return { knowledge: 0, clarity: 0, pace: 0, fillers: 0, structure: 0 };
  }
  return {
    knowledge: mean(answers.map((answer) => answer.score.content)),
    clarity: mean(answers.map((answer) => answer.score.signals.d.avgConfidence * 100)),
    pace: mean(answers.map((answer) => Math.max(
      0,
      100 - Math.abs(answer.score.signals.d.wpm - 135) * 100 / 135,
    ))),
    fillers: mean(answers.map((answer) => Math.max(
      0,
      100 - answer.score.signals.d.fillersPerMin * 10,
    ))),
    structure: mean(answers.map((answer) => answer.score.signals.c.completeness)),
  };
}

function mean(values: readonly number[]): number {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
}

function clamp(value: number): number {
  if (!Number.isFinite(value)) throw new AppError('INTERNAL', 'Progress mastery value is invalid');
  return Math.max(0, Math.min(100, Math.round(value)));
}
