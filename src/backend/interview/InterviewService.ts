import {
  AppError,
  type InterviewApi,
  type Question,
  type ResumeApi,
  type SessionConfig,
} from '../../contracts';
import type { EventBus } from '../../contracts/events';
import { NoteRepo } from '../core/NoteRepo';
import { requireActiveSession } from '../core/crypto';
import { SessionRepo } from '../core/SessionRepo';
import { embedTexts } from '../nlp/embeddings';
import { extractKeywords } from '../nlp/keywords';
import { loadPhrasebank, type PhraseBank } from './phrasebank';
import { selectQuestions } from './selector';
import type { InterviewOrchestrator } from './orchestrator';

interface InterviewServiceOptions {
  loadPhrasebank?: () => Promise<PhraseBank>;
  resumeApi?: ResumeApi;
  orchestrator?: InterviewOrchestrator;
}

export class InterviewService implements InterviewApi {
  private readonly delegate: InterviewApi;
  private readonly notes: NoteRepo;
  private readonly sessions: SessionRepo;
  private readonly events: EventBus;
  private readonly options: InterviewServiceOptions;

  constructor(
    delegate: InterviewApi,
    events: EventBus,
    notes = new NoteRepo(),
    sessions = new SessionRepo(),
    options: InterviewServiceOptions = {},
  ) {
    this.delegate = delegate;
    this.events = events;
    this.notes = notes;
    this.sessions = sessions;
    this.options = options;
  }

  async plan(cfg: SessionConfig): Promise<{ sessionId: string; questions: Question[] }> {
    const { userId } = requireActiveSession();
    const noteSets = await this.notes.listNoteSets();
    if (cfg.noteSetId && !noteSets.some((noteSet) => noteSet.id === cfg.noteSetId)) {
      throw new AppError('NOT_FOUND', 'Selected note set was not found');
    }

    const baseQuestions = await this.notes.listQuestions(cfg.noteSetId);
    const recentSessionIds = new Set(await this.sessions.recentSessionIds(3));
    const weakTopics = await this.sessions.weakTopics();
    const dueTopics = await this.sessions.dueTopics();
    const questions: Question[] = baseQuestions
      .filter((question) => (
        !cfg.topics.length
        || cfg.topics.some((topic) => topic.toLocaleLowerCase() === question.topic.toLocaleLowerCase())
      ));

    const seeds: Question[] = [];
    if (cfg.resumeId) seeds.push(...await this.resumeSeeds(cfg.resumeId, userId));
    if (cfg.jdText?.trim()) seeds.push(...this.jdSeeds(cfg.jdText, userId));
    if (seeds.length) await this.notes.addQuestions(seeds);
    questions.push(...seeds);
    if (!questions.length) {
      throw new AppError('VALIDATION', 'Add notes or choose topics with available interview questions');
    }
    const rows = await this.notes.getQuestionRows();
    const lastAsked = new Map(rows.map((row) => [String(row.id), row.lastAskedSession]));
    const embeddings = await embedTexts(questions.map((question) => question.text), this.events);
    const candidates = questions.map((question, index) => ({
      ...question,
      embedding: embeddings[index],
      lastAskedSession: lastAsked.get(question.id),
    }));

    const phrasebank = await (this.options.loadPhrasebank ?? loadPhrasebank)();
    const usedVariants = new Set<string>();
    const selected = selectQuestions(candidates, {
      count: cfg.questionCount,
      selectedTopics: cfg.topics,
      weakTopics,
      dueTopics,
      recentSessionIds,
      phrasebank,
      usedVariants,
    });
    if (!selected.length) {
      throw new AppError('VALIDATION', 'No unused questions are available; import more notes or change the topics');
    }

    const sessionId = (await this.delegate.plan(cfg)).sessionId;
    try {
      const questionIds = selected.map((question) => question.id);
      await this.sessions.add({
        id: sessionId,
        userId,
        startedAt: Date.now(),
        mode: cfg.mode,
        status: 'in_progress',
        totalScore: 0,
        contentAvg: 0,
        deliveryAvg: 0,
        questionCount: selected.length,
        config: cfg,
        questionIds,
        questionPlan: selected,
      });
      await this.notes.markQuestionsAsked(questionIds, sessionId);
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError('STORAGE_FULL', 'Interview session could not be saved');
    }
    this.events.emit('INTERVIEW_STATE', {
      sessionId,
      state: 'idle',
      index: 0,
      total: selected.length,
    });
    return { sessionId, questions: selected };
  }

  start(sessionId: string): Promise<void> {
    return this.options.orchestrator?.start(sessionId) ?? this.delegate.start(sessionId);
  }

  submitText(sessionId: string, text: string): Promise<void> {
    return this.options.orchestrator?.submitText(sessionId, text)
      ?? this.delegate.submitText(sessionId, text);
  }

  command(
    sessionId: string,
    command: 'repeat' | 'hint' | 'skip' | 'pause' | 'resume' | 'stop',
  ): void {
    if (this.options.orchestrator) this.options.orchestrator.command(sessionId, command);
    else this.delegate.command(sessionId, command);
  }

  retry(answerId: string): Promise<Awaited<ReturnType<InterviewApi['retry']>>> {
    return this.options.orchestrator?.retry(answerId) ?? this.delegate.retry(answerId);
  }

  resumeUnfinished(): ReturnType<InterviewApi['resumeUnfinished']> {
    return this.options.orchestrator?.resumeUnfinished() ?? this.delegate.resumeUnfinished();
  }

  finish(sessionId: string): ReturnType<InterviewApi['finish']> {
    return this.options.orchestrator?.finish(sessionId) ?? this.delegate.finish(sessionId);
  }

  private async resumeSeeds(resumeId: string, userId: string): Promise<Question[]> {
    if (!this.options.resumeApi) {
      throw new AppError('NOT_FOUND', 'Resume analysis is unavailable');
    }
    const analysis = await this.options.resumeApi.get(resumeId);
    return analysis.skills.slice(0, 5).map((skill) => ({
      id: `resume:${userId}:${resumeId}:${skill.name.toLocaleLowerCase().replace(/\s+/g, '-')}`,
      type: 'resume',
      text: `Describe how you used ${skill.name} in a project and what result you achieved.`,
      expectedKeywords: [skill.name, skill.category],
      difficulty: 2,
      source: 'resume',
      topic: skill.category,
    }));
  }

  private jdSeeds(text: string, userId: string): Question[] {
    const terms = extractKeywords([{ content: text }], 8)[0]?.keywords ?? [];
    const distinct = [...new Set(terms)].filter((term) => term.length > 2);
    if (distinct.length < 2) return [];
    return distinct.slice(0, 5).map((term, index) => {
      const pairedTerm = distinct[(index + 1) % distinct.length];
      return {
        id: `jd:${userId}:${term}:${pairedTerm}`,
        type: 'interview_style',
        text: `How would your experience with ${term} help you address ${pairedTerm} in this role?`,
        expectedKeywords: [term, pairedTerm],
        difficulty: 2,
        source: 'jd',
        topic: 'Job Description',
      };
    });
  }
}
