// Small HTTP helpers shared by the app's own server and the lobby that friends connect to.
import { createReadStream, createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const PUBLIC = path.join(import.meta.dirname, '..', 'public');
const CSP =
  "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";
export const TYPES = {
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
  '.m4a': 'audio/mp4',
  '.mp4': 'video/mp4',
};

/** An error whose message is written for the person playing. */
export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export async function sendFile(req, res, file, headers = {}) {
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

export const sendJson = (res, data, status = 200) =>
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(data));

/** The path as decoded parts, so `/a/b%20c` becomes ['a', 'b c']. */
export function pathParts(url) {
  try {
    return new URL(url, 'http://localhost').pathname.split('/').filter(Boolean).map(decodeURIComponent);
  } catch {
    throw new HttpError(400, 'Bad request');
  }
}

/** Saves a request's body, and stops it if it's too big. */
export async function receiveFile(req, file, max) {
  let size = 0;
  const limit = new Transform({
    transform(chunk, _, done) {
      size += chunk.length;
      if (size > max) done(new HttpError(413, 'That recording is too large.'));
      else done(null, chunk);
    },
  });
  await pipeline(req, limit, createWriteStream(file));
}

export async function readJson(req, max = 10000) {
  let text = '';
  for await (const chunk of req) {
    text += chunk;
    if (text.length > max) throw new HttpError(413, 'Too large');
  }
  try {
    return JSON.parse(text) ?? {};
  } catch {
    throw new HttpError(400, 'Bad request');
  }
}

/** Headers that make a browser save a finished dub instead of opening it. */
export function download(title) {
  const name = `${title.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')} - ReDub.mp4`;
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`);
  return { 'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename*=UTF-8''${encoded}` };
}

/** The page itself. Friends in a browser get the same one, marked so it only offers the lobby. */
export async function sendPage(req, res, parts, { visitor = false } = {}) {
  const target = path.resolve(PUBLIC, parts.join('/') || 'index.html');
  if (!target.startsWith(PUBLIC + path.sep)) throw new HttpError(404, 'Not found');
  const headers = { 'Content-Security-Policy': CSP };
  if (!visitor || path.basename(target) !== 'index.html') {
    await sendFile(req, res, target, headers);
    return;
  }
  const html = await fs.readFile(target, 'utf8');
  res
    .writeHead(200, { ...headers, 'Content-Type': TYPES['.html'], 'Cache-Control': 'no-cache' })
    .end(html.replace('<html lang="en">', '<html lang="en" class="visitor">'));
}

/** Wraps a request handler so errors are answered as JSON. Unexpected ones are logged, not shown. */
export function answer(handle) {
  return (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    handle(req, res).catch((error) => {
      if (!error.status) console.error(error);
      if (res.headersSent) res.destroy();
      else sendJson(res, { error: error.status ? error.message : 'Something went wrong.' }, error.status ?? 500);
    });
  };
}
