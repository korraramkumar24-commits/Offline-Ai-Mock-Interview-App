import {
  AppError,
  type AnswerRecord,
  type Coaching,
  type ID,
  type InterviewApi,
  type Question,
  type ScoreBreakdown,
  type SessionSummary,
  type VoiceApi,
  type WordTiming,
} from '../../contracts';
import type { EventBus } from '../../contracts/events';
import { AnswerRepo } from '../core/AnswerRepo';
import { ProgressRepo } from '../core/ProgressRepo';
import { SessionRepo, type InterviewSessionRow } from '../core/SessionRepo';
import { NoteRepo, type DecryptedChunk } from '../core/NoteRepo';
import { computeDeliverySignals } from '../scoring/delivery';
import { buildCoaching } from '../scoring/coaching';
import { scoreContent } from '../scoring/content';
import { scoreFinal } from '../scoring/final';
import { scoreStar } from '../scoring/star';
import { embedTexts } from '../nlp/embeddings';
import { retrieveChunks } from '../nlp/retrieval';
import { correctTranscriptTerms } from '../nlp/corrector';
import { recognizeVoiceCommand, type VoiceCommand } from '../voice/commands';
import { buildHint, type HintLevel } from './hints';
import { chooseFollowup } from './followup';
import {
  loadInterviewPromptBank,
  takeInterviewPhrase,
  type InterviewStyle,
  type PromptBank,
  type PromptKind,
} from './promptBank';

export type OrchestratorState =
  | 'WARMUP'
  | 'ASK'
  | 'LISTEN'
  | 'THINKING'
  | 'REACT'
  | 'FOLLOWUP'
  | 'HINT'
  | 'NEXT'
  | 'WRAPUP'
  | 'PAUSED';

interface OrchestratorOptions {
  getDisplayName?: () => string;
  getSilenceMs?: () => Promise<number>;
  loadPromptBank?: () => Promise<PromptBank>;
  now?: () => number;
  id?: () => string;
  rewordCoaching?: (coaching: Coaching) => Promise<Partial<Coaching>>;
}

interface PendingRetry {
  answerId: ID;
  resolve: (answer: AnswerRecord) => void;
  reject: (error: Error) => void;
}

const publicState: Record<OrchestratorState, 'idle' | 'speaking' | 'listening' | 'scoring' | 'done'> = {
  WARMUP: 'speaking',
  ASK: 'speaking',
  LISTEN: 'listening',
  THINKING: 'scoring',
  REACT: 'scoring',
  FOLLOWUP: 'speaking',
  HINT: 'speaking',
  NEXT: 'idle',
  WRAPUP: 'done',
  PAUSED: 'idle',
};

function isAppError(error: unknown): error is AppError {
  return error instanceof AppError;
}

function average(values: readonly number[]): number {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
}

function summaryFromRow(row: InterviewSessionRow): SessionSummary {
  return {
    id: row.id,
    startedAt: row.startedAt,
    ...(row.endedAt ? { endedAt: row.endedAt } : {}),
    mode: row.mode,
    totalScore: row.totalScore,
    contentAvg: row.contentAvg,
    deliveryAvg: row.deliveryAvg,
    questionCount: row.questionCount,
    status: row.status,
  };
}

function followupRoot(question: Question): string | undefined {
  if (!question.id.startsWith('followup|')) return undefined;
  const [, , encodedRoot] = question.id.split('|');
  return encodedRoot ? decodeURIComponent(encodedRoot) : undefined;
}

function followupCount(questions: readonly Question[], sessionId: ID, rootId: ID): number {
  const prefix = `followup|${encodeURIComponent(sessionId)}|${encodeURIComponent(rootId)}|`;
  return questions.filter((question) => question.id.startsWith(prefix)).length;
}

function followupParent(question: Question): ID | undefined {
  if (!question.id.startsWith('followup|')) return undefined;
  const segments = question.id.split('|');
  return segments[4] ? decodeURIComponent(segments[4]) : undefined;
}

export class InterviewOrchestrator implements Omit<InterviewApi, 'plan'> {
  private readonly events: EventBus;
  private readonly voice: VoiceApi;
  private readonly sessions: SessionRepo;
  private readonly answers: AnswerRepo;
  private readonly notes: NoteRepo;
  private readonly progress: ProgressRepo;
  private readonly options: OrchestratorOptions;
  private readonly usedPhrases = new Map<ID, Set<string>>();
  private session: InterviewSessionRow | null = null;
  private questions: Question[] = [];
  private index = -1;
  private question: Question | null = null;
  private state: OrchestratorState = 'NEXT';
  private processingAnswer = false;
  private hintLevels = new Map<ID, HintLevel>();
  private retryPending: PendingRetry | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    events: EventBus,
    voice: VoiceApi,
    sessions = new SessionRepo(),
    answers = new AnswerRepo(),
    notes = new NoteRepo(),
    progress = new ProgressRepo(),
    options: OrchestratorOptions = {},
  ) {
    this.events = events;
    this.voice = voice;
    this.sessions = sessions;
    this.answers = answers;
    this.notes = notes;
    this.progress = progress;
    this.options = options;
    this.events.on('ANSWER_END', (payload) => {
      if (this.state !== 'LISTEN' || !this.session || this.processingAnswer) return;
      void this.handleAnswer(payload.transcript, payload.words, payload.audioMs)
        .catch((error: unknown) => this.emitFailure(error, 'Answer could not be processed'));
    });
    this.events.on('SPEECH_START', () => this.resetIdleTimer());
    this.events.on('PARTIAL_TRANSCRIPT', () => this.resetIdleTimer());
  }

  async start(sessionId: ID): Promise<void> {
    const row = await this.sessions.get(sessionId);
    if (row.status !== 'in_progress') {
      throw new AppError('VALIDATION', 'Only an in-progress interview can be started');
    }
    this.session = row;
    this.questions = await this.loadSessionQuestions(row);
    const answered = await this.answers.listForSession(sessionId);
    const completedQuestionIds = new Set(answered.map((answer) => answer.question.id));
    const nextIndex = this.questions.findIndex((question) => !completedQuestionIds.has(question.id));
    if (nextIndex < 0) {
      await this.finish(sessionId);
      return;
    }
    this.index = nextIndex;
    const usedPhrases = new Set(row.usedVariants ?? []);
    this.usedPhrases.set(sessionId, usedPhrases);
    const promptBank = await (this.options.loadPromptBank ?? loadInterviewPromptBank)();
    if (answered.length === 0) {
      this.transition('WARMUP');
      const greeting = takeInterviewPhrase(
        'greeting',
        row.config.style,
        promptBank,
        usedPhrases,
      )?.replaceAll('{name}', this.options.getDisplayName?.() ?? 'there');
      await this.persistUsedPhrases(usedPhrases);
      await this.voice.speak(greeting ?? 'Welcome. Let’s begin the interview.');
    }
    await this.askCurrent();
  }

  async submitText(sessionId: ID, text: string): Promise<void> {
    if (!this.session || this.session.id !== sessionId || this.state !== 'LISTEN') {
      throw new AppError('VALIDATION', 'The interview is not accepting an answer');
    }
    const transcript = text.trim();
    if (!transcript) throw new AppError('VALIDATION', 'Answer text cannot be empty');
    const words = transcript.match(/\S+/g) ?? [];
    const secondsPerWord = 60 / 130;
    const timings: WordTiming[] = words.map((word, index) => ({
      text: word,
      start: index * secondsPerWord,
      end: (index + 1) * secondsPerWord,
    }));
    await this.handleAnswer(transcript, timings, words.length * secondsPerWord * 1000, true);
  }

  command(sessionId: ID, command: VoiceCommand): void {
    if (!this.session || this.session.id !== sessionId) return;
    void this.executeCommand(command).catch((error: unknown) => {
      this.emitFailure(error, 'Interview command could not be completed');
    });
  }

  async retry(answerId: ID): Promise<AnswerRecord> {
    const previous = await this.answers.get(answerId);
    const row = await this.sessions.get(previous.sessionId);
    if (row.status !== 'in_progress') {
      throw new AppError('VALIDATION', 'A completed interview cannot be retried');
    }
    this.session = row;
    this.questions = await this.loadSessionQuestions(row);
    const questionIndex = this.questions.findIndex((question) => question.id === previous.question.id);
    if (questionIndex < 0) throw new AppError('NOT_FOUND', 'The original question is unavailable');
    this.index = questionIndex;
    this.question = this.questions[questionIndex];
    this.retryPending?.reject(new AppError('VALIDATION', 'A retry was replaced by a newer retry'));
    const retryPromise = new Promise<AnswerRecord>((resolve, reject) => {
      this.retryPending = { answerId, resolve, reject };
    });
    await this.askCurrent();
    return retryPromise;
  }

  async resumeUnfinished(): Promise<SessionSummary | null> {
    const row = await this.sessions.latestInProgress();
    return row ? summaryFromRow(row) : null;
  }

  async finish(sessionId: ID): Promise<SessionSummary> {
    const row = await this.sessions.get(sessionId);
    if (row.status === 'completed') return summaryFromRow(row);
    if (this.session?.id === sessionId) {
      this.clearIdleTimer();
      this.voice.stopListening();
      this.voice.stopSpeaking();
    }
    const allAnswers = await this.answers.listForSession(sessionId);
    const latestByQuestion = new Map<ID, AnswerRecord>();
    for (const answer of allAnswers) latestByQuestion.set(answer.question.id, answer);
    const counted = [...latestByQuestion.values()];
    const summary: SessionSummary = {
      id: row.id,
      startedAt: row.startedAt,
      endedAt: this.now(),
      mode: row.mode,
      totalScore: Math.round(average(counted.map((answer) => answer.score.final))),
      contentAvg: average(counted.map((answer) => answer.score.content)),
      deliveryAvg: average(counted.map((answer) => answer.score.delivery)),
      questionCount: row.questionCount,
      status: 'completed',
    };
    await this.progress.recordFinishedSession(counted, this.now());
    await this.sessions.update(sessionId, {
      ...summary,
      questionIds: row.questionIds,
      config: row.config,
      userId: row.userId,
    });
    this.session = { ...row, ...summary };
    this.transition('WRAPUP');
    this.events.emit('SESSION_DONE', { summary });
    this.session = null;
    this.question = null;
    return summary;
  }

  private async loadSessionQuestions(row: InterviewSessionRow): Promise<Question[]> {
    if (row.questionPlan?.length) return row.questionPlan.slice();
    const byId = new Map((await this.notes.listQuestions()).map((question) => [question.id, question]));
    const result = row.questionIds.map((id) => byId.get(id)).filter(
      (question): question is Question => Boolean(question),
    );
    if (!result.length) throw new AppError('NOT_FOUND', 'The planned questions are unavailable');
    return result;
  }

  private async askCurrent(): Promise<void> {
    if (!this.session || this.index < 0 || this.index >= this.questions.length) {
      if (this.session) await this.finish(this.session.id);
      return;
    }
    this.question = this.questions[this.index];
    this.transition('ASK');
    this.events.emit('QUESTION_SHOWN', { question: this.question, index: this.index });
    await this.voice.speak(this.question.text);
    await this.listen();
  }

  private async listen(): Promise<void> {
    if (!this.session) return;
    if (this.session.config.voice) {
      this.voice.setSilenceMs(await this.options.getSilenceMs?.() ?? 1800);
      await this.voice.startListening();
    }
    this.transition('LISTEN');
    this.resetIdleTimer();
  }

  private async handleAnswer(
    rawTranscript: string,
    words: WordTiming[],
    audioMs: number,
    textMode = false,
  ): Promise<void> {
    if (this.state !== 'LISTEN' || !this.session || !this.question || this.processingAnswer) return;
    this.processingAnswer = true;
    this.clearIdleTimer();
    if (this.session.config.voice) this.voice.stopListening();
    try {
      const voiceCommand = recognizeVoiceCommand(rawTranscript);
      if (voiceCommand) {
        await this.executeCommand(voiceCommand);
        return;
      }

      this.transition('THINKING');
      const corrected = correctTranscriptTerms(rawTranscript, this.question.expectedKeywords);
      const chunks = await this.getRelevantChunks(this.question, corrected);
      const answerVectors = await embedTexts([corrected], this.events);
      const delivery = computeDeliverySignals(words, audioMs);
      const content = scoreContent(
        corrected,
        this.question.expectedKeywords,
        chunks,
        answerVectors[0],
      );
      if (this.question.type === 'hr' || this.session.config.mode === 'hr') {
        content.completeness = scoreStar(corrected, chunks, answerVectors[0]).score;
      }
      const score: ScoreBreakdown = scoreFinal(
        content,
        delivery,
        this.question.type,
        { neutralDelivery: textMode },
      );
      const coaching = await buildCoaching({
        answer: corrected,
        question: this.question,
        score,
        chunks,
      }, this.options.rewordCoaching
        ? { rewriter: this.options.rewordCoaching }
        : {});
      const record: AnswerRecord = {
        id: this.options.id?.() ?? crypto.randomUUID(),
        sessionId: this.session.id,
        question: this.question,
        transcript: corrected,
        audioMs,
        score,
        coaching,
        ...(this.retryPending
          ? { followupOf: this.retryPending.answerId }
          : followupParent(this.question)
            ? { followupOf: followupParent(this.question) }
            : {}),
        createdAt: this.now(),
      };
      await this.answers.add(record);
      await this.updateRunningTotals(record);
      this.events.emit('SCORED', {
        answerId: record.id,
        score: record.score,
        coaching: record.coaching,
      });
      this.retryPending?.resolve(record);
      this.retryPending = null;
      await this.reactAndContinue(record, chunks);
    } finally {
      this.processingAnswer = false;
    }
  }

  private async updateRunningTotals(record: AnswerRecord): Promise<void> {
    if (!this.session) return;
    const answers = await this.answers.listForSession(this.session.id);
    const latest = new Map<ID, AnswerRecord>();
    for (const answer of answers) latest.set(answer.question.id, answer);
    latest.set(record.question.id, record);
    const values = [...latest.values()];
    await this.sessions.update(this.session.id, {
      totalScore: Math.round(average(values.map((answer) => answer.score.final))),
      contentAvg: average(values.map((answer) => answer.score.content)),
      deliveryAvg: average(values.map((answer) => answer.score.delivery)),
    });
    this.session = await this.sessions.get(this.session.id);
  }

  private async reactAndContinue(
    answer: AnswerRecord,
    chunks: readonly DecryptedChunk[],
  ): Promise<void> {
    if (!this.session) return;
    const bank = await (this.options.loadPromptBank ?? loadInterviewPromptBank)();
    this.transition('REACT');
    const used = this.usedPhrases.get(this.session.id) ?? new Set<string>();
    this.usedPhrases.set(this.session.id, used);
    const reactionKind: PromptKind = answer.score.final >= 75
      ? 'reaction-high'
      : answer.score.final < 40
        ? 'reaction-low'
        : 'reaction';
    const reaction = takeInterviewPhrase(reactionKind, this.session.config.style, bank, used)
      ?? 'Thank you for your response.';
    const transition = takeInterviewPhrase('transition', this.session.config.style, bank, used);
    await this.persistUsedPhrases(used);
    await this.voice.speak(reaction);
    if (transition) await this.voice.speak(transition);

    const baseId = followupRoot(answer.question) ?? answer.question.id;
    const baseQuestion = this.questions.find((item) => item.id === baseId) ?? answer.question;
    const alreadyPlanned = followupCount(this.questions, this.session.id, baseQuestion.id);
    const prompt = chooseFollowup({
      question: baseQuestion,
      answer: answer.transcript,
      score: answer.score,
      followupsUsed: alreadyPlanned,
      style: this.session.config.style as InterviewStyle,
    });
    if (prompt) {
      const depth = alreadyPlanned + 1;
      const nextQuestion: Question = {
        id: `followup|${encodeURIComponent(this.session.id)}|${encodeURIComponent(baseQuestion.id)}|${depth}|${encodeURIComponent(answer.id)}`,
        type: 'followup',
        text: prompt,
        expectedKeywords: baseQuestion.expectedKeywords,
        difficulty: baseQuestion.difficulty,
        source: 'template',
        topic: baseQuestion.topic,
        ...(baseQuestion.chunkId ? { chunkId: baseQuestion.chunkId } : {}),
      };
      this.questions.splice(this.index + 1, 0, nextQuestion);
      this.session.questionPlan = this.questions.slice();
      this.session.questionIds = this.questions.map((question) => question.id);
      this.session.questionCount = this.questions.length;
      await this.sessions.update(this.session.id, {
        questionPlan: this.session.questionPlan,
        questionIds: this.session.questionIds,
        questionCount: this.session.questionCount,
      });
      if (answer.score.final < 40) await this.emitHint(1, nextQuestion, chunks);
      this.index += 1;
      this.transition('FOLLOWUP');
      await this.askCurrent();
      return;
    }

    if (answer.score.final < 40) await this.emitHint(1, answer.question, chunks);
    this.index += 1;
    this.transition('NEXT');
    await this.askCurrent();
  }

  private async getRelevantChunks(
    question: Question,
    answer: string,
  ): Promise<DecryptedChunk[]> {
    const allChunks = await this.notes.listChunks();
    if (question.chunkId) {
      const direct = allChunks.find((chunk) => chunk.id === question.chunkId);
      if (direct) return [direct];
    }
    const searchable = allChunks.map((chunk) => chunk as DecryptedChunk & Record<string, unknown>);
    return retrieveChunks(`${question.text} ${answer}`, searchable, 3)
      .map((result) => result.chunk as unknown as DecryptedChunk);
  }

  private async executeCommand(command: VoiceCommand): Promise<void> {
    if (!this.session) return;
    switch (command) {
      case 'pause':
        this.clearIdleTimer();
        this.voice.stopListening();
        this.voice.stopSpeaking();
        this.transition('PAUSED');
        return;
      case 'resume':
        if (this.state !== 'PAUSED') return;
        await this.listen();
        return;
      case 'stop':
        await this.finish(this.session.id);
        return;
      case 'skip':
        this.clearIdleTimer();
        this.voice.stopListening();
        this.index += 1;
        this.transition('NEXT');
        await this.askCurrent();
        return;
      case 'repeat':
        if (this.index < 0) return;
        this.clearIdleTimer();
        this.voice.stopListening();
        await this.askCurrent();
        return;
      case 'hint': {
        const level = Math.min(3, (this.hintLevels.get(this.question?.id ?? '') ?? 0) + 1) as HintLevel;
        const chunks = this.question ? await this.getRelevantChunks(this.question, '') : [];
        if (this.question) await this.emitHint(level, this.question, chunks);
        await this.listen();
      }
    }
  }

  private async emitHint(
    level: HintLevel,
    question: Question,
    chunks: readonly DecryptedChunk[],
  ): Promise<void> {
    this.hintLevels.set(question.id, level);
    const text = buildHint(level, question, chunks[0]?.content ?? '');
    this.transition('HINT');
    this.events.emit('HINT_GIVEN', { level, text });
    await this.voice.speak(text);
  }

  private async persistUsedPhrases(used: Set<string>): Promise<void> {
    if (!this.session) return;
    this.session.usedVariants = [...used];
    await this.sessions.update(this.session.id, { usedVariants: this.session.usedVariants });
    this.session = await this.sessions.get(this.session.id);
  }

  private transition(next: OrchestratorState): void {
    if (!this.session || this.state === next) return;
    this.state = next;
    this.events.emit('INTERVIEW_STATE', {
      sessionId: this.session.id,
      state: publicState[next],
      index: Math.max(0, this.index),
      total: this.questions.length,
    });
  }

  private resetIdleTimer(): void {
    this.clearIdleTimer();
    if (!this.session?.config.voice || this.state !== 'LISTEN') return;
    this.idleTimer = setTimeout(() => {
      if (!this.question || this.state !== 'LISTEN') return;
      void this.emitHint(1, this.question, [])
        .then(() => this.listen())
        .catch((error: unknown) => this.emitFailure(error, 'Interview nudge could not be spoken'));
    }, 6_000);
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
  }

  private emitFailure(error: unknown, fallback: string): void {
    const failure = isAppError(error) ? error : new AppError('INTERNAL', fallback);
    this.events.emit('ERROR', { code: failure.code, message: failure.message });
    this.retryPending?.reject(failure);
    this.retryPending = null;
  }

  private now(): number {
    return this.options.now?.() ?? Date.now();
  }
}
