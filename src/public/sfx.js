// Interface sounds, generated on the spot so there are no sound files to ship.
// Never play one while the mic is recording: it would end up in the take.
import { audioContext } from './audio.js';

let volume = 0.6;
export const setVolume = (v) => (volume = v);

let noise;
function noiseBuffer(ctx) {
  if (!noise) {
    noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const data = noise.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  }
  return noise;
}

function envelope(ctx, at, length, level) {
  const gain = new GainNode(ctx, { gain: 0 });
  gain.gain.setValueAtTime(0, at);
  gain.gain.linearRampToValueAtTime(level * volume, at + 0.004);
  gain.gain.exponentialRampToValueAtTime(0.0001, at + length);
  gain.connect(ctx.destination);
  return gain;
}

function tone({ from, to = from, length, level = 0.2, type = 'triangle', wait = 0 }) {
  const ctx = audioContext();
  const at = ctx.currentTime + wait;
  const osc = new OscillatorNode(ctx, { type, frequency: from });
  osc.frequency.exponentialRampToValueAtTime(to, at + length);
  osc.connect(envelope(ctx, at, length, level));
  osc.start(at);
  osc.stop(at + length);
}

function hiss({ from, to = from, length, level = 0.2, wait = 0, q = 1 }) {
  const ctx = audioContext();
  const at = ctx.currentTime + wait;
  const source = new AudioBufferSourceNode(ctx, { buffer: noiseBuffer(ctx), loop: true });
  const filter = new BiquadFilterNode(ctx, { type: 'bandpass', frequency: from, Q: q });
  filter.frequency.setValueAtTime(from, at);
  filter.frequency.exponentialRampToValueAtTime(to, at + length);
  source.connect(filter).connect(envelope(ctx, at, length, level));
  source.start(at, Math.random() * 0.9);
  source.stop(at + length);
}

const SOUNDS = {
  pop: () => tone({ from: 320, to: 620, length: 0.07, level: 0.16 }),
  nope: () => tone({ from: 190, to: 130, length: 0.18, level: 0.2, type: 'square' }),
  swish: () => hiss({ from: 500, to: 2600, length: 0.26, level: 0.22 }),
  tape() {
    hiss({ from: 1400, to: 500, length: 0.12, level: 0.4 });
    tone({ from: 130, to: 60, length: 0.16, level: 0.5, wait: 0.11 });
    hiss({ from: 900, length: 0.06, level: 0.4, wait: 0.11 });
  },
  stamp() {
    tone({ from: 170, to: 55, length: 0.15, level: 0.6 });
    hiss({ from: 1100, length: 0.05, level: 0.4 });
    tone({ from: 660, length: 0.16, level: 0.12, wait: 0.14 });
    tone({ from: 990, length: 0.3, level: 0.12, wait: 0.24 });
  },
  applause() {
    for (let i = 0; i < 170; i++) {
      const wait = Math.random() ** 1.2 * 3;
      hiss({ from: 900 + Math.random() * 1300, length: 0.035 + Math.random() * 0.03, level: 0.22 * (1 - wait / 3.4), wait, q: 1.6 });
    }
  },
};

export function sfx(name) {
  if (volume > 0) SOUNDS[name]();
}
