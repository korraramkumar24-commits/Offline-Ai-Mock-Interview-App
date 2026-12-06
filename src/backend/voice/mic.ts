import { AppError } from '../../contracts';

export interface MicFrame {
  samples: Float32Array;
  sampleRate: 16_000;
}

export interface MicrophoneCaptureOptions {
  onFrame(frame: MicFrame): void;
  onLevel(rms: number): void;
  mediaDevices?: Pick<MediaDevices, 'getUserMedia'>;
  createAudioContext?: () => AudioContext;
  workletUrl?: string;
}

export async function requestMicrophoneStream(
  mediaDevices: Pick<MediaDevices, 'getUserMedia'> | undefined =
    typeof navigator === 'undefined' ? undefined : navigator.mediaDevices,
): Promise<MediaStream> {
  if (!mediaDevices?.getUserMedia) {
    throw new AppError('MIC_DENIED', 'Microphone access is unavailable in this browser');
  }
  try {
    return await mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        channelCount: 1,
      },
    });
  } catch (error) {
    const name = typeof error === 'object' && error !== null && 'name' in error
      ? String(error.name)
      : '';
    if (['NotAllowedError', 'PermissionDeniedError', 'SecurityError', 'NotFoundError'].includes(name)) {
      throw new AppError('MIC_DENIED', 'Microphone permission was denied or unavailable');
    }
    throw new AppError('INTERNAL', 'Microphone access failed');
  }
}

export class MicrophoneCapture {
  private readonly options: MicrophoneCaptureOptions;
  private stream: MediaStream | null = null;
  private context: AudioContext | null = null;
  private node: AudioWorkletNode | null = null;

  constructor(options: MicrophoneCaptureOptions) {
    this.options = options;
  }

  async start(): Promise<void> {
    if (this.stream) return;
    const stream = await requestMicrophoneStream(this.options.mediaDevices);
    let context: AudioContext | null = null;
    try {
      const createContext = this.options.createAudioContext
        ?? (() => new AudioContext({ sampleRate: 16_000 }));
      try {
        context = createContext();
      } catch {
        context = new AudioContext();
      }
      await context.audioWorklet.addModule(
        this.options.workletUrl ?? '/worklets/capture.js',
      );
      const processor = new AudioWorkletNode(context, 'talkready-capture', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [1],
      });
      processor.port.onmessage = (event: MessageEvent<unknown>) => {
        const message = event.data;
        if (typeof message !== 'object' || message === null) return;
        if ('type' in message && message.type === 'frame' && 'samples' in message) {
          const samples = message.samples;
          if (samples instanceof Float32Array) {
            this.options.onFrame({ samples, sampleRate: 16_000 });
          }
        } else if (
          'type' in message
          && message.type === 'level'
          && 'rms' in message
          && typeof message.rms === 'number'
        ) {
          this.options.onLevel(message.rms);
        }
      };
      const source = context.createMediaStreamSource(stream);
      source.connect(processor);
      processor.connect(context.destination);
      await context.resume();
      this.stream = stream;
      this.context = context;
      this.node = processor;
    } catch (error) {
      stream.getTracks().forEach((track) => track.stop());
      if (context && context.state !== 'closed') await context.close();
      if (error instanceof AppError) throw error;
      throw new AppError('INTERNAL', 'Microphone capture could not be started');
    }
  }

  setMuted(muted: boolean): void {
    this.node?.port.postMessage({ type: 'mute', muted });
  }

  stop(): void {
    this.node?.disconnect();
    this.node = null;
    this.stream?.getTracks().forEach((track) => track.stop());
    this.stream = null;
    const context = this.context;
    this.context = null;
    if (context && context.state !== 'closed') {
      void context.close().catch(() => undefined);
    }
  }
}
