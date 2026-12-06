import type { ChartConfiguration } from 'chart.js';
import type {
  AnswerRecord,
  ProgressApi,
  ResumeApi,
  SessionSummary,
} from '../../contracts';
import type { CodeAttemptSummary } from '../code/CodeRepo';
import appPackage from '../../../package.json';

const MARGIN = 40;
const FOOTER_TEXT = 'Generated offline by TalkReady';
const APP_VERSION = appPackage.version;
const notoSansUrl = new URL('./fonts/NotoSans-Regular.ttf', import.meta.url).href;
let notoSansBase64: string | undefined;

export interface SessionReportData {
  summary: SessionSummary;
  answers: AnswerRecord[];
  durationMs: number;
  previousScore?: number;
  coding: CodeAttemptSummary[];
  resume?: Awaited<ReturnType<ResumeApi['get']>>;
}

export interface ProgressReportData {
  dashboard: Awaited<ReturnType<ProgressApi['dashboard']>>;
  sessions: SessionSummary[];
  resumes: Awaited<ReturnType<ResumeApi['list']>>;
}

export async function buildSessionPdfDocument(data: SessionReportData): Promise<Blob> {
  const [{ jsPDF }, { default: autoTable }] = await Promise.all([
    import('jspdf'),
    import('jspdf-autotable'),
  ]);
  const doc = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'a4' });
  await installFont(doc);
  const pageWidth = doc.internal.pageSize.getWidth();
  const contentWidth = pageWidth - MARGIN * 2;
  const title = 'Interview session report';
  let y = MARGIN;

  doc.setFontSize(24);
  doc.text('TalkReady', MARGIN, y + 24);
  doc.setFontSize(14);
  doc.text(title, MARGIN, y + 48);
  y += 72;
  doc.setFontSize(10);
  doc.text(`Mode: ${data.summary.mode}`, MARGIN, y);
  doc.text(`Started: ${formatDate(data.summary.startedAt)}`, MARGIN, y + 16);
  doc.text(`Questions: ${data.answers.length} of ${data.summary.questionCount}`, MARGIN, y + 32);
  doc.text(`Duration: ${formatDuration(data.durationMs)}`, MARGIN, y + 48);
  doc.text(
    `Previous session: ${data.previousScore === undefined
      ? 'No earlier session'
      : `${formatScore(data.previousScore)} (${formatDelta(data.summary.totalScore - data.previousScore)})`}`,
    MARGIN,
    y + 64,
  );
  const ring = await createScoreRingPng(data.summary.totalScore);
  if (ring) doc.addImage(ring, 'PNG', pageWidth - MARGIN - 120, y - 8, 120, 120);
  else {
    doc.setDrawColor(31, 120, 92);
    doc.setLineWidth(8);
    doc.circle(pageWidth - MARGIN - 60, y + 46, 44, 'S');
    doc.setFontSize(18);
    doc.text(formatScore(data.summary.totalScore), pageWidth - MARGIN - 60, y + 52, { align: 'center' });
  }
  y += 96;

  y = sectionHeading(doc, 'Summary', y);
  y = paragraph(doc, `Final score: ${formatScore(data.summary.totalScore)}. Content: ${formatScore(data.summary.contentAvg)}. Delivery: ${formatScore(data.summary.deliveryAvg)}.`, y, contentWidth);
  y = paragraph(doc, `Completed ${data.answers.length} answers over ${formatDuration(data.durationMs)}.`, y + 2, contentWidth);

  y = sectionHeading(doc, 'Performance charts', y + 12);
  const [barChart, radarChart] = await Promise.all([
    createChartPng(data.answers, 'bar'),
    createChartPng(data.answers, 'radar'),
  ]);
  if (barChart) {
    y = fitSpace(doc, y, 190);
    doc.addImage(barChart, 'PNG', MARGIN, y, contentWidth, 155);
    y += 165;
  }
  if (radarChart) {
    y = fitSpace(doc, y, 190);
    doc.addImage(radarChart, 'PNG', MARGIN, y, contentWidth, 155);
    y += 165;
  }

  y = sectionHeading(doc, 'Question-by-question scores', y + 8);
  autoTable(doc, {
    startY: y,
    margin: { left: MARGIN, right: MARGIN },
    head: [['Question', 'Topic', 'Content', 'Delivery', 'Final']],
    body: data.answers.map((answer) => [
      answer.question.text,
      answer.question.topic,
      formatScore(answer.score.content),
      formatScore(answer.score.delivery),
      formatScore(answer.score.final),
    ]),
    theme: 'grid',
    styles: { font: 'NotoSans', fontSize: 8, cellPadding: 5, overflow: 'linebreak' },
    headStyles: { fillColor: [34, 89, 107] },
    columnStyles: { 0: { cellWidth: 250 }, 1: { cellWidth: 85 } },
  });
  y = getTableY(doc) + 18;

  y = sectionHeading(doc, 'Delivery analysis', y);
  const delivery = averageDelivery(data.answers);
  y = paragraph(doc, `Average pace: ${Math.round(delivery.wpm)} WPM. Fillers: ${formatScore(delivery.fillersPerMin)} per minute. Long pauses: ${delivery.longPauses}. Average confidence: ${Math.round(delivery.confidence * 100)}%.`, y, contentWidth);
  const fillers = topFillers(data.answers);
  y = paragraph(doc, `Filler histogram: ${fillers.length ? fillers.map(([word, count]) => `${word}: ${count}`).join(' | ') : 'No filler words recorded.'}`, y + 2, contentWidth);

  if (data.coding.length) {
    y = sectionHeading(doc, 'Coding practice', y + 12);
    autoTable(doc, {
      startY: y,
      margin: { left: MARGIN, right: MARGIN },
      head: [['Language', 'Date', 'Tests passed', 'Score', 'Runner']],
      body: data.coding.map((attempt) => [
        attempt.language,
        formatDate(attempt.createdAt),
        `${attempt.result_json.passed}/${attempt.result_json.total}`,
        formatScore(attempt.result_json.score),
        attempt.offline ? 'Offline' : 'Gateway',
      ]),
      theme: 'grid',
      styles: { font: 'NotoSans', fontSize: 8 },
      headStyles: { fillColor: [34, 89, 107] },
    });
    y = getTableY(doc) + 18;
  }

  if (data.resume) {
    y = sectionHeading(doc, 'Resume analysis', y + 12);
    y = paragraph(doc, `ATS score: ${formatScore(data.resume.atsScore)}. Top fixes:`, y, contentWidth);
    const fixes = data.resume.issues.slice(0, 3);
    for (const issue of fixes) {
      y = bullet(doc, `${issue.message} Fix: ${issue.fix}`, y, contentWidth);
    }
    if (fixes.length === 0) y = paragraph(doc, 'No resume fixes were recorded.', y, contentWidth);
  }

  y = sectionHeading(doc, 'Coaching and next goal', y + 12);
  const improvements = data.answers.flatMap((answer) => answer.coaching.improve);
  for (const suggestion of unique(improvements).slice(0, 3)) {
    y = bullet(doc, suggestion, y, contentWidth);
  }
  if (!improvements.length) y = paragraph(doc, 'Keep practicing to build a personalized improvement plan.', y, contentWidth);
  y = paragraph(doc, 'Next goal: practice one focused answer on your weakest topic and include a concrete example.', y + 2, contentWidth);

  doc.addPage();
  y = MARGIN;
  y = sectionHeading(doc, 'Appendix: transcript', y);
  for (const [index, answer] of data.answers.entries()) {
    y = fitSpace(doc, y, 64);
    y = paragraph(doc, `Question ${index + 1}: ${answer.question.text}`, y, contentWidth);
    y = paragraph(doc, `Answer: ${answer.transcript || '(No transcript recorded)'}`, y + 3, contentWidth);
    y = paragraph(doc, `Score ${formatScore(answer.score.final)} | WPM ${Math.round(answer.score.signals.d.wpm)} | Fillers/min ${formatScore(answer.score.signals.d.fillersPerMin)} | Long pauses ${answer.score.signals.d.longPauses}`, y + 3, contentWidth);
    y += 12;
  }
  y = fitSpace(doc, y, 110);
  y = sectionHeading(doc, 'Scoring formulas and weights', y);
  y = paragraph(doc, 'Content = 0.50 × keyword coverage + 0.30 × semantic similarity + 0.20 × completeness (STAR replaces completeness for HR questions).', y, contentWidth);
  y = paragraph(doc, 'Delivery = 0.30 × pace + 0.30 × filler control + 0.20 × pause control + 0.10 × answer length + 0.10 × clarity.', y, contentWidth);
  y = paragraph(doc, 'Final = round(0.60 × content + 0.40 × delivery). Pace target is 135 WPM; fillers are scored against 2–10 per minute; pauses are gaps longer than 2 seconds.', y, contentWidth);
  y = paragraph(doc, `App version: ${APP_VERSION}. ${FOOTER_TEXT}.`, y + 4, contentWidth);

  addFooters(doc);
  return doc.output('blob');
}

export async function buildProgressPdfDocument(data: ProgressReportData): Promise<Blob> {
  const [{ jsPDF }, { default: autoTable }] = await Promise.all([
    import('jspdf'),
    import('jspdf-autotable'),
  ]);
  const doc = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'a4' });
  await installFont(doc);
  const width = doc.internal.pageSize.getWidth() - MARGIN * 2;
  let y = MARGIN;
  doc.setFontSize(24);
  doc.text('TalkReady progress report', MARGIN, y + 24);
  y += 48;
  y = paragraph(doc, `Generated ${formatDate(Date.now())}. Current streak: ${data.dashboard.streakDays} days.`, y, width);
  y = sectionHeading(doc, 'Topic mastery', y + 12);
  autoTable(doc, {
    startY: y,
    margin: { left: MARGIN, right: MARGIN },
    head: [['Topic', 'Mastery']],
    body: Object.entries(data.dashboard.topicMastery).map(([topic, score]) => [topic, formatScore(score)]),
    theme: 'grid',
    styles: { font: 'NotoSans', fontSize: 9 },
    headStyles: { fillColor: [34, 89, 107] },
  });
  y = getTableY(doc) + 18;
  y = sectionHeading(doc, 'Session trend', y);
  const chart = await createProgressChartPng(data.sessions);
  if (chart) {
    y = fitSpace(doc, y, 200);
    doc.addImage(chart, 'PNG', MARGIN, y, width, 170);
    y += 180;
  }
  y = sectionHeading(doc, 'Recent sessions', y);
  autoTable(doc, {
    startY: y,
    margin: { left: MARGIN, right: MARGIN },
    head: [['Date', 'Mode', 'Score', 'Questions']],
    body: data.sessions.slice(-20).map((session) => [
      formatDate(session.startedAt),
      session.mode,
      formatScore(session.totalScore),
      String(session.questionCount),
    ]),
    theme: 'grid',
    styles: { font: 'NotoSans', fontSize: 8 },
    headStyles: { fillColor: [34, 89, 107] },
  });
  y = getTableY(doc) + 18;
  y = sectionHeading(doc, 'Resume score history', y);
  if (data.resumes.length) {
    for (const resume of data.resumes.slice(0, 20)) {
      y = bullet(doc, `${resume.fileName}: ${formatScore(resume.atsScore)} (${formatDate(resume.createdAt)})`, y, width);
    }
  } else {
    y = paragraph(doc, 'No resume analyses recorded.', y, width);
  }
  y = sectionHeading(doc, 'Weekly delivery and next steps', y + 12);
  y = paragraph(doc, `Radar — knowledge ${formatScore(data.dashboard.radar.knowledge)}, clarity ${formatScore(data.dashboard.radar.clarity)}, pace ${formatScore(data.dashboard.radar.pace)}, fillers ${formatScore(data.dashboard.radar.fillers)}, structure ${formatScore(data.dashboard.radar.structure)}.`, y, width);
  y = paragraph(doc, `Weakest topics: ${data.dashboard.weakest.join(', ') || 'None recorded'}. ${data.dashboard.todaysPlan.suggestion}`, y + 3, width);
  addFooters(doc);
  return doc.output('blob');
}

async function installFont(doc: import('jspdf').jsPDF): Promise<void> {
  if (!notoSansBase64) {
    const response = await fetch(notoSansUrl);
    if (!response.ok) throw new Error('Bundled Noto Sans font could not be loaded');
    const bytes = new Uint8Array(await response.arrayBuffer());
    let binary = '';
    for (let offset = 0; offset < bytes.length; offset += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
    }
    notoSansBase64 = btoa(binary);
  }
  doc.addFileToVFS('NotoSans-Regular.ttf', notoSansBase64);
  doc.addFont('NotoSans-Regular.ttf', 'NotoSans', 'normal');
  doc.setFont('NotoSans');
}

function sectionHeading(doc: import('jspdf').jsPDF, title: string, y: number): number {
  y = fitSpace(doc, y, 32);
  doc.setFontSize(13);
  doc.setTextColor(34, 89, 107);
  doc.text(title, MARGIN, y + 13);
  doc.setTextColor(20, 30, 36);
  doc.setFontSize(9);
  return y + 23;
}

function paragraph(
  doc: import('jspdf').jsPDF,
  text: string,
  y: number,
  width: number,
): number {
  const lines = doc.splitTextToSize(text, width);
  const lineHeight = 12;
  y = fitSpace(doc, y, lines.length * lineHeight + 4);
  doc.text(lines, MARGIN, y + lineHeight);
  doc.setFont('NotoSans', 'normal');
  return y + lines.length * lineHeight + 4;
}

function bullet(doc: import('jspdf').jsPDF, text: string, y: number, width: number): number {
  const lines = doc.splitTextToSize(`• ${text}`, width - 8);
  const lineHeight = 12;
  y = fitSpace(doc, y, lines.length * lineHeight + 2);
  doc.text(lines, MARGIN + 8, y + lineHeight);
  return y + lines.length * lineHeight + 2;
}

function fitSpace(doc: import('jspdf').jsPDF, y: number, required: number): number {
  const pageHeight = doc.internal.pageSize.getHeight();
  if (y + required <= pageHeight - MARGIN - 24) return y;
  doc.addPage();
  return MARGIN;
}

function getTableY(doc: import('jspdf').jsPDF): number {
  const lastTable = (doc as import('jspdf').jsPDF & { lastAutoTable?: { finalY: number } }).lastAutoTable;
  return lastTable?.finalY ?? MARGIN;
}

function addFooters(doc: import('jspdf').jsPDF): void {
  const pages = doc.getNumberOfPages();
  const width = doc.internal.pageSize.getWidth();
  const height = doc.internal.pageSize.getHeight();
  for (let page = 1; page <= pages; page += 1) {
    doc.setPage(page);
    doc.setFont('NotoSans', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(100);
    doc.text(FOOTER_TEXT, MARGIN, height - 18);
    doc.text(`Page ${page} of ${pages}`, width - MARGIN, height - 18, { align: 'right' });
  }
}

async function createScoreRingPng(score: number): Promise<string | undefined> {
  if (typeof document === 'undefined') return undefined;
  const canvas = document.createElement('canvas');
  canvas.width = 240;
  canvas.height = 240;
  const context = canvas.getContext('2d');
  if (!context) return undefined;
  context.lineWidth = 18;
  context.strokeStyle = '#dce6e8';
  context.beginPath();
  context.arc(120, 120, 86, 0, Math.PI * 2);
  context.stroke();
  context.strokeStyle = '#23785c';
  context.lineCap = 'round';
  context.beginPath();
  context.arc(120, 120, 86, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * clamp(score, 0, 100) / 100);
  context.stroke();
  context.fillStyle = '#14252a';
  context.font = 'bold 42px sans-serif';
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.fillText(String(Math.round(score)), 120, 120);
  return canvas.toDataURL('image/png');
}

async function createChartPng(
  answers: AnswerRecord[],
  type: 'bar' | 'radar',
): Promise<string | undefined> {
  if (typeof document === 'undefined') return undefined;
  const canvas = document.createElement('canvas');
  canvas.width = 900;
  canvas.height = 300;
  canvas.style.position = 'fixed';
  canvas.style.left = '-10000px';
  document.body.append(canvas);
  const { default: Chart } = await import('chart.js/auto');
  const labels = answers.map((_, index) => `Q${index + 1}`);
  try {
    if (type === 'bar') {
      const configuration = {
        type: 'bar',
        data: {
          labels,
          datasets: [
            { label: 'Content', data: answers.map((answer) => answer.score.content), backgroundColor: '#398a86' },
            { label: 'Delivery', data: answers.map((answer) => answer.score.delivery), backgroundColor: '#e7a54b' },
            { label: 'Final', data: answers.map((answer) => answer.score.final), backgroundColor: '#316b93' },
          ],
        },
        options: { animation: false, responsive: false, scales: { y: { min: 0, max: 100 } } },
      } satisfies ChartConfiguration<'bar', number[], string>;
      const chart = new Chart(canvas, configuration);
      chart.update('none');
      return canvas.toDataURL('image/png');
    }
    const configuration = {
      type: 'radar',
      data: {
        labels: ['Knowledge', 'Clarity', 'Pace', 'Filler control', 'Structure'],
        datasets: [{
          label: 'Average signals',
          data: averageRadar(answers),
          backgroundColor: 'rgba(57, 138, 134, 0.2)',
          borderColor: '#398a86',
          pointBackgroundColor: '#316b93',
        }],
      },
      options: { animation: false, responsive: false, scales: { r: { min: 0, max: 100 } } },
    } satisfies ChartConfiguration<'radar', number[], string>;
    const chart = new Chart(canvas, configuration);
    chart.update('none');
    return canvas.toDataURL('image/png');
  } finally {
    canvas.remove();
  }
}

async function createProgressChartPng(sessions: SessionSummary[]): Promise<string | undefined> {
  if (typeof document === 'undefined') return undefined;
  const canvas = document.createElement('canvas');
  canvas.width = 900;
  canvas.height = 300;
  canvas.style.position = 'fixed';
  canvas.style.left = '-10000px';
  document.body.append(canvas);
  const { default: Chart } = await import('chart.js/auto');
  try {
    const configuration = {
      type: 'line',
      data: {
        labels: sessions.map((session) => formatDate(session.startedAt)),
        datasets: [{
          label: 'Session score',
          data: sessions.map((session) => session.totalScore),
          borderColor: '#398a86',
          backgroundColor: 'rgba(57, 138, 134, 0.2)',
          fill: true,
          tension: 0.2,
        }],
      },
      options: { animation: false, responsive: false, scales: { y: { min: 0, max: 100 } } },
    } satisfies ChartConfiguration<'line', number[], string>;
    const chart = new Chart(canvas, configuration);
    chart.update('none');
    return canvas.toDataURL('image/png');
  } finally {
    canvas.remove();
  }
}

function averageDelivery(answers: AnswerRecord[]): { wpm: number; fillersPerMin: number; longPauses: number; confidence: number } {
  if (!answers.length) return { wpm: 0, fillersPerMin: 0, longPauses: 0, confidence: 0 };
  return {
    wpm: average(answers.map((answer) => answer.score.signals.d.wpm)),
    fillersPerMin: average(answers.map((answer) => answer.score.signals.d.fillersPerMin)),
    longPauses: answers.reduce((sum, answer) => sum + answer.score.signals.d.longPauses, 0),
    confidence: average(answers.map((answer) => answer.score.signals.d.avgConfidence)),
  };
}

function topFillers(answers: AnswerRecord[]): [string, number][] {
  const counts = new Map<string, number>();
  for (const answer of answers) {
    for (const [filler, count] of Object.entries(answer.score.signals.d.fillerMap)) {
      counts.set(filler, (counts.get(filler) ?? 0) + count);
    }
  }
  return [...counts].sort((left, right) => right[1] - left[1]).slice(0, 8);
}

function averageRadar(answers: AnswerRecord[]): number[] {
  if (!answers.length) return [0, 0, 0, 0, 0];
  return [
    average(answers.map((answer) => answer.score.signals.c.keywordCoverage)),
    average(answers.map((answer) => answer.score.signals.d.avgConfidence * 100)),
    average(answers.map((answer) => clamp(100 - Math.abs(answer.score.signals.d.wpm - 135) * 100 / 135, 0, 100))),
    average(answers.map((answer) => clamp((10 - answer.score.signals.d.fillersPerMin) / 8 * 100, 0, 100))),
    average(answers.map((answer) => answer.score.signals.c.completeness)),
  ];
}

function average(values: number[]): number {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
}

function unique(values: string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
}

function formatScore(value: number): string {
  return String(Math.round(clamp(value, 0, 100)));
}

function formatDelta(value: number): string {
  const rounded = Math.round(value);
  return `${rounded > 0 ? '+' : ''}${rounded}`;
}

function formatDate(timestamp: number): string {
  return new Date(timestamp).toLocaleDateString();
}

function formatDuration(milliseconds: number): string {
  const seconds = Math.max(0, Math.round(milliseconds / 1000));
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Number.isFinite(value) ? value : min));
}
