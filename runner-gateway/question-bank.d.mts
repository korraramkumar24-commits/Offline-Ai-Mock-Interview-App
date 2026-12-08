export type InterviewRound = 'fresher' | 'hr' | 'technical' | 'behavioral';

export interface InterviewQuestionData {
  id: string;
  round: InterviewRound;
  text: string;
  expectedKeywords: string[];
  sampleAnswer: string;
}

export const interviewRounds: readonly InterviewRound[];
export const questionBank: readonly InterviewQuestionData[];
