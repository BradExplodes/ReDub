// Interface sounds, generated on the spot so there are no sound files to ship.
// Never play one while the mic is recording: it would end up in the take.
import { audioContext } from './audio.js';

let volume = 0.6;
export const setVolume = (v) => (volume = v);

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

const SOUNDS = {
  tap: () => tone({ from: 620, to: 700, length: 0.05, level: 0.1, type: 'sine' }),
  open() {
    tone({ from: 440, length: 0.14, level: 0.09, type: 'sine' });
    tone({ from: 660, length: 0.2, level: 0.08, type: 'sine', wait: 0.06 });
  },
  done() {
    tone({ from: 660, length: 0.16, level: 0.1, type: 'sine' });
    tone({ from: 990, length: 0.3, level: 0.1, type: 'sine', wait: 0.08 });
  },
  // Your turn in multiplayer. Louder, because you may be busy talking.
  turn: () => [523, 659, 784].forEach((from, i) => tone({ from, length: 0.5, level: 0.2, type: 'sine', wait: i * 0.12 })),
};

export function sfx(name) {
  if (volume > 0) SOUNDS[name]();
}
