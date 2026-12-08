import { afterEach, describe, expect, it, vi } from 'vitest';
import { startInterview, submitAnswer } from '../../src/interviewApi';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('startInterview', () => {
  it('posts to the local backend and returns a validated question', async () => {
    const fetchMock = vi.fn(async () => Response.json({
      sessionId: 'session-1',
      round: 'fresher',
      question: 'Tell me about yourself.',
      questionData: {
        id: 'fresher-01',
        round: 'fresher',
        text: 'Tell me about yourself.',
        expectedKeywords: ['education'],
        sampleAnswer: 'I studied [field] and built relevant skills.',
      },
    }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(startInterview('fresher')).resolves.toMatchObject({
      question: 'Tell me about yourself.',
      questionData: {
        id: 'fresher-01',
        sampleAnswer: 'I studied [field] and built relevant skills.',
      },
    });
    expect(fetchMock).toHaveBeenCalledWith('http://localhost:8787/api/interview/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"round":"fresher"}',
    });
  });

  it('fills in a sample answer when an older backend omits it', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      sessionId: 'session-1',
      round: 'technical',
      question: 'What is a database index?',
      questionData: {
        id: 'technical-04',
        round: 'technical',
        text: 'What is a database index?',
        expectedKeywords: ['index'],
      },
    })));

    await expect(startInterview('technical')).resolves.toMatchObject({
      questionData: { id: 'technical-04', sampleAnswer: expect.any(String) },
    });
  });

  it('falls back to the bundled question bank when the backend is unavailable', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    }));

    await expect(startInterview('fresher')).resolves.toMatchObject({
      round: 'fresher',
      question: expect.any(String),
      questionData: { sampleAnswer: expect.any(String) },
    });
  });

  it('reports unsuccessful responses and malformed questions', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 503 })));
    await expect(startInterview('fresher')).rejects.toThrow('The interview backend returned an error (503).');

    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ question: 'Incomplete response' })));
    await expect(startInterview('fresher')).rejects.toThrow('The interview backend did not return a valid question.');
  });

  it('submits answers to the local scoring endpoint', async () => {
    const fetchMock = vi.fn(async () => Response.json({
      questionId: 'fresher-01',
      score: 8,
      feedback: 'Strong answer.',
      strengths: [],
      improvements: [],
      matchedKeywords: ['education'],
      missingKeywords: [],
      metrics: { wordCount: 30, keywordCoverage: 100, confidenceWords: [] },
    }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(submitAnswer('fresher-01', 'My education was useful.', 'session-1'))
      .resolves.toMatchObject({ score: 8, questionId: 'fresher-01' });
    expect(fetchMock).toHaveBeenCalledWith('http://localhost:8787/api/interview/answer', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"questionId":"fresher-01","answer":"My education was useful.","sessionId":"session-1"}',
    });
  });

  it('scores locally when the interview backend is unavailable', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    }));

    await expect(submitAnswer('technical-11', 'I would validate input and test edge cases.'))
      .resolves.toMatchObject({
        questionId: 'technical-11',
        score: expect.any(Number),
        feedback: expect.any(String),
      });
  });
});
