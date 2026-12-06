const express = require('express');
const rateLimit = require('express-rate-limit');
const config = require('./config');
const errorHandler = require('./middleware/errorHandler');
const { AppError } = require('./utils/errors');

const app = express();
app.disable('x-powered-by');
app.use((req, res, next) => {
  const origin = req.get('origin');
  if (origin && origin !== config.allowedOrigin) return next(new AppError('Origin is not allowed.', 403, 'ORIGIN_NOT_ALLOWED'));
  if (origin) {
    res.setHeader('access-control-allow-origin', origin);
    res.setHeader('vary', 'Origin');
    res.setHeader('access-control-allow-headers', 'authorization, content-type');
    res.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS');
  }
  if (req.method === 'OPTIONS') return res.status(204).end();
  next();
});
app.use(express.json({ limit: '128kb' }));
app.use('/api/v1', rateLimit({
  windowMs: 60 * 1000,
  limit: 120,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { success: false, error: { code: 'RATE_LIMITED', message: 'Too many requests. Try again shortly.' } }
}));

app.use('/api/v1/health', require('./routes/health.routes'));
app.use('/api/v1/auth', require('./routes/auth.routes'));
app.use('/api/v1/sessions', require('./routes/session.routes'));
app.use('/api/v1/stt', require('./routes/stt.routes'));
app.use('/api/v1/tts', require('./routes/tts.routes'));
app.use('/api/v1/chat', require('./routes/chat.routes'));
app.use('/api/v1/resume', require('./routes/resume.routes'));
app.use('/api/v1/compiler', require('./routes/compiler.routes'));
app.use('/api/v1/history', require('./routes/history.routes'));
app.use('/api/v1/progress', require('./routes/progress.routes'));
app.use('/api/v1/reports', require('./routes/report.routes'));
app.use((req, res, next) => next(new AppError('Endpoint not found.', 404, 'NOT_FOUND')));
app.use(errorHandler);

module.exports = app;
