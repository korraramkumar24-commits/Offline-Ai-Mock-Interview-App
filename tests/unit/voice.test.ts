import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMockBackend } from '../../src/backend/mock/mockBackend';
import { recognizeVoiceCommand } from '../../src/backend/voice/commands';
import { requestMicrophoneStream } from '../../src/backend/voice/mic';
import type { AsrRequest, AsrResponse } from '../../src/backend/voice/asrProtocol';
import { VoiceService } from '../../src/backend/voice/voice';
import { correctTranscriptTerms } from '../../src/backend/nlp/corrector';
import type { TtsWorkerRequest, TtsWorkerResponse } from '../../src/backend/voice/ttsProtocol';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('voice command filtering', () => {
  it('recognizes short supported commands', () => {
    expect(recognizeVoiceCommand('stop interview')).toBe('stop');
    expect(recognizeVoiceCommand("I'm done")).toBe('stop');
    expect(recognizeVoiceCommand('repeat')).toBe('repeat');
  });

  it('does not interpret ordinary answers as commands', () => {
    expect(recognizeVoiceCommand('I would skip the index')).toBeNull();
  });
});

describe('transcript correction', () => {
  it('corrects a three-word recognition of a technical keyword', () => {
    expect(
      correctTranscriptTerms('We use poly more fism daily.', ['polymorphism']),
    ).toBe('We use polymorphism daily.');
  });

  it('leaves text unchanged when there are no candidate keywords', () => {
    expect(correctTranscriptTerms('Use a linked list.', [])).toBe('Use a linked list.');
  });
});

describe('microphone capture setup', () => {
  it('requests echo and noise control with mono capture', async () => {
    const stream = {} as MediaStream;
    const getUserMedia = vi.fn().mockResolvedValue(stream);
    await expect(requestMicrophoneStream({ getUserMedia })).resolves.toBe(stream);
    expect(getUserMedia).toHaveBeenCalledWith({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        channelCount: 1,
      },
    });
  });

  it('maps permission failures to MIC_DENIED', async () => {
    await expect(
      requestMicrophoneStream({
        getUserMedia: vi.fn().mockRejectedValue(new DOMException('permission denied', 'NotAllowedError')),
      }),
    ).rejects.toMatchObject({ code: 'MIC_DENIED' });
  });
});

describe('text-mode interview input', () => {
  it('emits the same answer event with estimated word timings', async () => {
    const backend = createMockBackend();
    const { sessionId } = await backend.interview.plan({
      mode: 'technical',
      style: 'standard',
      topics: ['TypeScript'],
      questionCount: 5,
      voice: false,
    });
    const answerEnd = vi.fn();
    backend.events.on('ANSWER_END', answerEnd);

    await backend.interview.submitText(sessionId, 'A deterministic text answer');

    expect(answerEnd).toHaveBeenCalledWith({
      transcript: 'A deterministic text answer',
      words: [
        { text: 'A', start: 0, end: 0.4 },
        { text: 'deterministic', start: 0.4, end: 0.8 },
        { text: 'text', start: 0.8, end: 1.2 },
        { text: 'answer', start: 1.2, end: 1.6 },
      ],
      audioMs: 1600,
    });
  });

  describe('real voice service', () => {
    it('loads the configured ASR language and silence duration before worker startup', async () => {
      const backend = createMockBackend();
      const posted: AsrRequest[] = [];
      const microphone = {
        start: vi.fn().mockResolvedValue(undefined),
        setMuted: vi.fn(),
        stop: vi.fn(),
      };
      const worker = {
        onmessage: null as ((event: MessageEvent<AsrResponse>) => void) | null,
        onerror: null as ((event: ErrorEvent) => void) | null,
        postMessage(message: AsrRequest) {
          posted.push(message);
          if (message.type === 'init') {
            queueMicrotask(() => {
              worker.onmessage?.({
                data: { type: 'status', status: 'ready' },
              } as MessageEvent<AsrResponse>);
            });
          }
        },
        terminate: vi.fn(),
      };
      const voice = new VoiceService(backend.events, {
        createAsrWorker: () => worker,
        createMicrophone: () => microphone,
        loadVoiceSettings: async () => ({ language: 'hi', silenceMs: 1200 }),
      });

      await voice.startListening();

      expect(posted[0]).toEqual({ type: 'init', language: 'hi', silenceMs: 1200 });
      voice.stopListening();
    });

    it('reports absent microphone permission and uses the benchmark result for device tiering', async () => {
      vi.stubGlobal('navigator', { deviceMemory: 4 });
      const backend = createMockBackend();
      const voice = new VoiceService(backend.events, {
        speechSynthesis: { getVoices: () => [{ name: 'Local voice', localService: true }] } as SpeechSynthesis,
        runBenchmark: async () => 300_000,
      });

      await expect(voice.deviceCheck()).resolves.toMatchObject({
        micOk: false,
        localVoices: ['Local voice'],
        ramGb: 4,
        tier: 'base-plus',
      });
    });

    it('maps an absent ASR pack to MODEL_MISSING and emits its status', async () => {
      const backend = createMockBackend();
      const status = vi.fn();
      backend.events.on('MODEL_STATUS', status);
      const worker = {
        onmessage: null as ((event: MessageEvent<AsrResponse>) => void) | null,
        onerror: null as ((event: ErrorEvent) => void) | null,
        postMessage(message: AsrRequest) {
          if (message.type !== 'init') return;
          queueMicrotask(() => {
            worker.onmessage?.({
              data: { type: 'status', status: 'missing' },
            } as MessageEvent<AsrResponse>);
            worker.onmessage?.({
              data: {
                type: 'error',
                code: 'MODEL_MISSING',
                message: 'ASR model pack missing',
              },
            } as MessageEvent<AsrResponse>);
          });
        },
        terminate: vi.fn(),
      };
      const voice = new VoiceService(backend.events, { createAsrWorker: () => worker });

      await expect(voice.startListening()).rejects.toMatchObject({ code: 'MODEL_MISSING' });
      expect(status).toHaveBeenCalledWith({
        model: 'sherpa-onnx-asr',
        status: 'missing',
        pct: undefined,
      });
      expect(worker.terminate).toHaveBeenCalledOnce();
    });

    it('mutes microphone frames during speech and unmutes after playback plus echo delay', async () => {
      const backend = createMockBackend();
      const muteCalls: boolean[] = [];
      const microphone = {
        start: vi.fn().mockResolvedValue(undefined),
        setMuted: (muted: boolean) => muteCalls.push(muted),
        stop: vi.fn(),
      };
      const worker = {
        onmessage: null as ((event: MessageEvent<AsrResponse>) => void) | null,
        onerror: null as ((event: ErrorEvent) => void) | null,
        postMessage(message: AsrRequest) {
          if (message.type === 'init') {
            queueMicrotask(() => {
              worker.onmessage?.({
                data: { type: 'status', status: 'ready' },
              } as MessageEvent<AsrResponse>);
            });
          }
        },
        terminate: vi.fn(),
      };
      class UtteranceStub {
        voice: SpeechSynthesisVoice | null = null;
        rate = 1;
        onend: ((event: SpeechSynthesisEvent) => void) | null = null;
        onerror: ((event: SpeechSynthesisErrorEvent) => void) | null = null;
        readonly text: string;

        constructor(text: string) {
          this.text = text;
        }
      }
      vi.stubGlobal('SpeechSynthesisUtterance', UtteranceStub);
      const synthesis = {
        getVoices: () => [{ name: 'Local', localService: true }],
        cancel: vi.fn(),
        speak: (utterance: UtteranceStub) => {
          expect(muteCalls[muteCalls.length - 1]).toBe(true);
          queueMicrotask(() => utterance.onend?.({} as SpeechSynthesisEvent));
        },
      } as unknown as SpeechSynthesis;
      const voice = new VoiceService(backend.events, {
        createAsrWorker: () => worker,
        createMicrophone: () => microphone,
        speechSynthesis: synthesis,
      });

      await voice.startListening();
      await voice.speak('Hello there.');

      expect(muteCalls).toEqual([true, false]);
      voice.stopListening();
      expect(microphone.stop).toHaveBeenCalledOnce();
    });

    it('emits captions without audio when no local speech voice exists', async () => {
      const backend = createMockBackend();
      const captions = vi.fn();
      backend.events.on('TTS_CAPTION', captions);
      const voice = new VoiceService(backend.events, {
        speechSynthesis: { getVoices: () => [] } as unknown as SpeechSynthesis,
      });

      await voice.speak('Offline captions only.');

      expect(captions).toHaveBeenCalledWith({ sentence: 'Offline captions only.' });
    });

    it('synthesizes local Piper audio and plays the transferred samples', async () => {
      const backend = createMockBackend();
      const requests: TtsWorkerRequest[] = [];
      const source = {
        buffer: null,
        connect: vi.fn(),
        start: () => queueMicrotask(() => source.onended?.()),
        stop: vi.fn(),
        onended: null as (() => void) | null,
      };
      const audioBuffer = { copyToChannel: vi.fn() };
      const worker = {
        onmessage: null as ((event: MessageEvent<TtsWorkerResponse>) => void) | null,
        onerror: null as (() => void) | null,
        postMessage(request: TtsWorkerRequest) {
          requests.push(request);
          if (request.type === 'init') {
            queueMicrotask(() => worker.onmessage?.({
              data: { type: 'status', status: 'ready' },
            } as MessageEvent<TtsWorkerResponse>));
          } else if (request.type === 'synthesize') {
            const samples = new Float32Array([0.1, -0.1]).buffer;
            queueMicrotask(() => worker.onmessage?.({
              data: {
                type: 'audio',
                requestId: request.requestId,
                samples,
                sampleRate: 16_000,
              },
            } as MessageEvent<TtsWorkerResponse>));
          }
        },
        terminate: vi.fn(),
      };
      const context = {
        state: 'running',
        destination: {},
        createBuffer: vi.fn(() => audioBuffer),
        createBufferSource: vi.fn(() => source),
        close: vi.fn().mockResolvedValue(undefined),
      } as unknown as AudioContext;
      const voice = new VoiceService(backend.events, {
        createTtsWorker: () => worker,
        createAudioContext: () => context,
      });

      await voice.speak('Local audio.');

      expect(requests.some((request) => request.type === 'synthesize')).toBe(true);
      expect(audioBuffer.copyToChannel).toHaveBeenCalledOnce();
      expect(source.start).toBeDefined();
    });
  });

  it('rejects empty text instead of emitting a success-shaped answer', async () => {
    const backend = createMockBackend();
    const { sessionId } = await backend.interview.plan({
      mode: 'technical',
      style: 'standard',
      topics: ['TypeScript'],
      questionCount: 5,
      voice: false,
    });
    await expect(backend.interview.submitText(sessionId, '   ')).rejects.toMatchObject({
      code: 'VALIDATION',
    });
  });
});
