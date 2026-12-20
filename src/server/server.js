import { randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { findPacks, packFiles, publicPack } from './packs.js';
import { VideoCache, muxExport } from './media.js';

const PUBLIC = path.join(import.meta.dirname, '..', 'public');
const MAX_UPLOAD = 1024 ** 3;
const CSP = "default-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.mp4': 'video/mp4',
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function sendFile(req, res, file, headers = {}) {
  const stat = await fs.stat(file).catch(() => null);
  if (!stat?.isFile()) throw new HttpError(404, 'Not found');
  const base = {
    'Content-Type': TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-cache',
    ...headers,
  };
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
  let start = 0;
  let end = stat.size - 1;
  if (range && (range[1] || range[2])) {
    if (range[1]) {
      start = Number(range[1]);
      if (range[2]) end = Math.min(end, Number(range[2]));
    } else {
      start = Math.max(0, stat.size - Number(range[2]));
    }
    if (start > end) {
      res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` }).end();
      return;
    }
    res.writeHead(206, { ...base, 'Content-Length': end - start + 1, 'Content-Range': `bytes ${start}-${end}/${stat.size}` });
  } else {
    res.writeHead(200, { ...base, 'Content-Length': stat.size });
  }
  if (req.method === 'HEAD' || !stat.size) {
    res.end();
    return;
  }
  // Video players drop connections whenever they seek, which is not an error.
  await pipeline(createReadStream(file, { start, end }), res).catch(() => {});
}

const sendJson = (res, data, status = 200) =>
  res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(data));

/** @param {{ packDirs: string[], cacheDir: string, exportDir: string, port?: number }} options */
export async function startServer({ packDirs, cacheDir, exportDir, port = 0 }) {
  const videos = new VideoCache(cacheDir);
  const exports = new Map();
  let packs = new Map();
  let origin;

  async function scan() {
    const found = (await Promise.all(packDirs.map((d) => findPacks(d)))).flat();
    found.sort((a, b) => a.title.localeCompare(b.title));
    packs = new Map(found.map((p) => [p.id, p]));
  }

  function getPack(id) {
    const pack = packs.get(id);
    if (!pack || pack.problem) throw new HttpError(404, 'Pack not found');
    return pack;
  }

  async function exportDub(req, pack) {
    const { file } = await videos.prepare(pack);
    if (!file) throw new HttpError(409, 'The video is still being converted.');
    const id = randomUUID();
    const wav = path.join(exportDir, `${id}.wav`);
    const output = path.join(exportDir, `${id}.mp4`);
    let size = 0;
    const limit = new Transform({
      transform(chunk, _, done) {
        size += chunk.length;
        if (size > MAX_UPLOAD) done(new HttpError(413, 'That recording is too large.'));
        else done(null, chunk);
      },
    });
    try {
      await pipeline(req, limit, createWriteStream(wav));
      await muxExport(file, wav, output);
    } finally {
      await fs.rm(wav, { force: true });
    }
    exports.set(id, { output, name: `${pack.title.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')} - ReDub.mp4` });
    return { url: `/exports/${id}` };
  }

  async function handle(req, res) {
    // Other websites must not be able to reach this server through the browser.
    if (req.headers.host !== new URL(origin).host) throw new HttpError(403, 'Forbidden');
    if (req.headers.origin && req.headers.origin !== origin) throw new HttpError(403, 'Forbidden');
    res.setHeader('X-Content-Type-Options', 'nosniff');

    let parts;
    try {
      parts = new URL(req.url, origin).pathname.split('/').filter(Boolean).map(decodeURIComponent);
    } catch {
      throw new HttpError(400, 'Bad request');
    }
    const [area, id, action, file] = parts;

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
      const { output, name } = exports.get(id);
      const encoded = encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`);
      return sendFile(req, res, output, { 'Content-Disposition': `attachment; filename*=UTF-8''${encoded}` });
    }

    const target = path.resolve(PUBLIC, parts.join('/') || 'index.html');
    if (!target.startsWith(PUBLIC + path.sep)) throw new HttpError(404, 'Not found');
    return sendFile(req, res, target, { 'Content-Security-Policy': CSP });
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((error) => {
      if (!error.status) console.error(error);
      if (res.headersSent) res.destroy();
      else sendJson(res, { error: error.status ? error.message : 'Something went wrong.' }, error.status ?? 500);
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  origin = `http://127.0.0.1:${server.address().port}`;

  await fs.rm(exportDir, { recursive: true, force: true });
  await fs.mkdir(exportDir, { recursive: true });
  await scan();
  return { origin, close: () => server.close() };
}
