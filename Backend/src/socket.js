const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { authenticateToken } = require('./middleware/auth');
const sessionService = require('./services/session.service');
const sessionController = require('./controllers/session.controller');
const chatService = require('./services/chat.service');
const { transcribe } = require('./services/stt.service');
const config = require('./config');
const { AppError } = require('./utils/errors');

const audioBySocket = new Map();
const audioExtensions = new Set(['wav', 'webm', 'ogg', 'mp3', 'm4a']);

function emitFailure(socket, error, event) {
  socket.emit('socket:error', {
    event,
    code: error.code || 'REQUEST_FAILED',
    message: error.status && error.status < 500 ? error.message : 'The local operation could not be completed.'
  });
}

function attachSocketHandlers(io) {
  io.use(async (socket, next) => {
    try {
      const token = socket.handshake.auth && socket.handshake.auth.token;
      if (!token) throw new AppError('Socket authentication required.', 401, 'UNAUTHORIZED');
      socket.user = await authenticateToken(token);
      next();
    } catch (error) {
      next(new Error(error.status === 401 ? 'Unauthorized' : 'Socket authentication failed.'));
    }
  });

  io.on('connection', (socket) => {
    const userId = socket.user.id;
    socket.join(`user:${userId}`);
    const recentEvents = [];
    socket.use((packet, next) => {
      const now = Date.now();
      while (recentEvents.length && now - recentEvents[0] > 60000) recentEvents.shift();
      if (recentEvents.length >= 120) return next(new Error('Socket event rate limit exceeded.'));
      recentEvents.push(now);
      next();
    });

    socket.on('session:start', async (payload = {}) => {
      try {
        const { error, value } = sessionController.startSchema.validate(payload);
        if (error) throw new AppError('Invalid session request.', 400, 'VALIDATION_ERROR');
        const result = await sessionService.startSession(userId, value);
        socket.emit('session:question', { sessionId: result.session.id, question: result.question });
      } catch (error) { emitFailure(socket, error, 'session:start'); }
    });

    socket.on('session:next-question', async (payload = {}) => {
      try {
        const { error, value } = require('joi').string().hex().length(24).required().validate(payload.sessionId);
        if (error) throw new AppError('Invalid session id.', 400, 'VALIDATION_ERROR');
        const question = await sessionService.nextQuestion(userId, value);
        socket.emit('session:question', { sessionId: payload.sessionId, question });
      } catch (error) { emitFailure(socket, error, 'session:next-question'); }
    });

    socket.on('session:submit-answer', async (payload = {}) => {
      try {
        const { error, value } = sessionController.answerSchema.validate(payload);
        if (error || !payload.sessionId || !/^[a-f0-9]{24}$/i.test(payload.sessionId)) {
          throw new AppError('Invalid answer request.', 400, 'VALIDATION_ERROR');
        }
        socket.emit('session:evaluation-progress', { sessionId: payload.sessionId, stage: 'queued', progress: 0 });
        const result = await sessionService.answerQuestion(userId, payload.sessionId, value.questionId, value.text, (progress) => {
          socket.emit('session:evaluation-progress', { sessionId: payload.sessionId, ...progress });
        });
        socket.emit('session:evaluation-complete', {
          sessionId: payload.sessionId,
          evaluation: result.evaluation,
          isComplete: result.isComplete
        });
      } catch (error) { emitFailure(socket, error, 'session:submit-answer'); }
    });

    socket.on('chat:message', async (payload = {}) => {
      try {
        if (typeof payload.message !== 'string' || payload.message.trim().length < 1 || payload.message.length > 4000) {
          throw new AppError('Chat message must contain 1-4000 characters.', 400, 'VALIDATION_ERROR');
        }
        const response = await chatService.chat(userId, payload.message.trim(), (token) => socket.emit('chat:token', { token }));
        socket.emit('chat:complete', { response });
      } catch (error) { emitFailure(socket, error, 'chat:message'); }
    });

    socket.on('stt:audio-start', (payload = {}) => {
      try {
        const extension = String(payload.format || 'wav').toLowerCase().replace(/^\./, '');
        if (!audioExtensions.has(extension)) throw new AppError('Unsupported audio format.', 415, 'UNSUPPORTED_FILE_TYPE');
        audioBySocket.set(socket.id, { extension, chunks: [], bytes: 0 });
        socket.emit('stt:ready', { partialTranscription: false });
      } catch (error) { emitFailure(socket, error, 'stt:audio-start'); }
    });

    socket.on('stt:audio-chunk', (payload) => {
      const state = audioBySocket.get(socket.id);
      try {
        if (!state) throw new AppError('Send stt:audio-start before audio chunks.', 409, 'AUDIO_NOT_STARTED');
        const chunk = Buffer.isBuffer(payload) ? payload : Buffer.from(payload && payload.data || '', 'base64');
        state.bytes += chunk.length;
        if (!chunk.length || state.bytes > config.maxAudioBytes) throw new AppError('Audio chunk is empty or audio limit was exceeded.', 413, 'AUDIO_TOO_LARGE');
        state.chunks.push(chunk);
      } catch (error) {
        audioBySocket.delete(socket.id);
        emitFailure(socket, error, 'stt:audio-chunk');
      }
    });

    socket.on('stt:audio-end', async () => {
      const state = audioBySocket.get(socket.id);
      audioBySocket.delete(socket.id);
      if (!state) return emitFailure(socket, new AppError('No audio upload is active.', 409, 'AUDIO_NOT_STARTED'), 'stt:audio-end');
      const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'offline-socket-audio-'));
      const filePath = path.join(directory, `answer.${state.extension}`);
      try {
        await fs.writeFile(filePath, Buffer.concat(state.chunks), { flag: 'wx' });
        const transcript = await transcribe(filePath, path.basename(filePath));
        socket.emit('stt:transcript', { transcript, partial: false });
      } catch (error) {
        emitFailure(socket, error, 'stt:audio-end');
      } finally {
        await fs.rm(directory, { recursive: true, force: true });
      }
    });

    socket.on('disconnect', () => audioBySocket.delete(socket.id));
  });
}

module.exports = { attachSocketHandlers };
