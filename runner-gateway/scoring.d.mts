import type { InterviewQuestionData } from './question-bank.mjs';

export interface AnswerScore {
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

export function scoreAnswer(question: InterviewQuestionData, answer: string): AnswerScore;
