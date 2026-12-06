const fs = require('node:fs/promises');
const path = require('node:path');
const pdfParse = require('pdf-parse');
const mammoth = require('mammoth');
const Joi = require('joi');
const llm = require('./llm.service');
const { AppError } = require('../utils/errors');

const resumeSchema = Joi.object({
  skills: Joi.array().items(Joi.string().min(1).max(100)).max(100).required(),
  experienceSummary: Joi.string().min(1).max(4000).required(),
  gaps: Joi.array().items(Joi.string().max(500)).max(30).required(),
  suggestions: Joi.array().items(Joi.string().max(500)).max(30).required()
}).required();

async function extractText(file) {
  const extension = path.extname(file.originalname).toLowerCase();
  const buffer = await fs.readFile(file.path);
  let text;
  if (extension === '.pdf') {
    const parsed = await pdfParse(buffer);
    text = parsed.text;
  } else if (extension === '.docx') {
    const parsed = await mammoth.extractRawText({ buffer });
    text = parsed.value;
  } else {
    throw new AppError('Resume must be a PDF or DOCX file.', 415, 'UNSUPPORTED_FILE_TYPE');
  }
  text = text.replace(/\s+/g, ' ').trim();
  if (!text) throw new AppError('No readable text was found in the resume.', 422, 'EMPTY_RESUME');
  return text.slice(0, 50000);
}

async function analyzeResume(text) {
  const prompt = [
    'Analyze this resume and return one JSON object with skills (string array), experienceSummary (string), gaps (string array), suggestions (string array).',
    'Be specific to the provided text; do not infer personal data that is not present.',
    `Resume text:\n${text.slice(0, 12000)}`
  ].join('\n\n');
  const raw = await llm.generate(prompt);
  let parsed;
  try {
    parsed = JSON.parse(raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, ''));
  } catch {
    throw new AppError('The local model returned invalid resume-analysis JSON.', 502, 'INVALID_MODEL_OUTPUT');
  }
  const { error, value } = resumeSchema.validate(parsed, { abortEarly: false });
  if (error) throw new AppError('The local model returned invalid resume-analysis fields.', 502, 'INVALID_MODEL_OUTPUT');
  return value;
}

module.exports = { extractText, analyzeResume };
