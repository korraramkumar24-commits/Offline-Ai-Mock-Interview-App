import type { BackendApi } from '../contracts';
import { AuthService } from './auth/AuthService';
import { AuthRepo } from './core/AuthRepo';
import { ConnectivityMonitor } from './core/connectivity';
import { PackService } from './core/PackService';
import { SettingsRepo } from './core/SettingsRepo';
import { SettingsService } from './core/SettingsService';
import { ChatRepo } from './core/ChatRepo';
import { NoteRepo } from './core/NoteRepo';
import { SessionRepo } from './core/SessionRepo';
import { AnswerRepo } from './core/AnswerRepo';
import { ProgressRepo } from './core/ProgressRepo';
import { CodeRepo } from './code/CodeRepo';
import { CodeService } from './code/CodeService';
import { HistoryService } from './history/HistoryService';
import { HistoryRepo } from './history/HistoryRepo';
import { ProgressService } from './progress/ProgressService';
import { ResumeService } from './resume/ResumeService';
import { ResumeRepo } from './resume/ResumeRepo';
import { createMockBackend } from './mock/mockBackend';
import { VoiceService } from './voice/voice';
import { NotesService } from './nlp/NotesService';
import { ChatService } from './chat/ChatService';
import { InterviewService } from './interview/InterviewService';
import { InterviewOrchestrator } from './interview/orchestrator';
import { ReportService } from './report/ReportService';

export function createRealBackend(): BackendApi {
  const backend = createMockBackend();
  const authRepo = new AuthRepo();
  const settingsRepo = new SettingsRepo();
  const auth = new AuthService(authRepo, backend.events);
  const settings = new SettingsService(settingsRepo, auth);
  const notesRepo = new NoteRepo();
  const sessionsRepo = new SessionRepo();
  const answersRepo = new AnswerRepo();
  const progressRepo = new ProgressRepo();
  const codeRepo = new CodeRepo();
  const resumeRepo = new ResumeRepo();
  const resume = new ResumeService(backend.events, resumeRepo, notesRepo);
  const voice = new VoiceService(backend.events, {
    loadVoiceSettings: () => settingsRepo.get(),
  });
  const orchestrator = new InterviewOrchestrator(
    backend.events,
    voice,
    sessionsRepo,
    answersRepo,
    notesRepo,
    progressRepo,
    {
      getDisplayName: () => auth.current()?.displayName ?? 'there',
      getSilenceMs: async () => (await settingsRepo.get()).silenceMs,
    },
  );

  backend.auth = auth;
  backend.settings = settings;
  backend.packs = new PackService(undefined, backend.events);
  backend.notes = new NotesService(backend.events, notesRepo);
  backend.chat = new ChatService(backend.events, new ChatRepo(), notesRepo);
  backend.resume = resume;
  backend.code = new CodeService(backend.events, settings, codeRepo, sessionsRepo, progressRepo);
  backend.history = new HistoryService(
    backend.events,
    sessionsRepo,
    answersRepo,
    new HistoryRepo(),
  );
  backend.progress = new ProgressService(
    progressRepo,
    sessionsRepo,
    answersRepo,
    codeRepo,
    resumeRepo,
  );
  backend.report = new ReportService(
    backend.history,
    backend.progress,
    resume,
    sessionsRepo,
    codeRepo,
  );
  backend.interview = new InterviewService(
    backend.interview,
    backend.events,
    notesRepo,
    sessionsRepo,
    { resumeApi: resume, orchestrator },
  );
  backend.voice = voice;

  const connectivity = new ConnectivityMonitor(
    async () => {
      if (!auth.isUnlocked()) return undefined;
      return (await settingsRepo.get()).runnerUrl;
    },
    backend.events,
  );
  connectivity.start();

  return backend;
}
