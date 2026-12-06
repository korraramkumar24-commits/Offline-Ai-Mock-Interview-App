const confidencePhrases = [
  'confident',
  'confidently',
  'successfully',
  'achieved',
  'delivered',
  'led',
  'improved',
  'resolved',
  'built',
  'implemented',
  'learned',
  'adapted',
  'i can',
  'i will',
  'i am',
];

function normalize(value) {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function includesPhrase(text, phrase) {
  return ` ${text} `.includes(` ${normalize(phrase)} `);
}

export function scoreAnswer(question, answer) {
  const normalizedAnswer = normalize(answer);
  const words = normalizedAnswer ? normalizedAnswer.split(/\s+/) : [];
  const matchedKeywords = question.expectedKeywords.filter((keyword) =>
    includesPhrase(normalizedAnswer, keyword));
  const missingKeywords = question.expectedKeywords.filter((keyword) =>
    !matchedKeywords.includes(keyword));
  const confidenceWords = confidencePhrases.filter((phrase) =>
    includesPhrase(normalizedAnswer, phrase));

  const keywordPoints = (matchedKeywords.length / question.expectedKeywords.length) * 5;
  const lengthPoints = words.length >= 50 ? 3 : words.length >= 25 ? 2 : words.length >= 10 ? 1 : 0;
  const confidencePoints = Math.min(confidenceWords.length, 2);
  const score = Math.round(keywordPoints + lengthPoints + confidencePoints);
  const improvements = [];

  if (missingKeywords.length) {
    improvements.push(`Address more key ideas, such as ${missingKeywords.slice(0, 3).join(', ')}.`);
  }
  if (words.length < 25) {
    improvements.push('Add more detail and a concrete example to develop your answer.');
  }
  if (!confidenceWords.length) {
    improvements.push('Use confident, specific language to describe your actions and results.');
  }

  const strengths = [];
  if (matchedKeywords.length) {
    strengths.push(`Covered ${matchedKeywords.length} of ${question.expectedKeywords.length} key ideas.`);
  }
  if (words.length >= 25) strengths.push('Provided a developed answer.');
  if (confidenceWords.length) strengths.push('Used confident, action-oriented language.');

  return {
    score,
    feedback: score >= 8
      ? 'Strong answer. Keep it focused and support your points with a specific example.'
      : score >= 5
        ? 'Good start. Add relevant details and connect your actions to a clear result.'
        : 'Build a more complete answer by addressing the key ideas and explaining your actions.',
    strengths,
    improvements,
    matchedKeywords,
    missingKeywords,
    metrics: {
      wordCount: words.length,
      keywordCoverage: Math.round((matchedKeywords.length / question.expectedKeywords.length) * 100),
      confidenceWords,
    },
  };
}
