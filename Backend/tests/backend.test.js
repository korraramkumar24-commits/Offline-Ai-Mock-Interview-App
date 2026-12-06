process.env.JWT_SECRET = 'test-secret-with-at-least-thirty-two-characters';
process.env.EXECUTION_TIMEOUT_MS = '300';
process.env.EXECUTION_OUTPUT_BYTES = '1024';

const test = require('node:test');
const assert = require('node:assert/strict');
const bank = require('../src/data/question-bank.json');
const { getFallback, validateQuestions } = require('../src/services/question.service');
const { assertCodeAllowed, execute } = require('../src/services/compiler.service');
const { assertNoExternalUrls } = require('../src/utils/offlineGuard');

test('fallback question bank returns the requested number and balances mixed questions', () => {
  const questions = getFallback(6, 'mixed');
  assert.equal(questions.length, 6);
  assert.equal(questions.filter((question) => question.type === 'technical').length, 3);
  assert.equal(questions.filter((question) => question.type === 'hr').length, 3);
  assert.equal(validateQuestions({ questions }, 6, 'mixed'), true);
});

test('bundled fallback bank contains technical and HR prompts', () => {
  assert.ok(bank.technical.length >= 5);
  assert.ok(bank.hr.length >= 5);
});

test('compiler rejects direct network and process access patterns', () => {
  assert.throws(() => assertCodeAllowed('javascript', 'fetch("http://example.invalid")'), { code: 'BLOCKED_CODE' });
  assert.throws(() => assertCodeAllowed('python', 'import socket'), { code: 'BLOCKED_CODE' });
});

test('JavaScript submissions execute locally with bounded output fields', async () => {
  const result = await execute({ language: 'javascript', code: 'console.log("offline")' });
  assert.equal(result.results.length, 1);
  assert.equal(result.results[0].stdout.trim(), 'offline');
  assert.equal(result.results[0].exitCode, 0);
  assert.equal(result.results[0].memoryLimitEnforced, true);
});

test('compiler enforces execution time and output limits', async () => {
  const timeout = await execute({ language: 'javascript', code: 'while (true) {}' });
  assert.equal(timeout.results[0].timedOut, true);
  const output = await execute({ language: 'javascript', code: 'console.log("x".repeat(5000))' });
  assert.equal(output.results[0].outputLimitExceeded, true);
});

test('runtime source contains no hard-coded external URL', () => {
  assert.doesNotThrow(assertNoExternalUrls);
});
