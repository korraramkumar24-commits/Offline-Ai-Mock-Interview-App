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
      },
    }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(startInterview('fresher')).resolves.toMatchObject({
      question: 'Tell me about yourself.',
      questionData: { id: 'fresher-01' },
    });
    expect(fetchMock).toHaveBeenCalledWith('http://localhost:8787/api/interview/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"round":"fresher"}',
    });
  });

  it('explains when the backend cannot be reached', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    }));

    await expect(startInterview('fresher')).rejects.toThrow('Unable to connect to the interview backend');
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
});
