const Joi = require('joi');
const llm = require('./llm.service');
const { AppError } = require('../utils/errors');

const evaluationSchema = Joi.object({
  relevance: Joi.number().min(0).max(10).required(),
  technicalAccuracy: Joi.number().min(0).max(10).required(),
  clarity: Joi.number().min(0).max(10).required(),
  completeness: Joi.number().min(0).max(10).required(),
  feedback: Joi.string().min(1).max(2000).required(),
  strengths: Joi.array().items(Joi.string().max(300)).max(8).required(),
  improvements: Joi.array().items(Joi.string().max(300)).max(8).required()
}).required();

function parseEvaluation(raw) {
  const result = JSON.parse(raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, ''));
  const { error, value } = evaluationSchema.validate(result, { abortEarly: false });
  if (error) throw new Error('Malformed evaluation JSON.');
  return value;
}

async function evaluateAnswer(question, answer, onProgress = () => {}) {
  onProgress({ stage: 'evaluating', progress: 10 });
  const prompt = [
    'Evaluate the candidate answer objectively. Return JSON only with numeric integer scores 0-10 for relevance, technicalAccuracy, clarity, completeness, plus feedback, strengths (array), improvements (array).',
    `Interview question: ${question.text}`,
    `Candidate answer: ${answer}`,
    'Use technicalAccuracy as a neutral, applicable dimension for HR questions. Keep feedback specific and concise.'
  ].join('\n');
  let failure;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const output = await llm.generate(prompt, { temperature: 0 });
      const evaluation = parseEvaluation(output);
      onProgress({ stage: 'evaluating', progress: 100 });
      return evaluation;
    } catch (error) {
      failure = error;
      if (error.status) throw error;
    }
  }
  throw new AppError(`Answer evaluation failed validation: ${failure.message}`, 502, 'EVALUATION_FAILED');
}

module.exports = { evaluateAnswer, parseEvaluation };
