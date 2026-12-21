// Interface sounds: recordings of a boombox and a tape deck, and a chime made on the spot.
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

function tone({ from, length, level, wait }) {
  const ctx = audioContext();
  const at = ctx.currentTime + wait;
  const osc = new OscillatorNode(ctx, { frequency: from });
  osc.connect(envelope(ctx, at, length, level));
  osc.start(at);
  osc.stop(at + length);
}

// Buttons have several takes, so no two clicks in a row are the same.
const FILES = { press: 3, release: 3, open: 1, done: 1 };
const takes = {};
for (const [name, count] of Object.entries(FILES)) {
  const list = (takes[name] = []);
  for (let n = 1; n <= count; n++) {
    fetch(`sounds/${name}-${n}.wav`)
      .then((response) => response.arrayBuffer())
      .then((data) => new OfflineAudioContext(1, 1, 48000).decodeAudioData(data)) // needs no click first, unlike the real one
      .then((buffer) => list.push(buffer))
      .catch(console.warn);
  }
}

function clunk(name) {
  const list = takes[name];
  if (!list.length) return;
  const ctx = audioContext();
  // Never the one just played, which was moved to the end.
  const [buffer] = list.splice(Math.floor(Math.random() * Math.max(1, list.length - 1)), 1);
  list.push(buffer);
  const source = new AudioBufferSourceNode(ctx, { buffer, playbackRate: 0.975 + Math.random() * 0.05 });
  source.connect(new GainNode(ctx, { gain: volume * 2 })).connect(ctx.destination);
  source.start();
}

const SOUNDS = {
  press: () => clunk('press'),
  release: () => clunk('release'),
  // Both, for a button that wasn't held down with the mouse.
  tap() {
    clunk('press');
    setTimeout(clunk, 90, 'release');
  },
  open: () => clunk('open'), // the deck starting
  done: () => clunk('done'), // and stopping
  // Your turn in multiplayer. Louder, because you may be busy talking.
  turn: () => [523, 659, 784].forEach((from, i) => tone({ from, length: 0.5, level: 0.2, wait: i * 0.12 })),
};

export function sfx(name) {
  if (volume > 0) SOUNDS[name]();
}
