import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createExtractorFromFile } from 'node-unrar-js';
import yauzl from 'yauzl';
import { parseConfig } from './godot-config.js';

const AUDIO = ['.mp3', '.wav', '.ogg'];
const IMAGE = ['.png', '.jpg', '.jpeg', '.webp'];
// Packs use .ogv. The others cost nothing to accept.
const VIDEO = ['.ogv', '.mp4', '.webm', '.mkv'];
const DETAILS = ['.txt', '.ini'];
const MAX_DEPTH = 3;
const MAX_UNZIPPED = 8 * 1024 ** 3;

const split = (file) => {
  const ext = path.extname(file);
  return { base: file.slice(0, file.length - ext.length), ext: ext.toLowerCase() };
};

async function readConfig(file) {
  try {
    const config = parseConfig(await fs.readFile(file, 'utf8'));
    return { ...config[''], ...config.data };
  } catch {
    return {};
  }
}

const asList = (v) => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]);
const asText = (v) => (typeof v === 'string' ? v.trim() : '');

/**
 * Extracts a .rar. Names are checked so nothing lands outside `dir`, and the
 * sizes are added up first, so a small file can't fill the disk.
 */
async function unrar(file, dir) {
  const extractor = await createExtractorFromFile({
    filepath: file,
    targetPath: dir,
    filenameTransform(name) {
      const target = path.resolve(dir, name);
      if (!target.startsWith(path.resolve(dir) + path.sep)) throw new Error('That .rar has files that point outside it.');
      return path.relative(dir, target);
    },
  });
  const headers = [...extractor.getFileList().fileHeaders];
  if (headers.some((h) => h.flags.encrypted)) throw new Error('That .rar needs a password, so it can’t be added.');
  if (headers.reduce((total, h) => total + h.unpSize, 0) > MAX_UNZIPPED) throw new Error('That .rar is too large.');
  // Nothing is written until the list of files is read.
  const { files } = extractor.extract({ files: (h) => !h.flags.directory && !h.name.startsWith('__MACOSX') });
  for (const _ of files);
}

/** Remembers where a downloaded pack came from, so it can be shown as already added. */
export const SOURCE_FILE = '.redub-source.json';

/** Where ReDub downloaded a pack from, or null. */
export async function readOrigin(dir) {
  try {
    const origin = JSON.parse(await fs.readFile(path.join(dir, SOURCE_FILE), 'utf8'));
    return Number.isInteger(origin?.gamebanana) ? { gamebanana: origin.gamebanana } : null;
  } catch {
    return null;
  }
}

/** Reads one folder. Returns null when it isn't a dub pack at all. */
export async function readPack(dir) {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  // Only plain files directly in the folder can be referenced, so metadata
  // can't point at anything outside the pack.
  const files = entries.filter((e) => e.isFile()).map((e) => e.name);
  // Linux lists files in no particular order. This keeps lines that start together in the same order everywhere.
  files.sort((a, b) => (a.toLowerCase() < b.toLowerCase() ? -1 : 1));
  const byLower = new Map(files.map((f) => [f.toLowerCase(), f]));
  const find = (base, exts) => {
    for (const ext of exts) {
      const hit = byLower.get((base + ext).toLowerCase());
      if (hit) return hit;
    }
    return null;
  };
  const named = (name, exts) => {
    const hit = byLower.get(asText(name).toLowerCase());
    return hit && exts.includes(split(hit).ext) ? hit : null;
  };

  const video = find('dub_video', VIDEO);
  const infoFile = byLower.get('_pack_info.ini');
  if (!video && !infoFile) return null;

  const info = infoFile ? await readConfig(path.join(dir, infoFile)) : {};
  const icon = named(info.icon, IMAGE) ?? find('_icon', IMAGE) ?? find('icon', IMAGE);
  const filler = find('_pack_filler_image', IMAGE) ?? icon;

  const lines = [];
  for (const file of files) {
    const { base, ext } = split(file);
    if (!AUDIO.includes(ext) || base.startsWith('_')) continue;
    // Packs use either extension for a line's details.
    const metaFile = byLower.get(`${base}.txt`.toLowerCase()) ?? byLower.get(`${base}.ini`.toLowerCase());
    const meta = metaFile ? await readConfig(path.join(dir, metaFile)) : {};
    const times = asList(meta.dub_timestamps).filter((t) => typeof t === 'number' && t >= 0);
    if (!times.length) continue;
    const characters = asList(meta.dub_characters).map(asText).filter(Boolean);
    lines.push({
      audio: file,
      image: named(meta.image, IMAGE) ?? find(base, IMAGE) ?? filler,
      caption: asText(meta.caption),
      times: times.sort((a, b) => a - b),
      characters: characters.length ? characters : ['Unnamed'],
    });
  }
  lines.sort((a, b) => a.times[0] - b.times[0]);
  lines.forEach((line, i) => (line.id = i));

  let problem = null;
  if (!video) problem = 'This pack has no dub_video file.';
  else if (!lines.length) problem = 'None of the clips in this pack have dub timestamps.';

  return {
    origin: await readOrigin(dir),
    id: createHash('sha1').update(path.resolve(dir)).digest('hex').slice(0, 16),
    dir,
    title: asText(info.title) || path.basename(dir),
    authors: asList(info.authors).map(asText).filter(Boolean),
    readme: asText(info.readme),
    icon,
    video,
    backing: find('_backing_track', AUDIO),
    lines,
    added: (await fs.stat(dir)).birthtimeMs,
    problem,
  };
}

/** Finds packs in a folder, including packs nested inside wrapper folders. */
export async function findPacks(root, depth = 0) {
  let entries;
  try {
    entries = await fs.readdir(root, { withFileTypes: true });
  } catch {
    return [];
  }
  if (depth > 0) {
    const pack = await readPack(root);
    if (pack) return [pack];
  }
  if (depth >= MAX_DEPTH) return [];
  const folders = entries.filter((e) => e.isDirectory() && !e.name.startsWith('.'));
  const found = await Promise.all(folders.map((e) => findPacks(path.join(root, e.name), depth + 1)));
  return found.flat();
}

/** The parts of a pack that a client needs. Leaves out paths on this computer. */
export function publicPack({ dir, video, ...pack }) {
  return pack;
}

/** Every file a client is allowed to request from a pack. */
export function packFiles(pack) {
  return new Set([pack.icon, pack.backing, ...pack.lines.flatMap((l) => [l.audio, l.image])].filter(Boolean));
}

async function freeName(dir, name) {
  for (let n = 1; ; n++) {
    const target = path.join(dir, n === 1 ? name : `${name} (${n})`);
    try {
      await fs.access(target);
    } catch {
      return target;
    }
  }
}

/**
 * Extracts plain files only. Links are never created, and yauzl itself rejects
 * absolute and ".." names, so nothing can be written outside `dir`.
 */
async function unzip(file, dir) {
  const zip = await yauzl.openPromise(file);
  let total = 0;
  for await (const entry of zip.eachEntry()) {
    const type = (entry.externalFileAttributes >>> 16) & 0o170000;
    const isPlainFile = type === 0 || type === 0o100000;
    if (entry.fileName.endsWith('/') || entry.fileName.startsWith('__MACOSX/') || !isPlainFile) continue;
    total += entry.uncompressedSize;
    if (total > MAX_UNZIPPED) throw new Error('That .zip is too large.');
    const target = path.join(dir, entry.fileName);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await pipeline(await zip.openReadStreamPromise(entry), createWriteStream(target));
  }
}

/** Leaves only what a pack can use, so nobody's library ends up with a program someone slipped into one. */
async function tidy(dir) {
  const keep = [...AUDIO, ...IMAGE, ...VIDEO, ...DETAILS];
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const { name } = entry;
    // Windows reads desktop.ini by itself when a folder is opened.
    const useful = name === SOURCE_FILE || (keep.includes(split(name).ext) && name.toLowerCase() !== 'desktop.ini');
    if (!entry.isFile() || !useful) await fs.rm(path.join(dir, name), { recursive: true, force: true });
  }
}

const safeName = (name) => name.replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ').replace(/[. ]+$/, '').trim().slice(0, 120);

/**
 * Copies a folder, .zip or .rar into the library. Returns the title and new folder of each pack added.
 * `name` is used for a pack whose files sit at the top of the archive, and `origin` is saved with each pack.
 */
export async function importPack(source, library, { name: given, origin } = {}) {
  await fs.mkdir(library, { recursive: true });
  // Staged inside the library so the final rename stays on one drive.
  const staging = await fs.mkdtemp(path.join(library, '.import-'));
  try {
    const isDir = (await fs.stat(source)).isDirectory();
    const name = (given && safeName(given.replace(/\.(zip|rar)$/i, ''))) || (isDir ? path.basename(source) : split(path.basename(source)).base.trim());
    const inner = path.join(staging, name);
    if (isDir) {
      const relative = path.relative(path.resolve(source), path.resolve(library));
      if (!relative.startsWith('..') && !path.isAbsolute(relative)) {
        throw new Error('That folder contains your ReDub library.');
      }
      await fs.cp(source, inner, { recursive: true });
    } else if (split(source).ext === '.zip') {
      await unzip(source, inner);
    } else if (split(source).ext === '.rar') {
      await fs.mkdir(inner, { recursive: true });
      await unrar(source, inner).catch((error) => {
        throw error.message?.startsWith('That .rar') ? error : new Error('That .rar couldn’t be opened. It may be damaged.');
      });
    } else {
      throw new Error('Only folders, .zip and .rar files can be added. Extract other archives first.');
    }
    const packs = await findPacks(staging);
    if (!packs.length) throw new Error('No dub pack found in there. A pack needs a dub_video.ogv file.');
    const added = [];
    for (const pack of packs) {
      await tidy(pack.dir);
      if (origin) await fs.writeFile(path.join(pack.dir, SOURCE_FILE), JSON.stringify(origin));
      const dir = await freeName(library, path.basename(pack.dir));
      await fs.rename(pack.dir, dir);
      added.push({ title: pack.title, dir });
    }
    return added;
  } finally {
    await fs.rm(staging, { recursive: true, force: true });
  }
}
