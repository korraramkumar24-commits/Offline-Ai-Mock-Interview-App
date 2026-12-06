const fs = require('node:fs');
const { spawn } = require('node:child_process');
const mongoose = require('mongoose');
const config = require('../config');

function executableAvailable(command, args = ['--version']) {
  return new Promise((resolve) => {
    if (!command) return resolve(false);
    const child = spawn(command, args, { stdio: 'ignore', windowsHide: true });
    const timer = setTimeout(() => child.kill(), 3000);
    child.once('error', () => { clearTimeout(timer); resolve(false); });
    child.once('close', (code) => { clearTimeout(timer); resolve(code === 0); });
  });
}

async function llmAvailable() {
  try {
    const response = await fetch(new URL('/api/tags', config.llmBaseUrl), { signal: AbortSignal.timeout(1500) });
    return response.ok;
  } catch {
    return false;
  }
}

async function component(promise, missingMessage) {
  try {
    const available = await promise;
    return { status: available ? 'available' : 'missing', message: available ? 'Ready' : missingMessage };
  } catch {
    return { status: 'missing', message: missingMessage };
  }
}

async function checkLocalComponents() {
  const sttBinary = config.sttEngine === 'whisper' ? config.whisperBinary : config.voskBinary;
  const sttModel = config.sttEngine === 'whisper' ? config.whisperModel : config.voskModel;
  const [mongodb, llm, sttBinaryStatus, ttsBinary, ffmpeg, python, java, cpp, node] = await Promise.all([
    Promise.resolve({
      status: mongoose.connection.readyState === 1 ? 'available' : 'missing',
      message: mongoose.connection.readyState === 1 ? 'Connected' : 'MongoDB is not connected.'
    }),
    component(llmAvailable(), 'Local LLM server is not reachable on loopback.'),
    component(executableAvailable(sttBinary, ['--help']), 'Speech recognition executable is missing.'),
    component(executableAvailable(config.piperBinary, ['--help']), 'Piper executable is missing.'),
    component(executableAvailable(config.ffmpegBinary, ['-version']), 'ffmpeg executable is missing.'),
    component(executableAvailable('python', ['--version']), 'Python compiler is missing.'),
    component(Promise.all([
      executableAvailable('java', ['-version']),
      executableAvailable('javac', ['-version'])
    ]).then(([runtime, compiler]) => runtime && compiler), 'Java compiler/runtime is missing.'),
    component(executableAvailable('g++', ['--version']), 'C++ compiler is missing.'),
    component(executableAvailable(process.execPath, ['--version']), 'Node.js runtime is missing.')
  ]);
  return {
    mongodb,
    llm,
    stt: (await component(Promise.resolve(fs.existsSync(sttModel) && sttBinaryStatus.status === 'available'), `STT engine or model missing (${sttModel}).`)),
    tts: await component(Promise.resolve(fs.existsSync(config.piperModel) && ttsBinary.status === 'available'), `Piper engine or voice model missing (${config.piperModel}).`),
    ffmpeg,
    compilers: { javascript: node, python, java, cpp }
  };
}

module.exports = { checkLocalComponents };
