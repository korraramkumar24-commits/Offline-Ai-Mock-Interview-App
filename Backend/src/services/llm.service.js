const config = require('../config');
const { AppError } = require('../utils/errors');

const endpoint = new URL(config.llmBaseUrl);
if (!['127.0.0.1', 'localhost', '::1'].includes(endpoint.hostname)) {
  throw new Error('LLM_BASE_URL must point to a loopback address.');
}

let queue = Promise.resolve();
function enqueue(work) {
  const result = queue.then(work, work);
  queue = result.catch(() => undefined);
  return result;
}

async function request(path, body, signal) {
  let response;
  try {
    response = await fetch(new URL(path, config.llmBaseUrl), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal
    });
  } catch (error) {
    if (error.name === 'AbortError') throw new AppError('The local language model timed out.', 504, 'LLM_TIMEOUT');
    throw new AppError('The local language model is unavailable.', 503, 'LLM_UNAVAILABLE');
  }
  if (!response.ok) throw new AppError(`Local LLM returned HTTP ${response.status}.`, 503, 'LLM_UNAVAILABLE');
  return response;
}

async function generate(prompt, options = {}) {
  return enqueue(async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), config.llmTimeoutMs);
    try {
      const response = await request('/api/generate', {
        model: config.llmModel,
        prompt,
        stream: false,
        format: options.format || 'json',
        options: { temperature: options.temperature === undefined ? 0 : options.temperature, num_ctx: 4096 }
      }, controller.signal);
      const result = await response.json();
      if (typeof result.response !== 'string' || !result.response.trim()) {
        throw new AppError('Local language model returned an empty response.', 502, 'LLM_INVALID_RESPONSE');
      }
      return result.response;
    } finally {
      clearTimeout(timer);
    }
  });
}

async function streamChat(messages, onToken) {
  return enqueue(async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), config.llmTimeoutMs);
    try {
      const response = await request('/api/chat', {
        model: config.llmModel,
        messages,
        stream: true,
        options: { temperature: 0.2, num_ctx: 4096 }
      }, controller.signal);
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let complete = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop();
        for (const line of lines) {
          if (!line.trim()) continue;
          const item = JSON.parse(line);
          const token = item.message && item.message.content;
          if (token) {
            complete += token;
            onToken(token);
          }
        }
      }
      if (buffer.trim()) {
        const item = JSON.parse(buffer);
        const token = item.message && item.message.content;
        if (token) {
          complete += token;
          onToken(token);
        }
      }
      return complete;
    } catch (error) {
      if (error instanceof AppError) throw error;
      if (error.name === 'AbortError') throw new AppError('The local language model timed out.', 504, 'LLM_TIMEOUT');
      throw new AppError('The local language model stream failed.', 502, 'LLM_STREAM_ERROR');
    } finally {
      clearTimeout(timer);
    }
  });
}

module.exports = { generate, streamChat };
