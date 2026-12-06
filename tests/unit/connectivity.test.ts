import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  extendRunnerCsp,
  probe,
  runnerHealthUrl,
} from '../../src/backend/core/connectivity';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('runner connectivity', () => {
  it('normalizes the health endpoint and rejects non-local URLs', () => {
    expect(runnerHealthUrl('http://localhost:8787')).toBe('http://localhost:8787/v1/health');
    expect(() => runnerHealthUrl('file:///tmp/runner')).toThrow();
    expect(() => runnerHealthUrl('https://user:pass@localhost')).toThrow();
    expect(() => runnerHealthUrl('https://runner.example')).toThrow();
  });

  it('extends connect-src only for the configured runner origin', () => {
    const policy = { content: "default-src 'self'; connect-src 'self'; img-src 'self'" };
    vi.stubGlobal('document', { querySelector: () => policy });

    extendRunnerCsp('http://localhost:8787');
    extendRunnerCsp('http://localhost:8787');

    expect(policy.content).toBe(
      "default-src 'self'; connect-src 'self' http://localhost:8787; img-src 'self';",
    );
  });

  it('probes without forwarding cookies', async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(probe('http://localhost:8787/v1/health', 500)).resolves.toBe(true);
    expect(fetchMock).toHaveBeenCalledWith(
      'http://localhost:8787/v1/health',
      expect.objectContaining({ credentials: 'omit', method: 'GET' }),
    );
  });

  it('never probes an external URL', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await expect(probe('https://example.com/v1/health', 500)).rejects.toThrow('localhost');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
