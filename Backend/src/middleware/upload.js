const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const multer = require('multer');
const config = require('../config');

fs.mkdirSync(config.uploadDir, { recursive: true });

function createUpload({ maxBytes = config.maxUploadBytes, allowedMimeTypes }) {
  return multer({
    storage: multer.diskStorage({
      destination: config.uploadDir,
      filename: (req, file, callback) => callback(null, `${Date.now()}-${crypto.randomUUID()}${path.extname(file.originalname).toLowerCase()}`)
    }),
    limits: { fileSize: maxBytes, files: 1 },
    fileFilter: (req, file, callback) => {
      if (!allowedMimeTypes.includes(file.mimetype)) {
        const error = new Error('Unsupported file type.');
        error.status = 415;
        error.code = 'UNSUPPORTED_FILE_TYPE';
        return callback(error);
      }
      callback(null, true);
    }
  });
}

module.exports = { createUpload };
