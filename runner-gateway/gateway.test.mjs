import assert from 'node:assert/strict';
import { test } from 'node:test';
import request from 'supertest';
import WebSocket from 'ws';
import { createGateway, createGatewayServer } from './server.mjs';

const env = { ALLOWED_ORIGINS: 'http://localhost:5173', RUNNER_BACKEND: 'judge0' };

test('health reports supported gateway languages', async () => {
  const app = createGateway({ env });
  const response = await request(app).get('/v1/health').expect(200);
  assert.deepEqual(response.body, {
    ok: true,
    backend: 'local',
    codeRunner: 'judge0-local',
    languages: ['c', 'cpp', 'java'],
    interview: {
      offline: true,
      rounds: ['fresher', 'hr', 'technical', 'behavioral'],
      questionCount: 50,
    },
  });
  await request(app).get('/api/health').expect(200, response.body);
});

test('configured code runner cannot send requests to external URLs', async () => {
  let requested = false;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    requested = true;
    throw new Error('External requests must not be made');
  };
  const app = createGateway({
    env: { ...env, JUDGE0_URL: 'https://runner.example' },
  });
  try {
    const response = await request(app)
      .post('/v1/run')
      .send({ language: 'c', code: 'int main(void) { return 0; }' })
      .expect(502);
    assert.equal(response.body.error.code, 'RUNNER_UNAVAILABLE');
    assert.equal(requested, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('question bank returns all 50 questions and filters each round', async () => {
  const app = createGateway({ env });
  const allQuestions = await request(app).get('/api/interview/questions').expect(200);
  assert.equal(allQuestions.body.questions.length, 50);
  assert.ok(allQuestions.body.questions.every((question) => question.sampleAnswer.trim().length > 0));
  const expectedCounts = { fresher: 13, hr: 12, technical: 13, behavioral: 12 };
  for (const [round, count] of Object.entries(expectedCounts)) {
    const response = await request(app)
      .get(`/api/interview/questions?round=${round}`)
      .expect(200);
    assert.equal(response.body.questions.length, count);
    assert.ok(response.body.questions.every((question) => question.round === round));
  }
  await request(app)
    .get('/api/interview/questions?round=unknown')
    .expect(400)
    .expect(({ body }) => assert.equal(body.error.code, 'VALIDATION'));
});

test('start and answer endpoints use the local question bank and scorer', async () => {
  const app = createGateway({ env });
  const defaultStart = await request(app).post('/api/interview/start').send({}).expect(200);
  assert.equal(defaultStart.body.round, 'fresher');
  const started = await request(app)
    .post('/api/interview/start')
    .send({ round: 'fresher' })
    .expect(200);
  assert.equal(started.body.round, 'fresher');
  assert.equal(typeof started.body.sessionId, 'string');
  assert.equal(typeof started.body.question, 'string');
  assert.ok(started.body.questionData.expectedKeywords.length > 0);
  assert.ok(started.body.questionData.sampleAnswer.trim().length > 0);

  const answer = [
    'My education gave me useful skills and helped me complete a project.',
    'I confidently planned the work, successfully built a solution, and delivered the result.',
    'I worked with my team to define the goal and learned how to test the outcome carefully.',
  ].join(' ');
  const scored = await request(app)
    .post('/api/interview/answer')
    .send({ questionId: 'fresher-01', answer, sessionId: started.body.sessionId })
    .expect(200);
  assert.equal(scored.body.questionId, 'fresher-01');
  assert.equal(scored.body.sessionId, started.body.sessionId);
  assert.ok(scored.body.score >= 0 && scored.body.score <= 10);
  assert.equal(typeof scored.body.feedback, 'string');
  assert.equal(scored.body.metrics.wordCount, answer.split(/\s+/).length);
  assert.ok(scored.body.metrics.keywordCoverage > 0);

  await request(app)
    .post('/api/interview/answer')
    .send({ questionId: 'missing-question', answer: 'Some answer.' })
    .expect(404)
    .expect(({ body }) => assert.equal(body.error.code, 'NOT_FOUND'));
  await request(app)
    .post('/api/interview/answer')
    .send({ questionId: 'fresher-01', answer: '   ' })
    .expect(400)
    .expect(({ body }) => assert.equal(body.error.code, 'VALIDATION'));
});

test('answer scoring rewards keywords, a developed answer, and confident language', async () => {
  const app = createGateway({ env });
  const developedAnswer = [
    'My education gave me the skills to understand a project from planning through testing.',
    'I confidently coordinated tasks with my teammates and successfully built a small application that met the goal.',
    'I learned to verify each feature, improve the documentation, and deliver a result the team could demonstrate.',
    'This experience taught me how to communicate progress, solve issues, and reflect on feedback.',
    'I will continue to practice these skills and contribute to future projects.',
  ].join(' ');
  const developed = await request(app)
    .post('/api/interview/answer')
    .send({ questionId: 'fresher-01', answer: developedAnswer })
    .expect(200);
  const brief = await request(app)
    .post('/api/interview/answer')
    .send({ questionId: 'fresher-01', answer: 'education' })
    .expect(200);

  assert.equal(developed.body.score, 10);
  assert.equal(developed.body.metrics.keywordCoverage, 100);
  assert.ok(developed.body.metrics.wordCount >= 50);
  assert.ok(developed.body.metrics.confidenceWords.length >= 2);
  assert.ok(brief.body.score < developed.body.score);
  assert.ok(brief.body.improvements.length > 0);
});

test('run validates and forwards a request, then caps output', async () => {
  const app = createGateway({
    env,
    executor: async (run) => ({
      stdout: `${run.language}:${run.stdin}:${'x'.repeat(70_000)}`,
      stderr: '',
      exitCode: 0,
      timeMs: 3,
      timedOut: false,
    }),
  });
  const result = await request(app)
    .post('/v1/run')
    .send({ language: 'cpp', code: 'int main(){}', stdin: 'value' })
    .expect(200);

  assert.equal(Buffer.byteLength(result.body.stdout), 64 * 1024);
  assert.equal(result.body.exitCode, 0);
  assert.equal(result.body.timedOut, false);
});

test('run rejects unsupported languages and additional fields', async () => {
  const app = createGateway({ env, executor: async () => { throw new Error('must not execute'); } });
  await request(app)
    .post('/v1/run')
    .send({ language: 'javascript', code: '1' })
    .expect(400)
    .expect(({ body }) => assert.equal(body.error.code, 'VALIDATION'));
  await request(app)
    .post('/v1/run')
    .send({ language: 'c', code: 'int main(){}', extra: 'unexpected' })
    .expect(400)
    .expect(({ body }) => assert.equal(body.error.code, 'VALIDATION'));
  await request(app)
    .post('/v1/run')
    .send({ language: 'c', code: 'x'.repeat(101 * 1024) })
    .expect(413)
    .expect(({ body }) => assert.equal(body.error.code, 'VALIDATION'));
});

test('batch runs each test input and returns one result per case', async () => {
  const app = createGateway({
    env,
    executor: async (run) => ({
      stdout: run.stdin,
      stderr: '',
      exitCode: 0,
      timeMs: 1,
      timedOut: false,
    }),
  });
  const response = await request(app)
    .post('/v1/run/batch')
    .send({ language: 'java', code: 'class Main {}', tests: [{ input: 'a' }, { input: 'b' }] })
    .expect(200);

  assert.deepEqual(response.body.results.map((result) => result.stdout), ['a', 'b']);
});

test('the origin allow-list blocks other browser origins', async () => {
  const app = createGateway({ env });
  await request(app)
    .get('/v1/health')
    .set('Origin', 'http://untrusted.example')
    .expect(403)
    .expect(({ body }) => assert.equal(body.error.code, 'ORIGIN_NOT_ALLOWED'));
  await request(app)
    .get('/v1/health')
    .set('Origin', 'http://localhost:5173')
    .expect(200)
    .expect('Access-Control-Allow-Origin', 'http://localhost:5173');
});

test('server-side timeout returns a timeout result even if the executor ignores abort', async () => {
  const app = createGateway({
    env,
    executor: () => new Promise(() => {}),
  });
  const response = await request(app)
    .post('/v1/run')
    .send({ language: 'c', code: 'int main(){}', timeLimitMs: 100 })
    .expect(200);
  assert.equal(response.body.timedOut, true);
  assert.equal(response.body.exitCode, 124);
});

test('WebSocket streaming sends output frames and completion metadata', async () => {
  const { server } = createGatewayServer({
    env,
    executor: async () => ({
      stdout: 'hello',
      stderr: 'warning',
      exitCode: 0,
      timeMs: 8,
      timedOut: false,
    }),
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const socket = new WebSocket(`ws://127.0.0.1:${address.port}/v1/run/stream`, {
    origin: 'http://localhost:5173',
  });
  const frames = [];
  try {
    await new Promise((resolve, reject) => {
      socket.once('open', () => socket.send(JSON.stringify({
        language: 'cpp',
        code: 'int main(){}',
      })));
      socket.on('message', (frame) => {
        const parsed = JSON.parse(frame.toString());
        frames.push(parsed);
        if (parsed.done) resolve();
      });
      socket.once('error', reject);
    });
  } finally {
    socket.close();
    await new Promise((resolve) => server.close(resolve));
  }
  assert.deepEqual(frames.slice(0, 2), [
    { stream: 'stdout', chunk: 'hello' },
    { stream: 'stderr', chunk: 'warning' },
  ]);
  assert.deepEqual(frames[2], {
    done: true,
    exitCode: 0,
    timeMs: 8,
  });
});
