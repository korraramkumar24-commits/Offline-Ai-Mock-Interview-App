const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const config = require('../config');
const { AppError } = require('../utils/errors');

function run(command, args, timeoutMs = 120000) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.stdout.on('data', (data) => { stdout += data.toString(); });
    child.stderr.on('data', (data) => { stderr += data.toString(); });
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(new AppError(`STT executable could not start: ${error.message}`, 503, 'STT_UNAVAILABLE'));
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) return reject(new AppError(`STT process failed: ${stderr.slice(-1000)}`, 502, 'STT_FAILED'));
      resolve({ stdout, stderr });
    });
  });
}

async function transcribe(filePath, originalName = 'audio.wav') {
  const ext = path.extname(originalName).toLowerCase();
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'offline-stt-'));
  let inputPath = filePath;
  try {
    const modelPath = config.sttEngine === 'whisper' ? config.whisperModel : config.voskModel;
    try {
      await fs.access(modelPath);
    } catch {
      throw new AppError(`Speech recognition model is missing: ${modelPath}`, 503, 'STT_UNAVAILABLE');
    }
    if (config.sttEngine === 'vosk' && !config.voskBinary) {
      throw new AppError('Vosk executable is not configured.', 503, 'STT_UNAVAILABLE');
    }
    if (ext !== '.wav') {
      inputPath = path.join(tempDir, 'converted.wav');
      await run(config.ffmpegBinary, ['-nostdin', '-y', '-i', filePath, '-ac', '1', '-ar', '16000', inputPath], 60000);
    }

    if (config.sttEngine === 'whisper') {
      const outputBase = path.join(tempDir, crypto.randomUUID());
      await run(config.whisperBinary, ['-m', config.whisperModel, '-f', inputPath, '-otxt', '-of', outputBase, '-nt'], 180000);
      const transcript = (await fs.readFile(`${outputBase}.txt`, 'utf8')).trim();
      if (!transcript) throw new AppError('Speech recognition returned an empty transcript.', 422, 'EMPTY_TRANSCRIPT');
      return transcript;
    }

    const { stdout } = await run(config.voskBinary, ['-m', config.voskModel, '-i', inputPath], 180000);
    const transcript = stdout.trim();
    if (!transcript) throw new AppError('Speech recognition returned an empty transcript.', 422, 'EMPTY_TRANSCRIPT');
    return transcript;
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
}

module.exports = { transcribe };
