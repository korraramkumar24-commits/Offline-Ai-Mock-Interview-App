import cors from 'cors';
import express from 'express';
import rateLimit from 'express-rate-limit';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { WebSocketServer } from 'ws';
import { z } from 'zod';
import { interviewRounds, questionBank } from './question-bank.mjs';
import { scoreAnswer } from './scoring.mjs';

const BODY_LIMIT = 100 * 1024;
const OUTPUT_LIMIT = 64 * 1024;
const languages = ['c', 'cpp', 'java'];
const interviewRoundSchema = z.enum(interviewRounds);
const startInterviewSchema = z.object({
  round: interviewRoundSchema.optional().default('fresher'),
}).strict();
const answerSchema = z.object({
  sessionId: z.string().uuid().optional(),
  questionId: z.string().min(1).max(64),
  answer: z.string().trim().min(1).max(10_000),
}).strict();

const runSchema = z.object({
  language: z.enum(languages),
  code: z.string().min(1).max(BODY_LIMIT),
  stdin: z.string().max(32 * 1024).optional().default(''),
  timeLimitMs: z.number().int().min(100).max(10_000).optional().default(3_000),
}).strict();

const batchSchema = z.object({
  language: z.enum(languages),
  code: z.string().min(1).max(BODY_LIMIT),
  tests: z.array(z.object({ input: z.string().max(32 * 1024) }).strict()).min(1).max(50),
  timeLimitMs: z.number().int().min(100).max(10_000).optional().default(3_000),
}).strict();

function capped(value) {
  return Buffer.from(String(value ?? '')).subarray(0, OUTPUT_LIMIT).toString('utf8');
}

function normalizeResult(result, startedAt, timedOut = false) {
  return {
    stdout: capped(result?.stdout),
    stderr: capped(result?.stderr),
    exitCode: Number.isInteger(result?.exitCode) ? result.exitCode : 1,
    timeMs: Math.max(0, Number.isFinite(result?.timeMs) ? result.timeMs : Date.now() - startedAt),
    timedOut: timedOut || result?.timedOut === true,
  };
}

function originsFromEnv(env) {
  return new Set((env.ALLOWED_ORIGINS ?? 'http://localhost:5173,http://127.0.0.1:5173')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean));
}

function localJudge0Url(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error('Local Judge0 URL is invalid');
  }
  if (
    url.protocol !== 'http:'
    || url.username
    || url.password
    || !['localhost', '127.0.0.1', '[::1]', 'judge0'].includes(url.hostname.toLowerCase())
  ) {
    throw new Error('Only a local Judge0 service is allowed in offline mode');
  }
  return url;
}

function errorResponse(res, status, code, message) {
  return res.status(status).json({ error: { code, message } });
}

function createUpstreamExecutor(env) {
  return async (request, signal) => {
    if (env.RUNNER_BACKEND && env.RUNNER_BACKEND !== 'judge0') {
      throw new Error('Only the local Judge0 runner is available in offline mode');
    }
    const startedAt = Date.now();
    const base = env.JUDGE0_URL;
    if (!base) throw new Error('Runner backend is not configured');
    const judge0Url = localJudge0Url(base);
    const languageId = { c: 50, cpp: 54, java: 62 }[request.language];
    const response = await fetch(new URL('/submissions?base64_encoded=false&wait=true', judge0Url), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal,
      body: JSON.stringify({
        source_code: request.code,
        language_id: languageId,
        stdin: request.stdin,
        cpu_time_limit: request.timeLimitMs / 1000,
        wall_time_limit: request.timeLimitMs / 1000 + 1,
      }),
    });
    if (!response.ok) throw new Error('Judge0 returned a non-success status');
    const payload = await response.json();
    const description = String(payload.status?.description ?? '');
    return normalizeResult({
      stdout: payload.stdout,
      stderr: [payload.compile_output, payload.stderr].filter(Boolean).join('\n'),
      exitCode: payload.status?.id === 3 ? 0 : payload.status?.id === 6 ? 1 : 1,
      timeMs: Number(payload.time ?? 0) * 1000,
      timedOut: /time limit/i.test(description),
    }, startedAt);
  };
}

export function createGateway({ env = process.env, executor = createUpstreamExecutor(env) } = {}) {
  const app = express();
  const allowOrigins = originsFromEnv(env);
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    const origin = req.get('origin');
    if (origin && !allowOrigins.has(origin)) {
      return errorResponse(res, 403, 'ORIGIN_NOT_ALLOWED', 'This origin is not allowed');
    }
    return next();
  });
  app.use(cors({
    origin(origin, callback) {
      callback(null, !origin || allowOrigins.has(origin));
    },
    methods: ['GET', 'POST', 'OPTIONS'],
    allowedHeaders: ['Content-Type'],
    maxAge: 600,
  }));
  app.use(express.json({ limit: BODY_LIMIT, strict: true }));
  app.use(rateLimit({
    windowMs: 60_000,
    limit: 30,
    standardHeaders: true,
    legacyHeaders: false,
    handler: (_req, res) => errorResponse(res, 429, 'RATE_LIMITED', 'Too many requests'),
  }));

  const healthCheck = (_req, res) => {
    res.json({
      ok: true,
      backend: 'local',
      codeRunner: 'judge0-local',
      languages,
      interview: { offline: true, rounds: interviewRounds, questionCount: questionBank.length },
    });
  };
  app.get(['/api/health', '/v1/health'], healthCheck);

  app.get('/api/interview/questions', (req, res) => {
    const round = req.query.round;
    if (round !== undefined && !interviewRoundSchema.safeParse(round).success) {
      return errorResponse(res, 400, 'VALIDATION', 'Round must be fresher, hr, technical, or behavioral');
    }
    const questions = round
      ? questionBank.filter((question) => question.round === round)
      : questionBank;
    return res.json({ questions });
  });

  app.post('/api/interview/start', (req, res) => {
    const parsed = startInterviewSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return errorResponse(res, 400, 'VALIDATION', 'Request must contain a supported interview round');
    }
    const questions = questionBank.filter((question) => question.round === parsed.data.round);
    const question = questions[Math.floor(Math.random() * questions.length)];
    return res.json({
      sessionId: randomUUID(),
      round: parsed.data.round,
      question: question.text,
      questionData: question,
    });
  });

  app.post('/api/interview/answer', (req, res) => {
    const parsed = answerSchema.safeParse(req.body);
    if (!parsed.success) {
      return errorResponse(res, 400, 'VALIDATION', 'Request must include a questionId and non-empty answer');
    }
    const question = questionBank.find((item) => item.id === parsed.data.questionId);
    if (!question) {
      return errorResponse(res, 404, 'NOT_FOUND', 'Interview question was not found');
    }
    return res.json({
      questionId: question.id,
      ...(parsed.data.sessionId ? { sessionId: parsed.data.sessionId } : {}),
      ...scoreAnswer(question, parsed.data.answer),
    });
  });

  app.post('/v1/run', async (req, res) => {
    const parsed = runSchema.safeParse(req.body);
    if (!parsed.success) {
      return errorResponse(res, 400, 'VALIDATION', 'Request must include a supported language and code');
    }
    try {
      const result = await executeWithTimeout(executor, parsed.data);
      return res.json(result);
    } catch (error) {
      if (isTimeout(error)) {
        return res.json({
          stdout: '',
          stderr: 'Execution timed out',
          exitCode: 124,
          timeMs: parsed.data.timeLimitMs,
          timedOut: true,
        });
      }
      return errorResponse(res, 502, 'RUNNER_UNAVAILABLE', 'The configured execution service is unavailable');
    }
  });

  app.post('/v1/run/batch', async (req, res) => {
    const parsed = batchSchema.safeParse(req.body);
    if (!parsed.success) {
      return errorResponse(res, 400, 'VALIDATION', 'Batch request is invalid');
    }
    const results = [];
    for (const test of parsed.data.tests) {
      try {
        results.push(await executeWithTimeout(executor, {
          language: parsed.data.language,
          code: parsed.data.code,
          stdin: test.input,
          timeLimitMs: parsed.data.timeLimitMs,
        }));
      } catch (error) {
        if (isTimeout(error)) {
          results.push({
            stdout: '',
            stderr: 'Execution timed out',
            exitCode: 124,
            timeMs: parsed.data.timeLimitMs,
            timedOut: true,
          });
        } else {
          return errorResponse(res, 502, 'RUNNER_UNAVAILABLE', 'The configured execution service is unavailable');
        }
      }
    }
    return res.json({ results });
  });

  app.use((error, _req, res, _next) => {
    if (error?.type === 'entity.too.large') {
      return errorResponse(res, 413, 'VALIDATION', 'Request body exceeds 100 KB');
    }
    if (error instanceof SyntaxError) {
      return errorResponse(res, 400, 'VALIDATION', 'Request body is not valid JSON');
    }
    return errorResponse(res, 500, 'INTERNAL', 'Gateway request could not be completed');
  });
  return app;
}

async function executeWithTimeout(executor, request) {
  const controller = new AbortController();
  const startedAt = Date.now();
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      const error = new Error('Runner execution timed out');
      error.name = 'TimeoutError';
      reject(error);
    }, request.timeLimitMs + 1_000);
  });
  try {
    const result = await Promise.race([executor(request, controller.signal), timeout]);
    return normalizeResult(result, startedAt);
  } finally {
    clearTimeout(timer);
  }
}

function isTimeout(error) {
  return error?.name === 'TimeoutError' || error?.name === 'AbortError';
}

export function createGatewayServer(options = {}) {
  const app = createGateway(options);
  const server = createServer(app);
  const wss = new WebSocketServer({ noServer: true, maxPayload: BODY_LIMIT });
  const allowOrigins = originsFromEnv(options.env ?? process.env);
  const ipRequests = new Map();

  server.on('upgrade', (request, socket, head) => {
    const url = new URL(request.url ?? '/', 'http://localhost');
    const origin = request.headers.origin;
    if (
      url.pathname !== '/v1/run/stream'
      || (origin && !allowOrigins.has(origin))
      || !allowWebSocketRequest(ipRequests, request.socket.remoteAddress)
    ) {
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(request, socket, head, (client) => wss.emit('connection', client, request));
  });

  wss.on('connection', (client) => {
    client.once('message', async (raw) => {
      let payload;
      try {
        payload = JSON.parse(raw.toString());
      } catch {
        client.send(JSON.stringify({ error: { code: 'VALIDATION', message: 'Frame is not valid JSON' } }));
        client.close(1008, 'Invalid request');
        return;
      }
      const parsed = runSchema.safeParse(payload);
      if (!parsed.success) {
        client.send(JSON.stringify({ error: { code: 'VALIDATION', message: 'Stream request is invalid' } }));
        client.close(1008, 'Invalid request');
        return;
      }
      try {
        const executor = options.executor ?? createUpstreamExecutor(options.env ?? process.env);
        const result = await executeWithTimeout(executor, parsed.data);
        for (const stream of ['stdout', 'stderr']) {
          const output = result[stream];
          for (let offset = 0; offset < output.length; offset += 8_192) {
            client.send(JSON.stringify({ stream, chunk: output.slice(offset, offset + 8_192) }));
          }
        }
        client.send(JSON.stringify({
          done: true,
          exitCode: result.exitCode,
          timeMs: result.timeMs,
        }));
        client.close(1000);
      } catch {
        client.send(JSON.stringify({
          error: { code: 'RUNNER_UNAVAILABLE', message: 'The configured execution service is unavailable' },
        }));
        client.close(1011);
      }
    });
  });
  return { app, server, wss };
}

function allowWebSocketRequest(requests, ip) {
  const now = Date.now();
  const recent = (requests.get(ip) ?? []).filter((timestamp) => now - timestamp < 60_000);
  if (recent.length >= 30) return false;
  recent.push(now);
  requests.set(ip, recent);
  return true;
}
