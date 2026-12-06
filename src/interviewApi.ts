const API_BASE_URL = 'http://localhost:8787';

export type InterviewRound = 'fresher' | 'hr' | 'technical' | 'behavioral';

export interface InterviewQuestion {
  id: string;
  round: InterviewRound;
  text: string;
  expectedKeywords: string[];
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
    && isStringArray(question.expectedKeywords);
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

async function postJson(path: string, body: unknown): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(`${API_BASE_URL}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch {
    throw new Error('Unable to connect to the interview backend at http://localhost:8787.');
  }
  if (!response.ok) {
    throw new Error(`The interview backend returned an error (${response.status}).`);
  }
  try {
    return await response.json() as unknown;
  } catch {
    throw new Error('The interview backend returned an invalid response.');
  }
}

export async function startInterview(round: InterviewRound): Promise<InterviewStartResponse> {
  const result = await postJson('/api/interview/start', { round });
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
  const result = await postJson('/api/interview/answer', { questionId, answer, sessionId });
  if (!isAnswerEvaluation(result)) {
    throw new Error('The interview backend did not return a valid score.');
  }
  return result;
}
