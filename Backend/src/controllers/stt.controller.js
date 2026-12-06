const { success } = require('../utils/apiResponse');
const { transcribe } = require('../services/stt.service');
const { AppError } = require('../utils/errors');
const fs = require('node:fs/promises');

exports.transcribe = async (req, res) => {
  if (!req.file) throw new AppError('Audio file is required.', 400, 'AUDIO_REQUIRED');
  try {
    if (!['.wav', '.mp3', '.webm', '.ogg', '.m4a'].includes(require('node:path').extname(req.file.originalname).toLowerCase())) {
      throw new AppError('Audio must be WAV, MP3, WebM, OGG, or M4A.', 415, 'UNSUPPORTED_FILE_TYPE');
    }
    const transcript = await transcribe(req.file.path, req.file.originalname);
    return success(res, { transcript, partial: false });
  } finally {
    await fs.rm(req.file.path, { force: true });
  }
};
