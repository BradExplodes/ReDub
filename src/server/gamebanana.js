// Finding and downloading dub packs from GameBanana, where most Choicer Voicer packs are shared.
// Only the app's own server uses this. Friends in a lobby can't reach it.
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { HttpError } from './http.js';
import { importPack, readOrigin } from './packs.js';

const DUB_MODE = 44064; // The Choicer Voicer's "Dub Mode" category
const COMPILATIONS = 31833; // zips with several packs in them
const PER_PAGE = 30;
const SORTS = { popular: 'Generic_MostDownloaded', newest: 'Generic_Newest', liked: 'Generic_MostLiked' };
const KEEP_LISTS = 10 * 60 * 1000;
const KEEP_IMAGES = 14 * 24 * 60 * 60 * 1000;
const MAX_DOWNLOAD = 4 * 1024 ** 3;
const AT_ONCE = 2;
const AGENT = 'ReDub/0.1';

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
/** GameBanana descriptions are HTML. Only their words are shown. */
export function plainText(html = '', max = 1600) {
  const text = String(html)
    .replace(/<(br|\/p|\/div|\/li|\/h\d)\b[^>]*>/gi, '\n')
    .replace(/<li\b[^>]*>/gi, '• ')
    .replace(/<[^>]*>/g, '')
    .replace(/&(#x?[\da-f]+|\w+);/gi, (whole, code) => {
      if (code[0] !== '#') return ENTITIES[code.toLowerCase()] ?? whole;
      const n = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : Number(code.slice(1));
      return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : '';
    })
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return text.length > max ? `${text.slice(0, max).trimEnd()}…` : text;
}

/**
 * @param {{ library: string, cacheDir: string, api?: string, images?: string }} options
 * `api` and `images` are only changed by tests, which use a stand-in for GameBanana.
 */
export class GameBanana {
  constructor({ library, cacheDir, api = 'https://gamebanana.com/apiv11', images = 'https://images.gamebanana.com' }) {
    this.library = library;
    this.imageDir = path.join(cacheDir, 'gamebanana');
    this.api = api;
    this.images = images;
    this.lists = new Map(); // url -> { at, data }
    this.jobs = new Map(); // GameBanana id -> download
    this.running = new Set(); // keep the slot and temp file until cancellation finishes
    this.cleaned = Promise.all([this.cleanImages(), this.cleanLeftovers()]);
  }

  /** Downloads and imports that were cut short when ReDub last closed. */
  async cleanLeftovers() {
    const names = await fs.readdir(this.library).catch(() => []);
    for (const name of names) {
      if (/^\.(download-\d+\.(zip|rar)|import-\w+)$/.test(name)) await fs.rm(path.join(this.library, name), { recursive: true, force: true }).catch(() => {});
    }
  }

  async get(url, signal) {
    let response;
    try {
      const timeout = AbortSignal.timeout(20000);
      response = await fetch(url, {
        headers: { 'user-agent': AGENT, accept: 'application/json' },
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
    } catch {
      throw new HttpError(502, 'Couldn’t reach GameBanana. Check your internet connection.');
    }
    if (!response.ok) throw new HttpError(502, `GameBanana didn’t answer (${response.status}). Try again in a moment.`);
    return response.json();
  }

  /** Lists don't change by the minute, and GameBanana is shared by everyone. */
  async remembered(url) {
    const kept = this.lists.get(url);
    if (kept && Date.now() - kept.at < KEEP_LISTS) return kept.data;
    const data = await this.get(url);
    this.lists.set(url, { at: Date.now(), data });
    if (this.lists.size > 200) this.lists.delete(this.lists.keys().next().value);
    return data;
  }

  async categories() {
    const subs = await this.remembered(`${this.api}/Mod/Categories?_idCategoryRow=${DUB_MODE}&_sSort=a_to_z&_bShowEmpty=false`);
    return [
      ...subs.filter((c) => c._nItemCount > 0).map((c) => ({ id: c._idRow, name: c._sName })),
      { id: COMPILATIONS, name: 'Compilations' },
    ];
  }

  /** One page of packs. `category` is one from categories(), or empty for every dub pack. */
  async list({ page = 1, sort = 'popular', category, search = '' }) {
    const query = new URLSearchParams({ _nPage: Math.max(1, Math.floor(page) || 1), _nPerpage: PER_PAGE, _sSort: SORTS[sort] ?? SORTS.popular });
    const allowed = [DUB_MODE, COMPILATIONS, ...(await this.categories()).map((c) => c.id)];
    query.set('_aFilters[Generic_Category]', allowed.includes(Number(category)) ? Number(category) : DUB_MODE);
    // Commas separate a filter's parts, so they can't be searched for.
    const words = String(search).replace(/,/g, ' ').trim().slice(0, 80);
    if (words) query.set('_aFilters[Generic_Name]', `contains,${words}`);
    const data = await this.remembered(`${this.api}/Mod/Index?${query}`);
    const records = (data._aRecords ?? []).filter((r) => r._sModelName === 'Mod');
    const [installed, kinds] = await Promise.all([this.installed(), this.fileKinds(records.map((r) => r._idRow))]);
    return {
      total: data._aMetadata?._nRecordCount ?? 0,
      perPage: PER_PAGE,
      packs: records.map((r) => ({ ...this.summary(r, installed), archive: kinds.get(r._idRow) ?? 'zip' })),
    };
  }

  /**
   * What kind of file each pack comes in: 'zip', 'rar', or another archive ReDub can't open, like '7z'.
   * One request covers a whole page. If it fails, the packs are assumed to be ones ReDub can open.
   */
  async fileKinds(ids) {
    const kinds = new Map();
    if (!ids.length) return kinds;
    try {
      const rows = await this.remembered(`${this.api}/Mod/Multi?_csvRowIds=${ids.join(',')}&_csvProperties=_idRow,_aFiles`);
      for (const row of Array.isArray(rows) ? rows : []) kinds.set(row._idRow, archiveOf(row._aFiles));
    } catch {
      // The download explains itself if it turns out to be something else.
    }
    return kinds;
  }

  summary(r, installed) {
    return {
      id: r._idRow,
      name: String(r._sName ?? ''),
      author: String(r._aSubmitter?._sName ?? ''),
      category: String(r._aSubCategory?._sName ?? ''),
      image: this.imageOf(r._aPreviewMedia, '_sFile530'),
      likes: r._nLikeCount ?? 0,
      views: r._nViewCount ?? 0,
      updated: (r._tsDateUpdated || r._tsDateModified || r._tsDateAdded || 0) * 1000,
      mature: r._sInitialVisibility !== undefined && r._sInitialVisibility !== 'show',
      url: `https://gamebanana.com/mods/${r._idRow}`,
      installed: installed.has(r._idRow),
    };
  }

  /** The address of a preview picture, through this server, since the page only shows its own pictures. */
  imageOf(media, size) {
    const image = media?._aImages?.[0];
    if (!image) return null;
    const file = image[size] ?? image._sFile;
    const base = String(image._sBaseUrl ?? '');
    if (!base.startsWith(`${this.images}/`) || !/^[\w.-]+$/.test(file ?? '')) return null;
    return `/gamebanana/images/${base.slice(this.images.length + 1)}/${file}`;
  }

  async details(id) {
    const [profile, files] = await Promise.all([
      this.remembered(`${this.api}/Mod/${Number(id)}/ProfilePage`),
      this.remembered(`${this.api}/Mod/${Number(id)}/DownloadPage`),
    ]);
    const zip = pickArchive(files._aFiles);
    const credits = (profile._aCredits ?? []).flatMap((group) => (group._aAuthors ?? []).map((a) => a._sName)).filter(Boolean);
    return {
      ...this.summary({ ...profile, _sModelName: 'Mod' }, await this.installed()),
      category: profile._aCategory?._idRow === DUB_MODE ? '' : String(profile._aCategory?._sName ?? ''),
      image: this.imageOf(profile._aPreviewMedia, '_sFile800') ?? this.imageOf(profile._aPreviewMedia, '_sFile530'),
      text: plainText(profile._sText),
      licence: plainText(profile._sLicense, 300),
      ratings: Object.values(profile._aContentRatings ?? {}).map(String),
      credits: [...new Set(credits)],
      downloads: profile._nDownloadCount ?? 0,
      size: zip?._nFilesize ?? 0,
      archive: archiveOf(files._aFiles),
      problem: zip ? null : cantOpen(archiveOf(files._aFiles)),
    };
  }

  // ---- Pictures ----

  /** Saves a preview picture the first time it's shown. Returns where it is on this computer. */
  async image(parts) {
    const where = parts.join('/');
    if (!/^img\/[\w/.-]+\.(jpe?g|png|webp|gif)$/i.test(where) || where.includes('..')) throw new HttpError(404, 'Not found');
    const file = path.join(this.imageDir, `${createHash('sha1').update(where).digest('hex')}${path.extname(where).toLowerCase()}`);
    if (await fs.stat(file).catch(() => null)) return file;
    let response;
    try {
      response = await fetch(`${this.images}/${where}`, { headers: { 'user-agent': AGENT }, signal: AbortSignal.timeout(20000) });
    } catch {
      throw new HttpError(502, 'Couldn’t reach GameBanana.');
    }
    if (!response.ok) throw new HttpError(404, 'Not found');
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > 5 * 1024 ** 2) throw new HttpError(404, 'Not found');
    await fs.mkdir(this.imageDir, { recursive: true });
    const part = `${file}.${process.pid}.part`;
    await fs.writeFile(part, bytes);
    await fs.rename(part, file).catch(() => fs.rm(part, { force: true }));
    return file;
  }

  async cleanImages() {
    const names = await fs.readdir(this.imageDir).catch(() => []);
    for (const name of names) {
      const file = path.join(this.imageDir, name);
      const stat = await fs.stat(file).catch(() => null);
      if (stat && Date.now() - stat.mtimeMs > KEEP_IMAGES) await fs.rm(file, { force: true });
    }
  }

  // ---- Downloading ----

  /** GameBanana ids of the packs already in the library. */
  async installed() {
    const ids = new Set();
    const folders = await fs.readdir(this.library, { withFileTypes: true }).catch(() => []);
    await Promise.all(
      folders
        .filter((f) => f.isDirectory() && !f.name.startsWith('.'))
        .map(async (f) => {
          const origin = await readOrigin(path.join(this.library, f.name));
          if (origin) ids.add(origin.gamebanana);
        }),
    );
    return ids;
  }

  status() {
    return [...this.jobs.values()].map(({ id, name, state, received, size, error, titles }) => ({ id, name, state, received, size, error, titles }));
  }

  /** Starts downloading a pack. Progress is in status(). */
  download(id, name = '') {
    id = Number(id);
    if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, 'Bad request');
    const old = this.jobs.get(id);
    if (old && ['waiting', 'downloading', 'adding'].includes(old.state)) return;
    const job = { id, name: String(name).slice(0, 200), state: 'waiting', received: 0, size: 0, error: null, titles: [], stop: new AbortController() };
    this.jobs.set(id, job);
    this.next();
  }

  /**
   * Downloads a pack and waits for it, for a lobby that needs it now.
   * `report(received, size)` follows along. Resolves with the new pack folders.
   */
  async fetchAndWait(id, name, report) {
    this.download(id, name);
    // The pack browser can dismiss a finished download between lobby progress updates.
    const job = this.jobs.get(Number(id));
    for (;;) {
      if (job.stop.signal.aborted) throw new HttpError(409, 'The download was cancelled.');
      report?.(job.received, job.size);
      if (job.state === 'done') {
        if (this.jobs.get(job.id) === job) this.jobs.delete(job.id);
        return job.dirs;
      }
      if (job.state === 'failed') throw new HttpError(502, job.error);
      await new Promise((r) => setTimeout(r, 300));
    }
  }

  cancel(id) {
    const job = this.jobs.get(Number(id));
    if (!job || !['waiting', 'downloading'].includes(job.state)) return;
    this.jobs.delete(job.id);
    job.stop.abort();
  }

  /** Forgets finished downloads once the page has seen them. */
  dismiss(id) {
    const job = this.jobs.get(Number(id));
    if (job && ['done', 'failed', 'cancelled'].includes(job.state)) this.jobs.delete(job.id);
  }

  next() {
    for (const job of this.jobs.values()) {
      if (this.running.size >= AT_ONCE) break;
      if (job.state !== 'waiting' || this.running.has(job.id)) continue;
      this.running.add(job.id);
      job.state = 'downloading';
      this.fetchPack(job)
        .then((titles) => {
          job.titles = titles;
          job.state = 'done';
        })
        .catch((error) => {
          if (!job.stop.signal.aborted) {
            job.state = 'failed';
            job.error = error.status || error.forPlayer ? error.message : 'The download failed. Try again.';
            if (!error.status && !error.forPlayer) console.error(error);
          }
        })
        .finally(() => {
          this.running.delete(job.id);
          this.next();
        });
    }
  }

  async fetchPack(job) {
    const files = await this.get(`${this.api}/Mod/${job.id}/DownloadPage`, job.stop.signal);
    const zip = pickArchive(files._aFiles);
    if (!zip) throw new HttpError(404, cantOpen(archiveOf(files._aFiles)));
    const url = new URL(String(zip._sDownloadUrl));
    if (url.origin !== new URL(this.api).origin) throw new HttpError(502, 'That download isn’t on GameBanana.');
    job.size = Number(zip._nFilesize) || 0;
    if (job.size > MAX_DOWNLOAD) throw new HttpError(413, 'That pack is too large.');

    await fs.mkdir(this.library, { recursive: true });
    const file = path.join(this.library, `.download-${job.id}${/\.rar$/i.test(zip._sFile) ? '.rar' : '.zip'}`);
    try {
      let response;
      try {
        response = await fetch(url, { headers: { 'user-agent': AGENT }, signal: job.stop.signal });
      } catch (error) {
        if (job.stop.signal.aborted) throw error;
        throw new HttpError(502, 'Couldn’t reach GameBanana. Check your internet connection.');
      }
      if (!response.ok || !response.body) throw new HttpError(502, `GameBanana didn’t send the pack (${response.status}).`);
      job.size = Number(response.headers.get('content-length')) || job.size;
      const md5 = createHash('md5');
      const count = new Transform({
        transform(chunk, _, done) {
          job.received += chunk.length;
          md5.update(chunk);
          done(job.received > MAX_DOWNLOAD ? new HttpError(413, 'That pack is too large.') : null, chunk);
        },
      });
      await pipeline(Readable.fromWeb(response.body), count, createWriteStream(file), { signal: job.stop.signal }).catch((error) => {
        if (job.stop.signal.aborted || error.status) throw error;
        throw new HttpError(502, 'The download was interrupted. Try again.');
      });
      job.stop.signal.throwIfAborted();
      const expected = String(zip._sMd5Checksum ?? '').toLowerCase();
      if (expected && md5.digest('hex') !== expected) throw new HttpError(502, 'The download was damaged. Try again.');

      job.state = 'adding';
      const added = await importPack(file, this.library, { name: job.name || zip._sFile, origin: { gamebanana: job.id, version: String(zip._sVersion ?? '') } }).catch((error) => {
        error.forPlayer = true;
        throw error;
      });
      job.dirs = added.map((p) => p.dir);
      return added.map((p) => p.title);
    } finally {
      await fs.rm(file, { force: true });
    }
  }
}

/** The kind of file a pack comes in. ReDub can add 'zip' and 'rar'. */
function archiveOf(files = []) {
  const picked = pickArchive(files);
  if (picked) return /\.rar$/i.test(picked._sFile) ? 'rar' : 'zip';
  const kinds = files.map((f) => /\.(\w+)$/.exec(f._sFile ?? '')?.[1]?.toLowerCase()).filter(Boolean);
  return kinds[0] ?? 'none';
}

const cantOpen = (kind) =>
  kind === 'none' ? 'This one has nothing to download.' : `This pack is a .${kind} file. ReDub can only add .zip and .rar packs.`;

/** Packs come as one .zip or .rar. If there are several, the biggest is the pack and the rest are extras. */
function pickArchive(files = []) {
  const zips = files.filter((f) => /\.(zip|rar)$/i.test(f._sFile ?? '') && f._sDownloadUrl);
  return zips.sort((a, b) => (b._nFilesize ?? 0) - (a._nFilesize ?? 0))[0] ?? null;
}
