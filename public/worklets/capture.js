class TalkReadyCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.muted = false;
    this.sourceRate = sampleRate;
    this.step = this.sourceRate / 16000;
    this.resampleBuffer = [];
    this.position = 0;
    this.frame = new Float32Array(1600);
    this.frameLength = 0;
    this.port.onmessage = (event) => {
      if (event.data && event.data.type === 'mute') {
        this.muted = Boolean(event.data.muted);
        if (this.muted) {
          this.resampleBuffer = [];
          this.position = 0;
          this.frameLength = 0;
        }
      }
    };
  }

  process(inputs, outputs) {
    const output = outputs[0];
    for (const channel of output) channel.fill(0);

    if (this.muted) return true;
    const input = inputs[0] && inputs[0][0];
    if (!input || input.length === 0) return true;

    for (let index = 0; index < input.length; index += 1) {
      this.resampleBuffer.push(input[index]);
    }
    while (this.position + 1 < this.resampleBuffer.length) {
      const left = Math.floor(this.position);
      const fraction = this.position - left;
      const value = this.resampleBuffer[left]
        + (this.resampleBuffer[left + 1] - this.resampleBuffer[left]) * fraction;
      this.frame[this.frameLength] = value;
      this.frameLength += 1;
      this.position += this.step;

      if (this.frameLength === this.frame.length) {
        let energy = 0;
        for (let index = 0; index < this.frame.length; index += 1) {
          energy += this.frame[index] * this.frame[index];
        }
        const samples = this.frame;
        this.frame = new Float32Array(1600);
        this.frameLength = 0;
        this.port.postMessage(
          { type: 'frame', samples },
          [samples.buffer],
        );
        this.port.postMessage({ type: 'level', rms: Math.sqrt(energy / 1600) });
      }
    }

    const consumed = Math.min(Math.floor(this.position), this.resampleBuffer.length - 1);
    if (consumed > 0) {
      this.resampleBuffer = this.resampleBuffer.slice(consumed);
      this.position -= consumed;
    }
    return true;
  }
}

registerProcessor('talkready-capture', TalkReadyCaptureProcessor);
