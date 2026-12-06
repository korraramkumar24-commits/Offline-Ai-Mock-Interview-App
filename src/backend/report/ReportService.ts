import { AppError, type HistoryApi, type ID, type ProgressApi, type ReportApi } from '../../contracts';
import { CodeRepo } from '../code/CodeRepo';
import { SessionRepo } from '../core/SessionRepo';
import type { ResumeApi } from '../../contracts';
import {
  buildProgressPdfDocument,
  buildSessionPdfDocument,
  type SessionReportData,
} from './pdfReport';

export class ReportService implements ReportApi {
  private readonly history: HistoryApi;
  private readonly progress: ProgressApi;
  private readonly sessions: SessionRepo;
  private readonly code: CodeRepo;
  private readonly resumes: ResumeApi;

  constructor(
    history: HistoryApi,
    progress: ProgressApi,
    resumes: ResumeApi,
    sessions = new SessionRepo(),
    code = new CodeRepo(),
  ) {
    this.history = history;
    this.progress = progress;
    this.resumes = resumes;
    this.sessions = sessions;
    this.code = code;
  }

  async buildSessionPdf(sessionId: ID): Promise<Blob> {
    const details = await this.history.detail(sessionId);
    const session = await this.sessions.get(sessionId);
    const sessions = await this.history.list({ to: details.summary.startedAt - 1 }, { offset: 0, limit: 500 });
    const previous = sessions[0];
    const coding = await this.code.listSummariesForSession(sessionId);
    let resume: Awaited<ReturnType<ResumeApi['get']>> | undefined;
    if (session.config.resumeId) resume = await this.resumes.get(session.config.resumeId);

    const data: SessionReportData = {
      summary: details.summary,
      answers: details.answers,
      durationMs: Math.max(0, (details.summary.endedAt ?? details.summary.startedAt) - details.summary.startedAt),
      previousScore: previous?.totalScore,
      coding,
      resume,
    };
    try {
      return await buildSessionPdfDocument(data);
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError('INTERNAL', 'Interview report could not be generated');
    }
  }

  async buildProgressPdf(): Promise<Blob> {
    const [dashboard, sessions, resumes] = await Promise.all([
      this.progress.dashboard(),
      this.history.list(undefined, { offset: 0, limit: 50 }),
      this.resumes.list(),
    ]);
    try {
      return await buildProgressPdfDocument({
        dashboard,
        sessions: [...sessions].reverse(),
        resumes,
      });
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError('INTERNAL', 'Progress report could not be generated');
    }
  }

  async save(blob: Blob, filename: string): Promise<void> {
    if (!filename.trim() || /[\\/:*?"<>|]/.test(filename)) {
      throw new AppError('VALIDATION', 'Report filename is invalid');
    }
    if (typeof navigator === 'undefined') {
      throw new AppError('INTERNAL', 'Report saving is unavailable in this environment');
    }
    try {
      const { Capacitor } = await import('@capacitor/core');
      if (Capacitor.isNativePlatform()) {
        const [{ Directory, Filesystem }, { Share }] = await Promise.all([
          import('@capacitor/filesystem'),
          import('@capacitor/share'),
        ]);
        const uri = await Filesystem.writeFile({
          path: filename,
          data: await blobToBase64(blob),
          directory: Directory.Cache,
          recursive: true,
        });
        await Share.share({ title: filename, url: uri.uri, dialogTitle: 'Share TalkReady report' });
        return;
      }

      const file = new File([blob], filename, { type: 'application/pdf' });
      if (navigator.canShare?.({ files: [file] }) && navigator.share) {
        await navigator.share({ files: [file], title: filename });
        return;
      }

      const filePicker = (window as Window & {
        showSaveFilePicker?: (options: {
          suggestedName: string;
          types: { description: string; accept: Record<string, string[]> }[];
        }) => Promise<{ createWritable(): Promise<{ write(data: Blob): Promise<void>; close(): Promise<void> }> }>;
      }).showSaveFilePicker;
      if (filePicker) {
        try {
          const handle = await filePicker({
            suggestedName: filename,
            types: [{ description: 'PDF report', accept: { 'application/pdf': ['.pdf'] } }],
          });
          const writable = await handle.createWritable();
          await writable.write(blob);
          await writable.close();
          return;
        } catch (error) {
          if (error instanceof DOMException && error.name === 'AbortError') return;
          throw error;
        }
      }

      if (typeof document === 'undefined' || typeof URL.createObjectURL !== 'function') {
        throw new AppError('INTERNAL', 'Report downloading is unavailable in this environment');
      }
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = filename;
      anchor.hidden = true;
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError('INTERNAL', 'Report could not be saved or shared');
    }
  }
}

async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}
