const fs = require('node:fs');
const path = require('node:path');
const config = require('../config');
const bundledBank = require('../data/question-bank.json');
const llm = require('./llm.service');

const seededBankPath = path.join(config.projectRoot, 'data', 'question-bank.json');
const bank = fs.existsSync(seededBankPath) ? JSON.parse(fs.readFileSync(seededBankPath, 'utf8')) : bundledBank;

function parseJson(text) {
  const trimmed = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  return JSON.parse(trimmed);
}

function validateQuestions(value, count, type) {
  if (!value || !Array.isArray(value.questions) || value.questions.length !== count) return false;
  return value.questions.every((item) =>
    item && typeof item.text === 'string' && item.text.trim().length > 8 && item.text.length <= 2000 &&
    typeof item.topic === 'string' && ['technical', 'hr'].includes(item.type) &&
    (type === 'mixed' || item.type === type)
  );
}

function getFallback(count, type, skills = []) {
  const candidates = type !== 'hr' ? skills.map((skill) => ({
      text: `How have you applied ${skill} in a project, and what trade-offs or challenges did you encounter?`,
      topic: skill,
      type: 'technical'
    })) : [];
  const technical = [...candidates, ...bank.technical];
  if (type === 'mixed') {
    return Array.from({ length: count }, (_, index) =>
      index % 2 === 0
        ? technical[Math.floor(index / 2) % technical.length]
        : bank.hr[Math.floor(index / 2) % bank.hr.length]
    ).map((question) => ({ ...question }));
  }
  const selected = type === 'hr' ? bank.hr : technical;
  return Array.from({ length: count }, (_, index) => ({ ...selected[index % selected.length] }));
}

async function generateQuestions({ role, level, type, count, skills = [] }) {
  const prompt = [
    'Create interview questions. Return exactly one JSON object with the schema {"questions":[{"text":"...","topic":"...","type":"technical|hr"}]}.',
    `Generate exactly ${count} questions for role "${role}" at experience level "${level}".`,
    `Interview type: ${type}. For mixed interviews, use a balanced mix of technical and HR questions.`,
    `Optional resume skills to incorporate: ${skills.join(', ') || 'none'}.`,
    'Questions must be distinct, appropriate to the level, and must not include answers.'
  ].join('\n');
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let output;
    try {
      output = await llm.generate(prompt);
    } catch {
      break;
    }
    try {
      const result = parseJson(output);
      if (validateQuestions(result, count, type)) return result.questions;
    } catch {
      if (attempt === 1) break;
    }
  }
  return getFallback(count, type, skills);
}

module.exports = { generateQuestions, getFallback, validateQuestions };
