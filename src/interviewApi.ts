import { questionBank } from '../runner-gateway/question-bank.mjs';
import { scoreAnswer } from '../runner-gateway/scoring.mjs';

const API_BASE_URL = 'http://localhost:8787';

export type InterviewRound = 'fresher' | 'hr' | 'technical' | 'behavioral';

export interface InterviewQuestion {
  id: string;
  round: InterviewRound;
  text: string;
  expectedKeywords: string[];
  sampleAnswer: string;
}

export interface InterviewStartResponse {
  sessionId: string;
  round: InterviewRound;
  question: string;
  questionData: InterviewQuestion;
}

export interface AnswerEvaluation {
  questionId: string;
  sessionId?: string;
  score: number;
  feedback: string;
  strengths: string[];
  improvements: string[];
  matchedKeywords: string[];
  missingKeywords: string[];
  metrics: {
    wordCount: number;
    keywordCoverage: number;
    confidenceWords: string[];
  };
}

const interviewRounds: InterviewRound[] = ['fresher', 'hr', 'technical', 'behavioral'];

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function isInterviewQuestion(value: unknown): value is InterviewQuestion {
  if (typeof value !== 'object' || value === null) return false;
  const question = value as Record<string, unknown>;
  return typeof question.id === 'string'
    && typeof question.round === 'string'
    && interviewRounds.includes(question.round as InterviewRound)
    && typeof question.text === 'string'
    && isStringArray(question.expectedKeywords)
    && typeof question.sampleAnswer === 'string'
    && question.sampleAnswer.trim().length > 0;
}

function isInterviewStartResponse(value: unknown): value is InterviewStartResponse {
  if (typeof value !== 'object' || value === null) return false;
  const result = value as Record<string, unknown>;
  return typeof result.sessionId === 'string'
    && typeof result.round === 'string'
    && interviewRounds.includes(result.round as InterviewRound)
    && typeof result.question === 'string'
    && isInterviewQuestion(result.questionData);
}

function addLocalSampleAnswer(value: unknown): unknown {
  if (typeof value !== 'object' || value === null) return value;
  const result = value as Record<string, unknown>;
  if (typeof result.questionData !== 'object' || result.questionData === null) return value;
  const questionData = result.questionData as Record<string, unknown>;
  if (typeof questionData.id !== 'string') return value;
  const localQuestion = questionBank.find((question) => question.id === questionData.id);
  if (!localQuestion || (typeof questionData.sampleAnswer === 'string' && questionData.sampleAnswer.trim())) {
    return value;
  }
  return {
    ...result,
    questionData: { ...questionData, sampleAnswer: localQuestion.sampleAnswer },
  };
}

function isAnswerEvaluation(value: unknown): value is AnswerEvaluation {
  if (typeof value !== 'object' || value === null) return false;
  const result = value as Record<string, unknown>;
  if (typeof result.metrics !== 'object' || result.metrics === null) return false;
  const metrics = result.metrics as Record<string, unknown>;
  return typeof result.questionId === 'string'
    && typeof result.score === 'number'
    && result.score >= 0
    && result.score <= 10
    && typeof result.feedback === 'string'
    && isStringArray(result.strengths)
    && isStringArray(result.improvements)
    && isStringArray(result.matchedKeywords)
    && isStringArray(result.missingKeywords)
    && typeof metrics.wordCount === 'number'
    && typeof metrics.keywordCoverage === 'number'
    && isStringArray(metrics.confidenceWords);
}

async function postJson(path: string, body: unknown, offlineFallback: () => unknown): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(`${API_BASE_URL}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch {
    return offlineFallback();
  }
  if (!response.ok) {
    let message = '';
    try {
      const body = await response.json() as { error?: { message?: unknown } };
      if (typeof body.error?.message === 'string') message = `: ${body.error.message}`;
    } catch {
      // Some unsuccessful responses have no JSON body.
    }
    throw new Error(`The interview backend returned an error (${response.status})${message}.`);
  }
  try {
    return await response.json() as unknown;
  } catch {
    throw new Error('The interview backend returned an invalid response.');
  }
}

export async function startInterview(round: InterviewRound): Promise<InterviewStartResponse> {
  const result = addLocalSampleAnswer(await postJson('/api/interview/start', { round }, () => {
    const questions = questionBank.filter((question) => question.round === round);
    const question = questions[Math.floor(Math.random() * questions.length)];
    if (!question) throw new Error(`No local interview questions are available for the ${round} round.`);
    const interview: InterviewStartResponse = {
      sessionId: crypto.randomUUID(),
      round,
      question: question.text,
      questionData: question,
    };
    return interview;
  }));
  if (!isInterviewStartResponse(result)) {
    throw new Error('The interview backend did not return a valid question.');
  }
  return result;
}

export async function submitAnswer(
  questionId: string,
  answer: string,
  sessionId?: string,
): Promise<AnswerEvaluation> {
  const response = await postJson('/api/interview/answer', { questionId, answer, sessionId }, () => {
    const question = questionBank.find((item) => item.id === questionId);
    if (!question) throw new Error('The local question bank does not contain this question.');
    const evaluation: AnswerEvaluation = {
      questionId,
      ...(sessionId ? { sessionId } : {}),
      ...scoreAnswer(question, answer),
    };
    return evaluation;
  });
  if (!isAnswerEvaluation(response)) {
    throw new Error('The interview backend did not return a valid score.');
  }
  return response;
}
