// Sends mic samples to the page, stamped with the audio clock so takes line up exactly.
const BLOCKS = 8;

class Recorder extends AudioWorkletProcessor {
  constructor() {
    super();
    this.parts = [];
  }

  process([input]) {
    if (!input[0]) return true;
    if (!this.parts.length) this.frame = currentFrame;
    this.parts.push(input[0].slice());
    if (this.parts.length === BLOCKS) {
      const size = input[0].length;
      const samples = new Float32Array(size * BLOCKS);
      this.parts.forEach((part, i) => samples.set(part, i * size));
      this.port.postMessage({ frame: this.frame, samples }, [samples.buffer]);
      this.parts = [];
    }
    return true;
  }
}

registerProcessor('recorder', Recorder);
