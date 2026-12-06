const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const config = require('../config');
const { AppError } = require('../utils/errors');

const inFlight = new Map();

async function synthesize(text) {
  await fs.mkdir(config.audioCacheDir, { recursive: true });
  const modelStat = await fs.stat(config.piperModel).catch(() => null);
  if (!modelStat) throw new AppError(`Piper voice model is missing: ${config.piperModel}`, 503, 'TTS_UNAVAILABLE');
  const digest = crypto.createHash('sha256').update(`${config.piperModel}\0${modelStat.mtimeMs}\0${text}`).digest('hex');
  const outputPath = path.join(config.audioCacheDir, `${digest}.wav`);
  try {
    await fs.access(outputPath);
    return outputPath;
  } catch {
    if (inFlight.has(digest)) return inFlight.get(digest);
  }

  const temporaryPath = `${outputPath}.${crypto.randomUUID()}.tmp.wav`;
  const generation = (async () => {
    try {
      await new Promise((resolve, reject) => {
        const child = spawn(config.piperBinary, ['--model', config.piperModel, '--output_file', temporaryPath], {
          windowsHide: true,
          stdio: ['pipe', 'ignore', 'pipe']
        });
        let stderr = '';
        const timer = setTimeout(() => child.kill(), 60000);
        child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
        child.once('error', (error) => {
          clearTimeout(timer);
          reject(new AppError(`Piper could not start: ${error.message}`, 503, 'TTS_UNAVAILABLE'));
        });
        child.once('close', (code) => {
          clearTimeout(timer);
          if (code !== 0) return reject(new AppError(`Piper failed: ${stderr.slice(-1000)}`, 502, 'TTS_FAILED'));
          resolve();
        });
        child.stdin.end(text);
      });
      const generated = await fs.stat(temporaryPath);
      if (!generated.size) throw new AppError('Piper generated an empty audio file.', 502, 'TTS_FAILED');
      try {
        await fs.rename(temporaryPath, outputPath);
      } catch (error) {
        try {
          await fs.access(outputPath);
          await fs.rm(temporaryPath, { force: true });
        } catch {
          throw error;
        }
      }
      return outputPath;
    } catch (error) {
      await fs.rm(temporaryPath, { force: true });
      throw error;
    }
  })();
  inFlight.set(digest, generation);
  try {
    return await generation;
  } finally {
    inFlight.delete(digest);
  }
}

module.exports = { synthesize };
