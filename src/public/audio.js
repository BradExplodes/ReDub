// Microphone capture, mixing and WAV export. Nothing in here touches the page.

/** Takes start this long before the line, so an early start isn't cut off. */
export const LEAD = 0.25;
const FADE = 0.02;
const RATE = 48000;

let context;
export function audioContext() {
  context ??= new AudioContext({ latencyHint: 'interactive', sampleRate: RATE });
  if (context.state === 'suspended') context.resume();
  return context;
}

export async function loadBuffer(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Could not load ${url}`);
  return audioContext().decodeAudioData(await response.arrayBuffer());
}

export class Mic {
  #chunks = [];
  #key = null;
  #opening = Promise.resolve();
  level = 0;

  /** Safe to call repeatedly. It only reopens when the options change. */
  open(options) {
    const opened = this.#opening.then(() => this.#open(options));
    this.#opening = opened.catch(() => {});
    return opened;
  }

  async #open({ deviceId, noiseSuppression }) {
    const ctx = audioContext();
    const key = `${deviceId}|${noiseSuppression}`;
    const matches = (track) => {
      const actual = track?.getSettings().deviceId;
      return track?.readyState === 'live' && (!deviceId || !actual || actual === deviceId);
    };
    if (this.#key === key && matches(this.stream?.getAudioTracks()[0])) return;
    this.close();
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        deviceId: deviceId ? { exact: deviceId } : undefined,
        channelCount: 1,
        echoCancellation: false,
        autoGainControl: false,
        noiseSuppression,
      },
    });
    this.stream = stream;
    try {
      if (!matches(stream.getAudioTracks()[0])) {
        throw new DOMException('Selected input unavailable', 'NotFoundError');
      }
      await ctx.audioWorklet.addModule('recorder-worklet.js');
      if (this.stream !== stream) return;
      this.source = ctx.createMediaStreamSource(stream);
      this.node = new AudioWorkletNode(ctx, 'recorder', { channelCount: 1, channelCountMode: 'explicit' });
      this.node.port.onmessage = ({ data }) => this.#receive(data);
      // The worklet outputs silence, but it only runs when connected.
      this.source.connect(this.node).connect(ctx.destination);
      this.#key = key;
    } catch (error) {
      this.close();
      throw error;
    }
  }

  close() {
    if (this.node) this.node.port.onmessage = null;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.source?.disconnect();
    this.node?.disconnect();
    this.stream = this.source = this.node = null;
    this.#chunks = [];
    this.recording = false;
    this.#key = null;
    this.level = 0;
  }

  #receive(chunk) {
    let peak = 0;
    for (const s of chunk.samples) peak = Math.max(peak, Math.abs(s));
    this.level = Math.max(peak, this.level * 0.85);
    this.#chunks.push(chunk);
    if (!this.recording && this.#chunks.length > 50) this.#chunks.shift(); // about a second
    this.onpeak?.(chunk.frame / RATE, peak, chunk.samples.length / RATE);
  }

  start() {
    this.recording = true;
  }

  /** Returns the audio heard between two moments on the audio clock. */
  stop(from, to) {
    this.recording = false;
    const first = Math.round(from * RATE);
    const length = Math.max(1, Math.round(to * RATE) - first);
    const buffer = audioContext().createBuffer(1, length, RATE);
    const out = buffer.getChannelData(0);
    for (const { frame, samples } of this.#chunks) {
      const at = frame - first;
      if (at >= length || at + samples.length <= 0) continue;
      const skip = Math.max(0, -at);
      out.set(samples.subarray(skip, Math.min(samples.length, length - at)), at + skip);
    }
    this.#chunks = [];
    return buffer;
  }
}

/** Loudness of the spoken parts, ignoring the pauses. */
export function loudness(buffer) {
  const data = buffer.getChannelData(0);
  const size = Math.round(buffer.sampleRate * 0.03);
  const frames = [];
  for (let i = 0; i < data.length; i += size) {
    let sum = 0;
    const end = Math.min(i + size, data.length);
    for (let k = i; k < end; k++) sum += data[k] * data[k];
    frames.push(sum / (end - i));
  }
  const max = Math.max(...frames);
  const spoken = frames.filter((f) => f > max * 0.02);
  return spoken.length ? Math.sqrt(spoken.reduce((a, b) => a + b, 0) / spoken.length) : 0;
}

export function peaks(buffer, perSecond = 60) {
  const data = buffer.getChannelData(0);
  const size = buffer.sampleRate / perSecond;
  return Array.from({ length: Math.ceil(data.length / size) }, (_, i) => {
    let peak = 0;
    for (let k = Math.floor(i * size); k < Math.min(data.length, (i + 1) * size); k++) peak = Math.max(peak, Math.abs(data[k]));
    return peak;
  });
}

/** Gain that brings a take to the same loudness as the line it replaces. */
export function matchGain(take, original) {
  const own = loudness(take);
  if (own < 0.001) return 1;
  return Math.min(8, Math.max(0.3, loudness(original) / own));
}

/**
 * Everything audible in the finished dub.
 * `lines` need { times, original, takes: [{ buffer, gain }] }. Several takes play at once. `bed` is the backing track, or
 * the video's own audio when `bedHasVoices` is set (packs without a backing track).
 */
export function buildMix({ lines, bed, bedHasVoices }) {
  const clips = [];
  const cuts = [];
  for (const line of lines) {
    for (const time of line.times) {
      const { takes } = line;
      // Voices add up, so a crowd is turned down to stay about as loud as one person.
      for (const take of takes) clips.push({ buffer: take.buffer, at: time - LEAD, gain: take.gain / Math.sqrt(takes.length), voice: true });
      // The original voice is already in the bed when there's no backing track.
      if (!takes.length && !bedHasVoices) clips.push({ buffer: line.original, at: time, gain: 1 });
      if (takes.length && bedHasVoices) cuts.push([time, time + line.original.duration]);
    }
  }
  const merged = [];
  for (const cut of cuts.sort((a, b) => a[0] - b[0])) {
    const last = merged.at(-1);
    if (last && cut[0] <= last[1] + FADE * 2) last[1] = Math.max(last[1], cut[1]);
    else merged.push([...cut]);
  }
  return { clips, bed, cuts: merged };
}

/** Schedules a mix so that `from` (video time) is heard at `startAt` (audio clock). */
export function playMix(ctx, mix, { from, startAt, voice, backing, sync }) {
  const limiter = new DynamicsCompressorNode(ctx, { threshold: -4, knee: 4, ratio: 16, attack: 0.002, release: 0.12 });
  // The compressor node always adds make-up gain. Undo it, or loud packs clip.
  const output = new GainNode(ctx, { gain: 0.77 });
  limiter.connect(output).connect(ctx.destination);
  const voiceGain = new GainNode(ctx, { gain: voice });
  const bedGain = new GainNode(ctx, { gain: backing });
  voiceGain.connect(limiter);
  bedGain.connect(limiter);
  const sources = [];

  const play = (buffer, at, target) => {
    const offset = Math.max(0, from - at);
    if (offset >= buffer.duration) return;
    const source = new AudioBufferSourceNode(ctx, { buffer });
    source.connect(target);
    source.start(startAt + Math.max(0, at - from), offset);
    sources.push(source);
  };

  for (const clip of mix.clips) {
    const gain = new GainNode(ctx, { gain: clip.gain });
    gain.connect(voiceGain);
    play(clip.buffer, clip.at + (clip.voice ? sync : 0), gain);
  }
  if (mix.bed) {
    const cut = new GainNode(ctx);
    cut.connect(bedGain);
    const when = (t) => startAt + t - from;
    cut.gain.setValueAtTime(mix.cuts.some(([a, b]) => from >= a && from < b) ? 0 : 1, startAt);
    for (const [a, b] of mix.cuts) {
      if (a > from) cut.gain.setValueAtTime(1, when(a)).linearRampToValueAtTime(0, when(a + FADE));
      if (b > from) cut.gain.setValueAtTime(0, when(b)).linearRampToValueAtTime(1, when(b + FADE));
    }
    play(mix.bed, 0, cut);
  }

  return {
    setVolumes(v, b) {
      voiceGain.gain.setTargetAtTime(v, ctx.currentTime, 0.02);
      bedGain.gain.setTargetAtTime(b, ctx.currentTime, 0.02);
    },
    stop() {
      for (const source of sources) source.stop();
      output.disconnect();
    },
  };
}

/** Plays one finished recording, with the same controls as a mix. */
export function playSound(ctx, buffer, { from, startAt, volume }) {
  const gain = new GainNode(ctx, { gain: volume });
  const source = new AudioBufferSourceNode(ctx, { buffer });
  source.connect(gain).connect(ctx.destination);
  if (from < buffer.duration) source.start(startAt, Math.max(0, from));
  return {
    setVolume: (v) => gain.gain.setTargetAtTime(v, ctx.currentTime, 0.02),
    stop: () => gain.disconnect(),
  };
}

/** Renders a mix as a stereo WAV. */
export async function renderWav(mix, duration, levels) {
  const ctx = new OfflineAudioContext(2, Math.ceil(duration * RATE), RATE);
  playMix(ctx, mix, { ...levels, from: 0, startAt: 0 });
  return toWav(await ctx.startRendering());
}

/** 16-bit WAV with as many channels as the buffer. */
export function toWav(buffer) {
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i));
  const frame = channels.length * 2;
  const view = new DataView(new ArrayBuffer(44 + buffer.length * frame));
  const text = (at, s) => [...s].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  text(0, 'RIFF');
  view.setUint32(4, 36 + buffer.length * frame, true);
  text(8, 'WAVEfmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels.length, true);
  view.setUint32(24, RATE, true);
  view.setUint32(28, RATE * frame, true);
  view.setUint16(32, frame, true);
  view.setUint16(34, 16, true);
  text(36, 'data');
  view.setUint32(40, buffer.length * frame, true);
  for (let i = 0; i < buffer.length; i++) {
    channels.forEach((data, c) => view.setInt16(44 + i * frame + c * 2, Math.max(-1, Math.min(1, data[i])) * 32767, true));
  }
  return new Blob([view], { type: 'audio/wav' });
}
