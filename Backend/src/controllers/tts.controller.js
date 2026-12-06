const { success } = require('../utils/apiResponse');
const { synthesize } = require('../services/tts.service');
const Joi = require('joi');
const fs = require('node:fs');

exports.schema = Joi.object({ text: Joi.string().trim().min(1).max(2000).required() });
exports.synthesize = async (req, res) => {
  const filePath = await synthesize(req.body.text);
  res.setHeader('content-type', 'audio/wav');
  res.setHeader('content-disposition', 'inline; filename="question.wav"');
  const stream = fs.createReadStream(filePath);
  stream.on('error', (error) => {
    if (!res.headersSent) res.status(500).json({ success: false, error: { code: 'AUDIO_READ_FAILED', message: error.message } });
    else res.destroy(error);
  });
  stream.pipe(res);
};
exports.synthesizeInfo = async (req, res) => success(res, { path: await synthesize(req.body.text) });
