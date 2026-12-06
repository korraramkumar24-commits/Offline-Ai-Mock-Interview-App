import { AppError, type Question, type ResumeAnalysis, type ResumeApi } from '../../contracts';
import type { EventBus } from '../../contracts/events';
import { NoteRepo } from '../core/NoteRepo';
import { requireActiveSession } from '../core/crypto';
import { analyzeResume, loadSkillTaxonomy } from './analyze';
import { extractResumeText } from './extract';
import { parseResume } from './parse';
import { ResumeRepo } from './ResumeRepo';

export class ResumeService implements ResumeApi {
  private readonly repository: ResumeRepo;
  private readonly notes: NoteRepo;
  private readonly events: EventBus;
  private readonly now: () => number;

  constructor(
    events: EventBus,
    repository = new ResumeRepo(),
    notes = new NoteRepo(),
    now: () => number = Date.now,
  ) {
    this.events = events;
    this.repository = repository;
    this.notes = notes;
    this.now = now;
  }

  async analyze(file: File, roleTarget?: string, jdText?: string): Promise<ResumeAnalysis> {
    requireActiveSession();
    if (!file || !file.name || file.size === 0) {
      throw new AppError('VALIDATION', 'Choose a non-empty resume file');
    }
    const rawText = await extractResumeText(file);
    if (rawText.trim().length < 40) {
      throw new AppError('VALIDATION', 'The resume does not contain enough readable text');
    }
    const parsed = parseResume(rawText);
    const analysis = await analyzeResume(
      parsed,
      rawText,
      [roleTarget?.trim(), jdText?.trim()].filter(Boolean).join('\n'),
      this.events,
      await loadSkillTaxonomy(),
    );
    const id = crypto.randomUUID();
    const result = { ...analysis, id };
    const questions = seedResumeQuestions(
      id,
      requireActiveSession().userId,
      result,
      parsed,
    );
    await this.repository.add({
      id,
      fileName: file.name,
      atsScore: result.atsScore,
      createdAt: this.now(),
      raw_text: rawText,
      parsed_json: result,
    });
    try {
      await this.notes.addQuestions(questions);
    } catch (error) {
      await this.repository.remove(id);
      throw error;
    }
    return result;
  }

  list(): ReturnType<ResumeApi['list']> {
    return this.repository.list();
  }

  get(id: string): Promise<ResumeAnalysis> {
    return this.repository.get(id);
  }

  remove(id: string): Promise<void> {
    return this.repository.remove(id);
  }
}

function seedResumeQuestions(
  resumeId: string,
  userId: string,
  analysis: ResumeAnalysis,
  parsed: ReturnType<typeof parseResume>,
): Question[] {
  const questions: Question[] = [];
  const projects = (parsed.sections.projects ?? '').split(/\n+/).filter(Boolean).slice(0, 2);
  for (const [index, project] of projects.entries()) {
    const topic = project.slice(0, 64);
    const cues = ['role', 'challenge', 'decision', 'result'] as const;
    for (const cue of cues) {
      questions.push({
        id: `resume:${userId}:${resumeId}:project-${index}-${cue}`,
        type: 'resume',
        text: `Describe the ${cue} you had in this project and the outcome.`,
        expectedKeywords: [cue, topic.split(/\s+/)[0] || 'project'],
        difficulty: 2,
        source: 'resume',
        topic: 'Resume projects',
      });
    }
  }
  for (const [index, skill] of analysis.skills.slice(0, 5).entries()) {
    questions.push({
      id: `resume:${userId}:${resumeId}:skill-${index}`,
      type: 'resume',
      text: `How have you used ${skill.name}, and what result did it help you achieve?`,
      expectedKeywords: [skill.name, skill.category],
      difficulty: 2,
      source: 'resume',
      topic: skill.category,
    });
  }
  for (const [index, keyword] of analysis.missingKeywords.slice(0, 4).entries()) {
    questions.push({
      id: `resume:${userId}:${resumeId}:gap-${index}`,
      type: 'resume',
      text: `What experience do you have that relates to ${keyword}?`,
      expectedKeywords: [keyword, 'experience'],
      difficulty: 2,
      source: 'resume',
      topic: 'Job description gaps',
    });
  }
  return questions;
}
