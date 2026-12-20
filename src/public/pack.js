// A pack as the page uses it, whether it's on this computer or the host's.
import { loadBuffer, peaks } from './audio.js';
import { characters, linesOf } from './casting.js';
import { getJson, wait } from './util.js';

const clean = (caption) => caption.replace(/^[“"]+|[”"]+$/g, '').replace(/\s+/g, ' ').trim();
export const WAVE_RATE = 100; // waveform points per second

/** `base` is where its files are: /packs/<id>, or /party for the pack in the lobby. */
export function makePack(source, base) {
  const lines = source.lines.map((l) => ({ ...l, text: clean(l.caption) || '…' }));
  // Biggest parts first, so the leads are easy to find in a large cast.
  const roles = characters(lines)
    .map((name) => ({ name, count: linesOf(lines, name).length }))
    .sort((a, b) => b.count - a.count);
  const url = (file) => `${base}/files/${encodeURIComponent(file)}`;
  return { ...source, base, lines, roles, url, videoUrl: `${base}/video`, portraits: new Map() };
}

/** Picks a character's brightest picture, since many clips start on a black frame. */
export function portrait(pack, name) {
  if (!pack.portraits.has(name)) pack.portraits.set(name, findPortrait(pack, name));
  return pack.portraits.get(name);
}
const tiny = new OffscreenCanvas(16, 9).getContext('2d', { willReadFrequently: true });
/** Loads a picture and measures how bright it is, from 0 to 255. Null if it can't be opened. */
export async function measure(src) {
  const image = Object.assign(new Image(), { src });
  if (!(await image.decode().then(() => true, () => false))) return null;
  tiny.drawImage(image, 0, 0, 16, 9);
  return tiny.getImageData(0, 0, 16, 9).data.reduce((sum, v, i) => (i % 4 === 3 ? sum : sum + v), 0) / 432;
}
async function findPortrait(pack, name) {
  const files = [...new Set(linesOf(pack.lines, name).map((l) => l.image).filter(Boolean))];
  let best = null;
  for (const file of files.slice(0, 6)) {
    const src = pack.url(file);
    const light = await measure(src);
    if (light === null) continue;
    if (!best || light > best.light) best = { light, src };
    if (light > 70) break;
  }
  return best?.src ?? null;
}

/** Loads every original line. Safe to call again. */
export function loadLines(pack, report = () => {}) {
  let done = 0;
  pack.loading ??= Promise.all(
    pack.lines.map(async (line) => {
      line.original = await loadBuffer(pack.url(line.audio)).catch(() => {
        throw new Error(`This pack’s file “${line.audio}” could not be read.`);
      });
      const wave = peaks(line.original, WAVE_RATE);
      const loudest = Math.max(0.01, ...wave);
      line.wave = wave.map((p) => p / loudest);
      report(++done / pack.lines.length);
    }),
  ).catch((error) => {
    pack.loading = null;
    throw error;
  });
  return pack.loading;
}

/** Waits for the video to be converted, which only happens the first time. */
export async function prepareVideo(pack, report = () => {}) {
  for (;;) {
    const state = await getJson(`${pack.base}/prepare`);
    if (state.error) throw new Error(state.error);
    if (state.ready) return;
    report(state.progress);
    await wait(300);
  }
}

/** Loads the sound that goes under the voices. Only whoever makes the video needs it. */
export async function loadBacking(pack) {
  if (pack.bed !== undefined) return;
  if (pack.backing) {
    pack.bed = await loadBuffer(pack.url(pack.backing)).catch(() => {
      throw new Error(`This pack’s file “${pack.backing}” could not be read.`);
    });
  } else {
    // No backing track, so use the video's own sound, if it has any.
    pack.bed = await loadBuffer(pack.videoUrl).catch(() => null);
    pack.bedHasVoices = Boolean(pack.bed);
  }
}
