import type {
  AnswerRecord,
  Problem,
  Question,
  ResumeAnalysis,
  SessionSummary,
  UserProfile,
} from '../../contracts';

export const fixtureUsers: UserProfile[] = [
  {
    id: 'user-demo',
    username: 'demo',
    displayName: 'Demo Candidate',
    createdAt: 1_700_000_000_000,
    isGuest: false,
  },
  {
    id: 'user-alex',
    username: 'alex',
    displayName: 'Alex Morgan',
    createdAt: 1_700_010_000_000,
    isGuest: false,
  },
  {
    id: 'user-sam',
    username: 'sam',
    displayName: 'Sam Rivera',
    createdAt: 1_700_020_000_000,
    isGuest: false,
  },
];

export const fixtureUser = fixtureUsers[0];

export const fixtureQuestions: Question[] = [
  {
    id: 'q-typescript',
    type: 'interview_style',
    text: 'Explain how TypeScript structural typing differs from nominal typing.',
    expectedKeywords: ['shape', 'assignable', 'compatibility'],
    difficulty: 2,
    source: 'template',
    topic: 'TypeScript',
  },
  {
    id: 'q-react-state',
    type: 'explain',
    text: 'How do you decide where state should live in a React application?',
    expectedKeywords: ['ownership', 'lifting state', 'context'],
    difficulty: 2,
    source: 'template',
    topic: 'React',
  },
  {
    id: 'q-hooks',
    type: 'why',
    text: 'Why must React hooks be called in a consistent order?',
    expectedKeywords: ['call order', 'state', 'render'],
    difficulty: 2,
    source: 'template',
    topic: 'React',
  },
  {
    id: 'q-http',
    type: 'compare',
    text: 'Compare HTTP caching with application-level caching.',
    expectedKeywords: ['cache-control', 'invalidation', 'freshness'],
    difficulty: 2,
    source: 'template',
    topic: 'Web',
  },
  {
    id: 'q-accessibility',
    type: 'scenario',
    text: 'How would you make a custom dialog accessible?',
    expectedKeywords: ['focus', 'keyboard', 'aria'],
    difficulty: 2,
    source: 'template',
    topic: 'Accessibility',
  },
  {
    id: 'q-testing',
    type: 'example',
    text: 'Describe a testing strategy for a form with asynchronous validation.',
    expectedKeywords: ['unit', 'integration', 'async'],
    difficulty: 2,
    source: 'template',
    topic: 'Testing',
  },
  {
    id: 'q-api',
    type: 'definition',
    text: 'What makes an API idempotent?',
    expectedKeywords: ['same result', 'repeated', 'side effect'],
    difficulty: 1,
    source: 'template',
    topic: 'API Design',
  },
  {
    id: 'q-promises',
    type: 'explain',
    text: 'How does Promise.all differ from Promise.allSettled?',
    expectedKeywords: ['reject', 'settle', 'results'],
    difficulty: 2,
    source: 'template',
    topic: 'JavaScript',
  },
  {
    id: 'q-indexes',
    type: 'why',
    text: 'What trade-offs come with adding a database index?',
    expectedKeywords: ['read', 'write', 'storage'],
    difficulty: 3,
    source: 'template',
    topic: 'Databases',
  },
  {
    id: 'q-conflict',
    type: 'hr',
    text: 'Tell me about a time you resolved a disagreement on a team.',
    expectedKeywords: ['situation', 'action', 'outcome'],
    difficulty: 2,
    source: 'template',
    topic: 'Behavioral',
  },
  {
    id: 'q-performance',
    type: 'challenge',
    text: 'How would you investigate a slow page without guessing at the cause?',
    expectedKeywords: ['profile', 'measure', 'bottleneck'],
    difficulty: 3,
    source: 'template',
    topic: 'Performance',
  },
  {
    id: 'q-security',
    type: 'scenario',
    text: 'How should a client application handle sensitive data at rest?',
    expectedKeywords: ['encryption', 'key', 'minimize'],
    difficulty: 3,
    source: 'template',
    topic: 'Security',
  },
];

const makeSession = (
  id: string,
  startedAt: number,
  mode: SessionSummary['mode'],
  totalScore: number,
  status: SessionSummary['status'] = 'completed',
): SessionSummary => ({
  id,
  startedAt,
  endedAt: status === 'completed' ? startedAt + 900_000 : undefined,
  mode,
  totalScore,
  contentAvg: Math.min(100, totalScore + 3),
  deliveryAvg: Math.max(0, totalScore - 5),
  questionCount: 5,
  status,
});

export const fixtureSessions: SessionSummary[] = [
  makeSession('session-1', 1_700_100_000_000, 'technical', 82),
  makeSession('session-2', 1_700_200_000_000, 'hr', 76),
  makeSession('session-3', 1_700_300_000_000, 'mixed', 88),
  makeSession('session-4', 1_700_400_000_000, 'coding', 71),
  makeSession('session-5', 1_700_500_000_000, 'technical', 0, 'in_progress'),
];

export const fixtureSession = fixtureSessions[0];

const makeAnswer = (
  id: string,
  sessionId: string,
  question: Question,
  transcript: string,
  finalScore: number,
): AnswerRecord => ({
  id,
  sessionId,
  question,
  transcript,
  audioMs: 4_800,
  score: {
    content: finalScore + 3,
    delivery: finalScore - 3,
    final: finalScore,
    signals: {
      c: { keywordCoverage: finalScore + 4, semantic: finalScore + 2, completeness: finalScore },
      d: {
        wpm: 142,
        fillersPerMin: 2,
        fillerMap: { um: 1 },
        longPauses: 1,
        seconds: 35,
        avgConfidence: 0.91,
      },
    },
  },
  coaching: {
    wentWell: ['Clear explanation'],
    improve: ['Add a concrete example'],
    missedKeywords: ['assignability'],
    structureTip: 'Lead with the definition, then compare.',
    sayItBetter: 'Structural typing treats compatibility as a matter of shape.',
    drills: ['Practice a two-minute technical explanation'],
  },
  createdAt: fixtureSessions.find((session) => session.id === sessionId)?.startedAt ?? 0,
});

export const fixtureAnswers: AnswerRecord[] = fixtureSessions.map((session, index) =>
  makeAnswer(
    `answer-${index + 1}`,
    session.id,
    fixtureQuestions[index],
    `A practice answer for ${fixtureQuestions[index].topic}.`,
    [82, 76, 88, 71, 0][index],
  ),
);

export const fixtureAnswer = fixtureAnswers[0];

export const fixtureResume: ResumeAnalysis = {
  id: 'resume-1',
  atsScore: 78,
  parts: { structure: 82, skillsMatch: 76, bulletQuality: 80, impact: 72, hygiene: 80 },
  sections: { summary: 'Software engineer', experience: 'Three years of product experience' },
  skills: [{ name: 'TypeScript', category: 'technical' }],
  issues: [
    {
      severity: 'medium',
      rule: 'impact',
      message: 'Some bullets omit measurable impact.',
      fix: 'Add a metric to each achievement.',
    },
  ],
  missingKeywords: ['CI/CD', 'React'],
  contact: { email: 'candidate@example.com', links: ['https://example.com'] },
};

export const fixtureProblems: Problem[] = [
  {
    id: 'two-sum',
    title: 'Two Sum',
    difficulty: 1,
    topics: ['arrays', 'hash-map'],
    statement: 'Return indices of two numbers that add to the target.',
    starter: { javascript: 'function twoSum(nums, target) {}' },
    visibleTests: [{ input: '[2,7,11,15]\n9', expected: '[0,1]' }],
    timeLimitMs: 2_000,
    hints: ['Use a map of values seen so far.'],
  },
  {
    id: 'valid-parentheses',
    title: 'Valid Parentheses',
    difficulty: 1,
    topics: ['strings', 'stack'],
    statement: 'Determine whether every opening bracket is correctly closed.',
    starter: { javascript: 'function isValid(text) {}' },
    visibleTests: [{ input: '([])', expected: 'true' }],
    timeLimitMs: 2_000,
    hints: ['Track unmatched opening brackets.'],
  },
  {
    id: 'merge-intervals',
    title: 'Merge Intervals',
    difficulty: 2,
    topics: ['arrays', 'sorting'],
    statement: 'Merge all overlapping intervals.',
    starter: { javascript: 'function merge(intervals) {}' },
    visibleTests: [{ input: '[[1,3],[2,6]]', expected: '[[1,6]]' }],
    timeLimitMs: 2_500,
    hints: ['Sort by interval start first.'],
  },
  {
    id: 'binary-search',
    title: 'Binary Search',
    difficulty: 1,
    topics: ['arrays', 'search'],
    statement: 'Find the index of a target in a sorted array.',
    starter: { javascript: 'function search(nums, target) {}' },
    visibleTests: [{ input: '[-1,0,3,5]\n3', expected: '2' }],
    timeLimitMs: 2_000,
    hints: ['Discard half of the search range each step.'],
  },
  {
    id: 'top-k',
    title: 'Top K Frequent Elements',
    difficulty: 3,
    topics: ['arrays', 'heap'],
    statement: 'Return the k most frequent values.',
    starter: { javascript: 'function topKFrequent(nums, k) {}' },
    visibleTests: [{ input: '[1,1,1,2,2,3]\n2', expected: '[1,2]' }],
    timeLimitMs: 3_000,
    hints: ['Count values, then select by frequency.'],
  },
  {
    id: 'longest-substring',
    title: 'Longest Substring Without Repeating Characters',
    difficulty: 2,
    topics: ['strings', 'sliding-window'],
    statement: 'Find the longest substring with no repeated characters.',
    starter: { javascript: 'function lengthOfLongestSubstring(text) {}' },
    visibleTests: [{ input: 'abcabcbb', expected: '3' }],
    timeLimitMs: 2_500,
    hints: ['Move a sliding window when a repeat appears.'],
  },
];
