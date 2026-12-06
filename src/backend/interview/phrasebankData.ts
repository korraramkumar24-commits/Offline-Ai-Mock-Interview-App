import type { QType } from '../../contracts';

export const bundledPhrasebank: Partial<Record<QType, string[]>> = {
  definition: [
    'What is {topic}, and what problem does it solve?',
    'How would you define {topic} in one sentence?',
    'What does {topic} mean in practical terms?',
  ],
  explain: [
    'Explain {topic} in simple terms.',
    'How would you describe {topic} to a beginner?',
    'What is the core idea behind {topic}?',
  ],
  example: [
    'Give a practical example of {topic}.',
    'Where might you use {topic} in a real project?',
    'Can you illustrate {topic} with a concrete example?',
  ],
  why: [
    'Why is {topic} useful, and what trade-off should you consider?',
    'When would choosing {topic} make sense?',
    'What benefit does {topic} provide, and what does it cost?',
  ],
  compare: [
    'Compare {keyword1} with {keyword2}.',
    'How do {keyword1} and {keyword2} differ?',
    'When would you choose {keyword1} instead of {keyword2}?',
  ],
  scenario: [
    'How would you apply {topic} to solve a realistic problem?',
    'Imagine a project needs {topic}; how would you approach it?',
    'How would you use {topic} under a real-world constraint?',
  ],
  fill_gap: [
    'Complete this idea: {topic} depends on which key concepts?',
    'Which key ideas must be present for {topic} to work?',
    'What essential concepts complete an explanation of {topic}?',
  ],
  rapid_fire: [
    'Name two important facts about {topic}.',
    'List two key properties of {topic}.',
    'What are two details you would remember about {topic}?',
  ],
  challenge: [
    'What could go wrong when using {topic}, and how would you detect it?',
    'What is a difficult edge case for {topic}?',
    'How would you challenge an assumption about {topic}?',
  ],
  interview_style: [
    'Walk me through {topic} as you would in an interview.',
    'How would you give a concise interview answer about {topic}?',
    'Present {topic} as a structured interview response.',
  ],
  followup: [
    'What assumptions about {topic} would you verify before implementing it?',
    'What would you investigate next about {topic}?',
    'Which detail about {topic} deserves a follow-up question?',
  ],
};
