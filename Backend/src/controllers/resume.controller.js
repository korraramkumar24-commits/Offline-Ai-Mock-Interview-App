const fs = require('node:fs/promises');
const ResumeAnalysis = require('../models/ResumeAnalysis');
const { extractText, analyzeResume } = require('../services/resume.service');
const { success } = require('../utils/apiResponse');
const { AppError } = require('../utils/errors');

exports.analyze = async (req, res) => {
  if (!req.file) throw new AppError('Resume file is required.', 400, 'RESUME_REQUIRED');
  try {
    const text = await extractText(req.file);
    const analysis = await analyzeResume(text);
    const record = await ResumeAnalysis.create({
      user: req.user.id,
      filename: req.file.originalname,
      extractedText: text,
      ...analysis
    });
    return success(res, { id: record.id, filename: record.filename, ...analysis, createdAt: record.createdAt }, 201);
  } finally {
    await fs.rm(req.file.path, { force: true });
  }
};
