import { readFile } from 'node:fs/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HistoryApi, ProgressApi, ResumeApi, SessionSummary } from '../../src/contracts';
import { fixtureAnswer, fixtureQuestions, fixtureSession } from '../../src/backend/mock/fixtures';
import type { CodeRepo } from '../../src/backend/code/CodeRepo';
import type { SessionRepo } from '../../src/backend/core/SessionRepo';
import { ReportService } from '../../src/backend/report/ReportService';
import { buildSessionPdfDocument } from '../../src/backend/report/pdfReport';

const testAnswers = (count: number) => Array.from({ length: count }, (_, index) => ({
  ...fixtureAnswer,
  id: `report-answer-${index}`,
  question: {
    ...fixtureQuestions[index % fixtureQuestions.length],
    id: `report-question-${index}`,
    text: `Question ${index + 1}: ${fixtureQuestions[index % fixtureQuestions.length].text}`,
  },
  transcript: `A sample answer for question ${index + 1}.`,
  score: {
    ...fixtureAnswer.score,
    final: 80,
  },
}));

async function stubFontFetch(): Promise<void> {
  const font = await readFile(new URL('../../src/backend/report/fonts/NotoSans-Regular.ttf', import.meta.url));
  vi.stubGlobal('fetch', vi.fn(async () => new Response(font)));
}

function makeReportService() {
  const answers = testAnswers(10);
  const summary: SessionSummary = {
    ...fixtureSession,
    startedAt: 1_700_000_000_000,
    endedAt: 1_700_000_900_000,
    questionCount: 10,
    totalScore: 80,
    contentAvg: 82,
    deliveryAvg: 77,
    status: 'completed',
  };
  const history = {
    detail: async () => ({ summary, answers }),
    list: async () => [],
  } as unknown as HistoryApi;
  const progress = {
    dashboard: async () => ({
      trend: [{ t: summary.startedAt, score: 80 }],
      topicMastery: { TypeScript: 82 },
      radar: { knowledge: 82, clarity: 80, pace: 75, fillers: 90, structure: 78 },
      streakDays: 2,
      weakest: ['React'],
      todaysPlan: { dueCards: 1, suggestion: 'Practice one React example.' },
    }),
  } as unknown as ProgressApi;
  const resumes = {
    get: async () => ({ id: 'resume', atsScore: 70, issues: [] }),
    list: async () => [],
  } as unknown as ResumeApi;
  const sessions = {
    get: async () => ({ config: { resumeId: undefined } }),
  } as unknown as SessionRepo;
  const code = {
    listSummariesForSession: async () => [],
  } as unknown as CodeRepo;
  return new ReportService(history, progress, resumes, sessions, code);
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('ReportService', () => {
  it('builds a session PDF with the session summary and full transcript appendix', async () => {
    await stubFontFetch();
    const service = makeReportService();
    const blob = await service.buildSessionPdf('session-report');
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const content = new TextDecoder().decode(bytes);

    expect(blob.type).toBe('application/pdf');
    expect(content.startsWith('%PDF-')).toBe(true);
    expect((content.match(/\/Type\s*\/Page\b/g) ?? []).length).toBeGreaterThan(1);
    expect(bytes.byteLength).toBeGreaterThan(15_000);
  });

  it('builds a progress PDF without requiring prior sessions', async () => {
    await stubFontFetch();
    const blob = await makeReportService().buildProgressPdf();
    expect(blob.type).toBe('application/pdf');
    expect(blob.size).toBeGreaterThan(1_000);
  });

  it.each([5, 15, 50])('paginates a %i-question report', async (count) => {
    await stubFontFetch();
    const blob = await buildSessionPdfDocument({
      summary: { ...fixtureSession, questionCount: count, totalScore: 80 },
      answers: testAnswers(count),
      durationMs: 15 * 60_000,
      coding: [],
    });
    const content = new TextDecoder().decode(await blob.arrayBuffer());
    const pages = (content.match(/\/Type\s*\/Page\b/g) ?? []).length;
    expect(pages).toBeGreaterThan(count === 5 ? 1 : 2);
  });

  it('shares a PDF through the Web Share API when supported', async () => {
    const share = vi.fn(async () => undefined);
    vi.stubGlobal('navigator', {
      canShare: () => true,
      share,
    });
    const service = makeReportService();
    await service.save(new Blob(['pdf'], { type: 'application/pdf' }), 'TalkReady-report.pdf');
    expect(share).toHaveBeenCalledOnce();
  });

  it('rejects invalid filenames with VALIDATION', async () => {
    const service = makeReportService();
    await expect(service.save(new Blob(), '../report.pdf')).rejects.toMatchObject({ code: 'VALIDATION' });
  });
});
