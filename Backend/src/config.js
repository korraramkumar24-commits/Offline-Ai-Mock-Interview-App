const path = require('node:path');

const projectRoot = path.resolve(__dirname, '..');
const fromEnv = (name, fallback) => process.env[name] || fallback;
const numberFromEnv = (name, fallback) => {
  if (process.env[name] === undefined || process.env[name] === '') return fallback;
  const value = Number(process.env[name]);
  if (!Number.isFinite(value) || value <= 0) throw new Error(`${name} must be a positive number.`);
  return value;
};

const config = {
  projectRoot,
  nodeEnv: fromEnv('NODE_ENV', 'development'),
  port: numberFromEnv('PORT', 8787),
  bindAddress: fromEnv('BIND_ADDRESS', '127.0.0.1'),
  allowedOrigin: fromEnv('ALLOWED_ORIGIN', 'http://127.0.0.1:5173'),
  mongoUri: fromEnv('MONGO_URI', 'mongodb://127.0.0.1:27017/offline_interview'),
  jwtSecret: fromEnv('JWT_SECRET', ''),
  jwtExpiresIn: fromEnv('JWT_EXPIRES_IN', '8h'),
  llmBaseUrl: fromEnv('LLM_BASE_URL', 'http://127.0.0.1:11434'),
  llmModel: fromEnv('LLM_MODEL', 'llama3.2:3b-instruct-q4_K_M'),
  llmTimeoutMs: numberFromEnv('LLM_TIMEOUT_MS', 120000),
  sttEngine: fromEnv('STT_ENGINE', 'whisper').toLowerCase(),
  whisperBinary: fromEnv('WHISPER_BINARY', 'whisper-cli'),
  whisperModel: path.resolve(projectRoot, fromEnv('WHISPER_MODEL', 'models/ggml-base.en.bin')),
  voskBinary: fromEnv('VOSK_BINARY', ''),
  voskModel: path.resolve(projectRoot, fromEnv('VOSK_MODEL', 'models/vosk-model-small-en-us-0.15')),
  piperBinary: fromEnv('PIPER_BINARY', 'piper'),
  piperModel: path.resolve(projectRoot, fromEnv('PIPER_MODEL', 'models/en_US-lessac-medium.onnx')),
  ffmpegBinary: fromEnv('FFMPEG_BINARY', 'ffmpeg'),
  uploadDir: path.resolve(projectRoot, fromEnv('UPLOAD_DIR', 'data/uploads')),
  audioCacheDir: path.resolve(projectRoot, fromEnv('AUDIO_CACHE_DIR', 'data/audio-cache')),
  reportDir: path.resolve(projectRoot, fromEnv('REPORT_DIR', 'data/reports')),
  logDir: path.resolve(projectRoot, fromEnv('LOG_DIR', 'logs')),
  maxUploadBytes: numberFromEnv('MAX_UPLOAD_BYTES', 10 * 1024 * 1024),
  maxAudioBytes: numberFromEnv('MAX_AUDIO_BYTES', 25 * 1024 * 1024),
  maxCodeBytes: numberFromEnv('MAX_CODE_BYTES', 32 * 1024),
  executionTimeoutMs: numberFromEnv('EXECUTION_TIMEOUT_MS', 5000),
  executionMemoryMb: numberFromEnv('EXECUTION_MEMORY_MB', 256),
  executionOutputBytes: numberFromEnv('EXECUTION_OUTPUT_BYTES', 1024 * 1024),
  maxQuestions: numberFromEnv('MAX_QUESTIONS', 20),
  chatHistoryLimit: numberFromEnv('CHAT_HISTORY_LIMIT', 12),
  llmMaxContextChars: numberFromEnv('LLM_MAX_CONTEXT_CHARS', 12000)
};

function assertLoopbackUrl(value, name, protocols) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${name} must be a valid local URL.`);
  }
  if (!protocols.includes(url.protocol) || !['127.0.0.1', 'localhost', '::1', '[::1]'].includes(url.hostname)) {
    throw new Error(`${name} must use a loopback host and a local protocol.`);
  }
  if (url.username || url.password || (name === 'ALLOWED_ORIGIN' && url.pathname !== '/')) {
    throw new Error(`${name} must not contain credentials or a path.`);
  }
  return url;
}

if (config.jwtSecret.length < 32) throw new Error('JWT_SECRET must be set to at least 32 characters.');
if (!['whisper', 'vosk'].includes(config.sttEngine)) throw new Error('STT_ENGINE must be either "whisper" or "vosk".');
if (!['127.0.0.1', '::1', 'localhost'].includes(config.bindAddress)) {
  throw new Error('BIND_ADDRESS must be a loopback address for offline use.');
}
assertLoopbackUrl(config.allowedOrigin, 'ALLOWED_ORIGIN', ['http:', 'https:']);
assertLoopbackUrl(config.llmBaseUrl, 'LLM_BASE_URL', ['http:']);
assertLoopbackUrl(config.mongoUri, 'MONGO_URI', ['mongodb:']);

module.exports = config;
