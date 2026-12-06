const logger = require('../utils/logger');
const { AppError } = require('../utils/errors');

module.exports = (error, req, res, next) => {
  if (res.headersSent) return next(error);
  const knownStatus = error.code === 'LIMIT_FILE_SIZE' ? 413
    : error.code === 11000 ? 409
      : error.name === 'ValidationError' || error.name === 'CastError' ? 400
        : error.status;
  const status = error instanceof AppError ? error.status : (knownStatus || 500);
  const code = error instanceof AppError ? error.code
    : error.code === 11000 ? 'DUPLICATE_RECORD'
      : error.code || 'INTERNAL_ERROR';
  if (status >= 500) logger.error(`${req.method} ${req.originalUrl}: ${error.stack || error.message}`);
  res.status(status).json({
    success: false,
    error: {
      code,
      message: status >= 500 && !(error instanceof AppError) ? 'An internal error occurred.'
        : error.code === 'LIMIT_FILE_SIZE' ? 'Uploaded file exceeds the configured size limit.'
          : error.code === 11000 ? 'A record with the supplied unique value already exists.'
            : error.message,
      ...(error.details ? { details: error.details } : {})
    }
  });
};
