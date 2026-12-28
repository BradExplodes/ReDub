import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { GameBanana } from './gamebanana.js';
import { HttpError, answer, download, pathParts, readJson, receiveFile, sendFile, sendJson, sendPage } from './http.js';
import { VideoCache, muxExport } from './media.js';
import { findPacks, packFiles, publicPack } from './packs.js';
import { Party } from './party.js';

const MAX_UPLOAD = 1024 ** 3;

/**
 * The app's own server. Only this computer can reach it.
 * Friends connect to a separate one (see party.js), which can't see the library.
 * `library` is where added packs go. Without it, packs can't be downloaded.
 * @param {{ packDirs: string[], library?: string, cacheDir: string, exportDir: string, partyDir: string, toolsDir: string, port?: number, tunnel?: Function, openPort?: Function, directAddress?: string, gamebanana?: object }} options
 */
export async function startServer({ packDirs, library, cacheDir, exportDir, partyDir, toolsDir, port = 0, tunnel, openPort, directAddress, gamebanana: gbOptions }) {
  const videos = new VideoCache(cacheDir);
  const exports = new Map();
  let packs = new Map();
  let origin;

  async function scan() {
    const found = (await Promise.all(packDirs.map((d) => findPacks(d)))).flat();
    packs = new Map(found.map((p) => [p.id, p]));
  }

  function getPack(id) {
    const pack = packs.get(id);
    if (!pack || pack.problem) throw new HttpError(404, 'Pack not found');
    return pack;
  }

  const gamebanana = library ? new GameBanana({ library, cacheDir, ...gbOptions }) : null;
  const party = new Party({ videos, getPack, dir: partyDir, toolsDir, tunnel, openPort, directAddress, library, refresh: scan, gamebanana });

  async function handleGameBanana(req, res, [kind, id, action, ...rest]) {
    if (!gamebanana) throw new HttpError(404, 'Not found');
    const query = new URL(req.url, origin).searchParams;
    if (req.method === 'POST') {
      if (kind !== 'downloads' || !id) throw new HttpError(404, 'Not found');
      if (!action) gamebanana.download(id, (await readJson(req)).name);
      else if (action === 'cancel') gamebanana.cancel(id);
      else if (action === 'dismiss') gamebanana.dismiss(id);
      else throw new HttpError(404, 'Not found');
      return sendJson(res, gamebanana.status());
    }
    if (kind === 'categories') return sendJson(res, await gamebanana.categories());
    if (kind === 'packs' && !id) {
      const [page, sort, category, search] = ['page', 'sort', 'category', 'search'].map((k) => query.get(k) ?? '');
      return sendJson(res, await gamebanana.list({ page: Number(page) || 1, sort, category, search }));
    }
    if (kind === 'packs') return sendJson(res, await gamebanana.details(id));
    if (kind === 'downloads') return sendJson(res, gamebanana.status());
    if (kind === 'images') return sendFile(req, res, await gamebanana.image([id, action, ...rest].filter(Boolean)), { 'Cache-Control': 'max-age=86400' });
    throw new HttpError(404, 'Not found');
  }

  async function exportDub(req, pack) {
    const { file } = await videos.prepare(pack);
    if (!file) throw new HttpError(409, 'The video is still being converted.');
    const id = randomUUID();
    const wav = path.join(exportDir, `${id}.wav`);
    const output = path.join(exportDir, `${id}.mp4`);
    try {
      await receiveFile(req, wav, MAX_UPLOAD);
      await muxExport(file, wav, output);
    } finally {
      await fs.rm(wav, { force: true });
    }
    exports.set(id, { output, title: pack.title });
    return { url: `/exports/${id}` };
  }

  /** Other websites must not be able to reach this server through the browser. */
  function checkCaller(req) {
    if (req.headers.host !== new URL(origin).host) throw new HttpError(403, 'Forbidden');
    if (req.headers.origin && req.headers.origin !== origin) throw new HttpError(403, 'Forbidden');
  }

  async function handle(req, res) {
    checkCaller(req);
    const parts = pathParts(req.url);
    const [area, id, action, file] = parts;
    if (area === 'party') return party.handleLocal(req, res, parts.slice(1));
    if (area === 'gamebanana') return handleGameBanana(req, res, parts.slice(1));

    if (req.method === 'POST') {
      if (area === 'packs' && action === 'export') return sendJson(res, await exportDub(req, getPack(id)));
      throw new HttpError(404, 'Not found');
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Method not allowed');

    if (area === 'packs' && !id) {
      await scan();
      return sendJson(res, [...packs.values()].map(publicPack));
    }
    if (area === 'packs' && action === 'prepare') {
      const { file: ready, progress, error } = await videos.prepare(getPack(id));
      return sendJson(res, { ready: Boolean(ready), progress, error });
    }
    if (area === 'packs' && action === 'video') {
      const { file: ready } = await videos.prepare(getPack(id));
      if (!ready) throw new HttpError(409, 'Not ready');
      return sendFile(req, res, ready);
    }
    if (area === 'packs' && action === 'files') {
      const pack = packs.get(id);
      if (!pack || !packFiles(pack).has(file)) throw new HttpError(404, 'Not found');
      return sendFile(req, res, path.join(pack.dir, file));
    }
    if (area === 'exports' && exports.has(id)) {
      const { output, title } = exports.get(id);
      return sendFile(req, res, output, download(title));
    }
    return sendPage(req, res, parts);
  }

  const server = http.createServer(answer(handle));
  server.on('upgrade', (req, socket, head) => {
    try {
      checkCaller(req);
      if (pathParts(req.url).join('/') !== 'party/socket') throw new HttpError(404, 'Not found');
    } catch {
      socket.destroy();
      return;
    }
    party.upgradeLocal(req, socket, head);
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  origin = `http://127.0.0.1:${server.address().port}`;

  for (const dir of [exportDir, partyDir]) {
    await fs.rm(dir, { recursive: true, force: true });
    await fs.mkdir(dir, { recursive: true });
  }
  await scan();
  return {
    origin,
    async close() {
      await party.close();
      server.close();
      server.closeAllConnections();
    },
  };
}
