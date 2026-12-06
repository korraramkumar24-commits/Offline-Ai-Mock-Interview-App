import { AppError, type AnswerRecord, type HistoryApi, type ID, type SessionSummary } from '../../contracts';
import type { EventBus } from '../../contracts/events';
import { requireActiveSession } from '../core/crypto';
import { AnswerRepo } from '../core/AnswerRepo';
import { SessionRepo, type InterviewSessionRow } from '../core/SessionRepo';
import { HistoryRepo } from './HistoryRepo';
import { TranscriptIndex } from './TranscriptIndex';

type HistoryFilter = NonNullable<Parameters<HistoryApi['list']>[0]>;
type HistoryPage = NonNullable<Parameters<HistoryApi['list']>[1]>;

export class HistoryService implements HistoryApi {
  private readonly sessions: SessionRepo;
  private readonly answers: AnswerRepo;
  private readonly repository: HistoryRepo;
  private readonly index = new TranscriptIndex();
  private readonly removeLockListener: () => void;
  private rebuilding: Promise<void> | undefined;
  private rebuildingGeneration = -1;
  private indexGeneration = 0;

  constructor(
    events: EventBus,
    sessions = new SessionRepo(),
    answers = new AnswerRepo(),
    repository = new HistoryRepo(),
  ) {
    this.sessions = sessions;
    this.answers = answers;
    this.repository = repository;
    this.removeLockListener = events.on('LOCK_CHANGED', ({ locked }) => {
      if (locked) {
        this.indexGeneration += 1;
        this.rebuilding = undefined;
        this.index.clear();
      }
      else void this.rebuildIndex().catch((error: unknown) => {
        const failure = error instanceof AppError
          ? error
          : new AppError('INTERNAL', 'Transcript search index could not be built');
        events.emit('ERROR', { code: failure.code, message: failure.message });
      });
    });
  }

  async list(filter?: HistoryFilter, page?: HistoryPage): Promise<SessionSummary[]> {
    requireActiveSession();
    if (page && (
      !Number.isInteger(page.offset)
      || page.offset < 0
      || !Number.isInteger(page.limit)
      || page.limit < 1
      || page.limit > 500
    )) {
      throw new AppError('VALIDATION', 'History page must use a non-negative offset and a limit from 1 to 500');
    }
    const sessions = (await this.sessions.listAll())
      .filter((session) => matchesSummary(session, filter));
    let matchingIds: Set<string> | undefined;
    if (filter?.q?.trim()) {
      await this.ensureIndex();
      matchingIds = await this.index.search(filter.q);
    }
    const topic = filter?.topic?.trim().toLocaleLowerCase();
    const selected: SessionSummary[] = [];
    for (const session of sessions) {
      if (matchingIds && !matchingIds.has(session.id)) continue;
      if (topic && !((await this.answers.listForSession(session.id))
        .some((answer) => answer.question.topic.toLocaleLowerCase().includes(topic)))) continue;
      selected.push(toSummary(session));
    }
    const offset = page?.offset ?? 0;
    const limit = page?.limit ?? 50;
    return selected.slice(offset, offset + limit);
  }

  async detail(sessionId: ID): Promise<{ summary: SessionSummary; answers: AnswerRecord[] }> {
    const row = await this.sessions.get(sessionId);
    return {
      summary: toSummary(row),
      answers: await this.answers.listForSession(sessionId),
    };
  }

  async compare(a: ID, b: ID): Promise<{
    deltaTotal: number;
    byTopic: Record<string, number>;
    bySignal: Record<string, number>;
  }> {
    const [left, right] = await Promise.all([this.detail(a), this.detail(b)]);
    const leftTopics = averageByTopic(left.answers);
    const rightTopics = averageByTopic(right.answers);
    const byTopic: Record<string, number> = {};
    for (const topic of new Set([...leftTopics.keys(), ...rightTopics.keys()])) {
      byTopic[topic] = round((leftTopics.get(topic) ?? 0) - (rightTopics.get(topic) ?? 0));
    }
    const leftSignals = averageSignals(left.answers);
    const rightSignals = averageSignals(right.answers);
    const bySignal: Record<string, number> = {};
    for (const signal of Object.keys(leftSignals) as (keyof typeof leftSignals)[]) {
      bySignal[signal] = round(leftSignals[signal] - rightSignals[signal]);
    }
    return {
      deltaTotal: left.summary.totalScore - right.summary.totalScore,
      byTopic,
      bySignal,
    };
  }

  async exportCsv(sessionId?: ID): Promise<Blob> {
    const sessions = sessionId
      ? [await this.sessions.get(sessionId)]
      : await this.sessions.listAll();
    const lines = [
      ['session_id', 'started_at', 'ended_at', 'mode', 'score', 'topic', 'question', 'transcript', 'content', 'delivery', 'final'].map(csvCell).join(','),
    ];
    for (const session of sessions) {
      const answers = await this.answers.listForSession(session.id);
      if (!answers.length) {
        lines.push([
          session.id,
          session.startedAt,
          session.endedAt ?? '',
          session.mode,
          session.totalScore,
          '',
          '',
          '',
          '',
          '',
          '',
        ].map(csvCell).join(','));
      }
      for (const answer of answers) {
        lines.push([
          session.id,
          session.startedAt,
          session.endedAt ?? '',
          session.mode,
          session.totalScore,
          answer.question.topic,
          answer.question.text,
          answer.transcript,
          answer.score.content,
          answer.score.delivery,
          answer.score.final,
        ].map(csvCell).join(','));
      }
    }
    return new Blob([`${lines.join('\r\n')}\r\n`], { type: 'text/csv;charset=utf-8' });
  }

  async remove(sessionId: ID): Promise<void> {
    await this.repository.removeSession(sessionId);
    await removeSessionAudio(sessionId);
    this.index.clear();
    await this.rebuildIndex();
  }

  dispose(): void {
    this.removeLockListener();
    this.indexGeneration += 1;
    this.rebuilding = undefined;
    this.index.clear();
  }

  private ensureIndex(): Promise<void> {
    return this.rebuildingGeneration === this.indexGeneration
      ? this.rebuilding ?? this.rebuildIndex()
      : this.rebuildIndex();
  }

  private rebuildIndex(): Promise<void> {
    const generation = this.indexGeneration;
    if (this.rebuilding && this.rebuildingGeneration === generation) return this.rebuilding;
    const rebuilding = (async () => {
      const rows = await this.sessions.listAll();
      const documents = await Promise.all(rows.map(async (session) => {
        const answers = await this.answers.listForSession(session.id);
        return {
          sessionId: session.id,
          text: answers.map((answer) => answer.transcript).join('\n'),
        };
      }));
      if (generation !== this.indexGeneration) return;
      await this.index.build(documents);
    })().finally(() => {
      if (this.rebuilding === rebuilding) {
        this.rebuilding = undefined;
        this.rebuildingGeneration = -1;
      }
    });
    this.rebuilding = rebuilding;
    this.rebuildingGeneration = generation;
    return rebuilding;
  }
}

function matchesSummary(session: SessionSummary, filter?: HistoryFilter): boolean {
  if (!filter) return true;
  return (filter.from === undefined || session.startedAt >= filter.from)
    && (filter.to === undefined || session.startedAt <= filter.to)
    && (filter.mode === undefined || session.mode === filter.mode)
    && (filter.minScore === undefined || session.totalScore >= filter.minScore)
    && (filter.maxScore === undefined || session.totalScore <= filter.maxScore);
}

function toSummary(row: InterviewSessionRow): SessionSummary {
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

function averageByTopic(answers: readonly AnswerRecord[]): Map<string, number> {
  const groups = new Map<string, number[]>();
  for (const answer of answers) {
    const values = groups.get(answer.question.topic) ?? [];
    values.push(answer.score.final);
    groups.set(answer.question.topic, values);
  }
  return new Map([...groups].map(([topic, values]) => [topic, average(values)]));
}

function averageSignals(answers: readonly AnswerRecord[]): Record<string, number> {
  if (!answers.length) {
    return { content: 0, delivery: 0, pace: 0, fillersPerMin: 0, pauses: 0, clarity: 0, structure: 0 };
  }
  const signals = answers.map((answer) => ({
    content: answer.score.content,
    delivery: answer.score.delivery,
    pace: Math.max(0, 100 - Math.abs(answer.score.signals.d.wpm - 135) * 100 / 135),
    fillersPerMin: answer.score.signals.d.fillersPerMin,
    pauses: answer.score.signals.d.longPauses,
    clarity: answer.score.signals.d.avgConfidence * 100,
    structure: answer.score.signals.c.completeness,
  }));
  return Object.fromEntries(
    Object.keys(signals[0]).map((key) => [
      key,
      average(signals.map((signal) => signal[key as keyof typeof signal])),
    ]),
  );
}

function average(values: readonly number[]): number {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

function csvCell(value: unknown): string {
  const text = String(value ?? '');
  return `"${text.replaceAll('"', '""')}"`;
}

async function removeSessionAudio(sessionId: ID): Promise<void> {
  const storage = typeof navigator === 'undefined' ? undefined : navigator.storage;
  if (!storage?.getDirectory) return;
  try {
    const root = await storage.getDirectory();
    let audioRoot: FileSystemDirectoryHandle;
    try {
      const appRoot = await root.getDirectoryHandle('talkready');
      audioRoot = await appRoot.getDirectoryHandle('audio');
    } catch (error) {
      if (error instanceof DOMException && error.name === 'NotFoundError') return;
      throw error;
    }
    try {
      await audioRoot.removeEntry(sessionId, { recursive: true });
    } catch (error) {
      if (error instanceof DOMException && error.name === 'NotFoundError') return;
      throw error;
    }
  } catch {
    throw new AppError('INTERNAL', 'Session audio could not be removed from local storage');
  }
}
