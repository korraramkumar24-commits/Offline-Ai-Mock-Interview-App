const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const config = require('../config');
const { AppError } = require('../utils/errors');

const policies = {
  javascript: {
    filename: 'main.js',
    command: process.execPath,
    args: (file) => [`--max-old-space-size=${config.executionMemoryMb}`, file],
    blocked: [/\brequire\s*\(/i, /\bimport\s*(?:\(|[\w*{])/i, /\bprocess\b/i, /\bchild_process\b/i, /\beval\s*\(/i, /\bFunction\s*\(/i, /\bfetch\s*\(/i]
  },
  python: {
    filename: 'main.py',
    command: 'python',
    args: (file) => ['-I', file],
    blocked: [/^\s*(?:from|import)\s+(?:os|sys|subprocess|socket|urllib|http|ftplib|ctypes|pathlib|shutil|multiprocessing)\b/im, /\b(?:eval|exec|compile|__import__)\s*\(/i, /\bopen\s*\(/i]
  },
  java: {
    filename: 'Main.java',
    command: 'java',
    args: (file) => ['-Xmx' + config.executionMemoryMb + 'm', '--source', '17', file],
    blocked: [/\b(?:ProcessBuilder|Runtime\.getRuntime|Socket|ServerSocket|URL|URLConnection|Class\.forName)\b/i]
  },
  cpp: {
    filename: 'main.cpp',
    compile: 'g++',
    blocked: [/#\s*include\s*[<"](?:windows\.h|winsock2?\.h|sys\/socket\.h|netinet\/|arpa\/inet\.h|unistd\.h|fstream|filesystem)/i, /\b(?:system|popen|exec[lv]?p?|fork|socket|connect)\s*\(/i]
  }
};

function assertCodeAllowed(language, code) {
  if (Buffer.byteLength(code, 'utf8') > config.maxCodeBytes) throw new AppError('Code exceeds the configured size limit.', 413, 'CODE_TOO_LARGE');
  const policy = policies[language];
  if (!policy) throw new AppError('Supported languages are javascript, python, java, and cpp.', 400, 'UNSUPPORTED_LANGUAGE');
  if (policy.blocked.some((pattern) => pattern.test(code))) {
    throw new AppError('Code uses an operation blocked by the local execution policy.', 400, 'BLOCKED_CODE');
  }
  return policy;
}

function runProcess(command, args, cwd, stdin, timeoutMs = config.executionTimeoutMs, limitMemory = false) {
  return new Promise((resolve, reject) => {
    let launchCommand = command;
    let launchArgs = args;
    let memoryLimitEnforced = false;
    if (limitMemory && process.platform === 'linux' && command !== process.execPath && command !== 'java') {
      const limiter = spawnSync('prlimit', ['--version'], { stdio: 'ignore', windowsHide: true });
      if (!limiter.error) {
        launchCommand = 'prlimit';
        launchArgs = [`--as=${config.executionMemoryMb * 1024 * 1024}`, `--cpu=${Math.ceil(timeoutMs / 1000)}`, '--', command, ...args];
        memoryLimitEnforced = true;
      }
    } else if (limitMemory && (command === process.execPath || command === 'java')) {
      memoryLimitEnforced = true;
    }

    const child = spawn(launchCommand, launchArgs, {
      cwd,
      windowsHide: true,
      shell: false,
      env: {
        PATH: process.env.PATH || '',
        SystemRoot: process.env.SystemRoot || '',
        WINDIR: process.env.WINDIR || '',
        TEMP: cwd,
        TMP: cwd,
        HOME: cwd
      },
      stdio: ['pipe', 'pipe', 'pipe']
    });
    let stdout = '';
    let stderr = '';
    let outputBytes = 0;
    let timedOut = false;
    const started = Date.now();
    const onData = (target) => (chunk) => {
      outputBytes += chunk.length;
      if (outputBytes > config.executionOutputBytes) {
        child.kill();
        return;
      }
      if (target === 'stdout') stdout += chunk.toString();
      else stderr += chunk.toString();
    };
    const timer = setTimeout(() => { timedOut = true; child.kill(); }, timeoutMs);
    child.stdout.on('data', onData('stdout'));
    child.stderr.on('data', onData('stderr'));
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(new AppError(`Local compiler/runtime unavailable: ${error.message}`, 503, 'COMPILER_UNAVAILABLE'));
    });
    child.once('close', (exitCode) => {
      clearTimeout(timer);
      resolve({
        stdout: stdout.slice(0, config.executionOutputBytes),
        stderr: stderr.slice(0, config.executionOutputBytes),
        exitCode: timedOut ? null : exitCode,
        executionTimeMs: Date.now() - started,
        timedOut,
        outputLimitExceeded: outputBytes > config.executionOutputBytes,
        memoryLimitEnforced
      });
    });
    child.stdin.end(stdin || '');
  });
}

async function executeOne(language, code, stdin) {
  const policy = assertCodeAllowed(language, code);
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'offline-code-'));
  try {
    const sourceFile = path.join(directory, policy.filename);
    await fs.writeFile(sourceFile, code, { encoding: 'utf8', flag: 'wx' });
    if (language === 'cpp') {
      const binary = path.join(directory, process.platform === 'win32' ? 'solution.exe' : 'solution');
      const compiled = await runProcess(policy.compile, ['-std=c++17', '-O0', '-pipe', sourceFile, '-o', binary], directory, '', config.executionTimeoutMs * 3);
      if (compiled.exitCode !== 0) return compiled;
      return await runProcess(binary, [], directory, stdin, config.executionTimeoutMs, true);
    }
    return await runProcess(
      policy.command,
      policy.args(sourceFile),
      directory,
      stdin,
      config.executionTimeoutMs,
      true
    );
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}

async function execute({ language, code, stdin = '', testCases = [] }) {
  if (typeof code !== 'string' || typeof stdin !== 'string' || !Array.isArray(testCases) || testCases.length > 20) {
    throw new AppError('Invalid compiler request.', 400, 'VALIDATION_ERROR');
  }
  const cases = testCases.length ? testCases : [{ stdin }];
  const results = [];
  for (const testCase of cases) {
    if (!testCase || typeof testCase.stdin !== 'string') throw new AppError('Each test case must include string stdin.', 400, 'VALIDATION_ERROR');
    results.push(await executeOne(language, code, testCase.stdin));
  }
  return { results };
}

module.exports = { execute, assertCodeAllowed };
