// Multiplayer networking. The page always talks to its own server at /party/...
// When you host, that is answered here. When you join, it's passed on to the host's computer.
// Friends reach the host through a second server that only offers the lobby, never the library.
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { WebSocket, WebSocketServer } from 'ws';
import { PROTOCOL } from '../public/protocol.js';
import { HttpError, TYPES, answer, download, pathParts, readJson, receiveFile, sendFile, sendJson, sendPage } from './http.js';
import { Lobby } from './lobby.js';
import { encodeSound, muxExport } from './media.js';
import { packFiles, publicPack } from './packs.js';
import { openTunnel } from './tunnel.js';

const DIRECT_PORT = 47614;
const MAX_TAKE = 60 * 1024 ** 2;
const MAX_FINAL = 1024 ** 3;
const GRACE = 30000; // time to come back after losing connection in the lobby
const TOKEN = 'x-redub-player';
const VERSIONS = 'You and the host have different versions of ReDub. Update both to play together.';
const HOST_LEFT = 'The host closed the lobby.';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function send(ws, message) {
  if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
}

/** Turns whatever a friend pasted into an address: a link, a code, or the host's own IP address. */
export function parseInvite(text) {
  const value = String(text ?? '').trim().toLowerCase().replace(/\s+/g, '-');
  if (/^[a-z0-9]+(-[a-z0-9]+)+$/.test(value)) return `https://${value}.trycloudflare.com`;
  try {
    const direct = /^(?:http:\/\/)?([a-z0-9.-]+)(?::(\d{1,5}))?\/?$/.exec(value);
    if (direct && !value.includes('trycloudflare.com')) return new URL(`http://${direct[1]}:${direct[2] ?? DIRECT_PORT}`).origin;
    const url = new URL(value.includes('://') ? value : `https://${value}`);
    if (['http:', 'https:'].includes(url.protocol)) return url.origin;
  } catch {
    // falls through to the message below
  }
  throw new HttpError(400, 'That doesn’t look like a ReDub link or code.');
}

/** This computer's addresses on the local network, Tailscale and so on. */
function ownAddresses() {
  const found = Object.entries(os.networkInterfaces()).flatMap(([name, list]) =>
    list.filter((a) => a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.')).map((a) => ({ name, address: a.address })),
  );
  // Virtual machines' networks come last, because friends are never on them.
  const virtual = ({ name }) => /vethernet|virtualbox|vmware|docker|wsl/i.test(name);
  return found.sort((a, b) => virtual(a) - virtual(b)).map((a) => a.address);
}

export class Party {
  /** Tests pass their own `tunnel`, so they don't need the internet. */
  constructor({ videos, getPack, dir, toolsDir, tunnel = openTunnel }) {
    Object.assign(this, { videos, getPack, dir, toolsDir, tunnel });
    this.sockets = new Map(); // player id -> socket
    this.wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
    setInterval(() => this.#checkSockets(), 15000).unref();
  }

  // ---- Hosting ----

  async host({ direct = false, sameTime = false } = {}) {
    await this.close();
    this.lobby = new Lobby(() => this.#changed());
    this.lobby.sameTime = Boolean(sameTime);
    await this.#openDoor(direct ? 'direct' : 'link');
  }

  /** Starts the server friends connect to, and the link to it if there is one. */
  async #openDoor(kind) {
    const { lobby } = this;
    this.closing?.abort();
    this.server?.close();
    const server = http.createServer(answer((req, res) => this.#handleGuest(req, res)));
    server.on('upgrade', (req, socket, head) => {
      // A page on another website must not be able to join through someone's browser.
      const from = req.headers.origin;
      if (pathParts(req.url).join('/') !== 'party/socket' || (from && URL.parse(from)?.host !== req.headers.host)) socket.destroy();
      else this.wss.handleUpgrade(req, socket, head, (ws) => this.#connected(ws, false));
    });
    const listen = (port, address) =>
      new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, address, resolve);
      });
    this.server = server;
    if (kind === 'direct') {
      await listen(DIRECT_PORT, '0.0.0.0').catch(() => listen(0, '0.0.0.0'));
      const { port } = server.address();
      const codes = ownAddresses().map((a) => (port === DIRECT_PORT ? a : `${a}:${port}`));
      this.link = { kind, status: 'open', code: codes[0] ?? `127.0.0.1:${port}`, others: codes.slice(1, 4) };
      this.#changed();
      return;
    }
    this.link = { kind, status: 'opening' };
    await listen(0, '127.0.0.1');
    const closing = (this.closing = new AbortController());
    this.tunnel({
      port: server.address().port,
      dir: this.toolsDir,
      signal: closing.signal,
      report: (link) => {
        if (this.lobby !== lobby || closing.signal.aborted) return;
        this.link = { kind, ...link };
        if (link.url) this.link.code = new URL(link.url).host.replace('.trycloudflare.com', '');
        this.#changed();
      },
    });
  }

  /** Ends whatever is running: your own lobby, or your place in someone else's. */
  close() {
    return (this.goodbye = Promise.resolve(this.goodbye).catch(() => {}).then(() => this.#close()));
  }

  async #close() {
    const { server, sockets, closing } = this;
    this.remote = null;
    this.lobby = null;
    this.server = null;
    this.sockets = new Map();
    // The link stays open until everyone has heard the goodbye, or has had long enough to.
    const heard = [...sockets.values()].map((ws) => {
      const gone = new Promise((resolve) => ws.once('close', resolve));
      send(ws, { type: 'closed', reason: HOST_LEFT });
      ws.close();
      return gone;
    });
    await Promise.race([Promise.all(heard), wait(2000)]);
    closing?.abort();
    if (!server) return;
    server.close();
    server.closeAllConnections();
    this.sound = null;
    await fs.rm(this.dir, { recursive: true, force: true });
    await fs.mkdir(this.dir, { recursive: true });
  }

  async #choosePack(id) {
    const { lobby } = this;
    const pack = this.getPack(id);
    lobby.choosePack(pack);
    const key = lobby.packKey;
    // Once for this computer, then a smaller copy so friends aren't waiting on the host's upload speed.
    for (const [size, from, part] of [['full', 0, 0.6], ['light', 0.6, 0.4]]) {
      for (;;) {
        const job = await this.videos.prepare(pack, size);
        if (this.lobby !== lobby || lobby.packKey !== key) return;
        lobby.video = job.error
          ? { progress: 0, ready: false, error: job.error }
          : { progress: from + part * job.progress, ready: Boolean(job.file) && size === 'light' };
        this.#changed();
        if (job.error) return;
        if (job.file) break;
        await wait(400);
      }
    }
  }

  // ---- Messages ----

  /** Sends everyone the new state, at most about 30 times a second. */
  #changed() {
    this.pending ??= setTimeout(() => this.#sendState(), 30);
  }

  #sendState() {
    clearTimeout(this.pending);
    this.pending = null;
    if (!this.lobby) return;
    const state = this.lobby.state();
    for (const p of this.lobby.players) this.#tell(p, { type: 'state', you: p.id, link: this.link, ...state });
  }

  #tell(player, message) {
    send(this.sockets.get(player.id), message);
  }

  #tellOthers(player, message) {
    for (const p of this.lobby.players) if (p !== player) this.#tell(p, message);
  }

  #connected(ws, host) {
    const { lobby } = this;
    let player;
    ws.alive = true;
    ws.on('pong', () => (ws.alive = true));
    ws.on('error', () => {});
    const hello = setTimeout(() => !player && ws.close(), 10000);
    ws.on('close', () => {
      clearTimeout(hello);
      if (!player || this.lobby !== lobby || this.sockets.get(player.id) !== ws) return;
      this.sockets.delete(player.id);
      if (!lobby.players.includes(player)) return;
      lobby.disconnect(player);
      setTimeout(() => {
        if (this.lobby !== lobby || player.connected) return;
        if (player.host) this.close();
        else if (lobby.phase === 'lobby') lobby.leave(player);
      }, GRACE).unref();
    });
    ws.on('message', (data) => {
      let message;
      try {
        message = JSON.parse(data);
      } catch {
        return;
      }
      if (!message || typeof message !== 'object' || this.lobby !== lobby) return;
      if (message.type === 'ping') {
        send(ws, { type: 'pong' });
      } else if (player) {
        this.#message(player, message);
      } else if (message.type === 'hello') {
        try {
          if (message.protocol !== PROTOCOL) throw new Error(VERSIONS);
          player = lobby.join({ name: message.name, token: message.token, host });
        } catch (error) {
          send(ws, { type: 'closed', reason: error.message });
          ws.close();
          return;
        }
        this.sockets.get(player.id)?.close();
        this.sockets.set(player.id, ws);
        send(ws, { type: 'welcome', id: player.id, token: player.token });
      }
    });
  }

  #message(player, message) {
    const { lobby } = this;
    const { type } = message;
    if (type === 'leave') {
      if (player.host) {
        this.close();
        return;
      }
      lobby.leave(player);
      this.sockets.get(player.id)?.close();
    } else if (type === 'cue' && player === lobby.leader && ['listen', 'record'].includes(message.mode)) {
      const lead = Math.min(5, Math.max(0, Number(message.lead) || 0));
      lobby.cue(message.mode);
      this.#sendState(); // everyone has to be on the right line before it starts
      this.#tellOthers(player, { type: 'cue', mode: message.mode, lead });
    } else if (type === 'cut' && player === lobby.leader) {
      if (!message.kept) lobby.uncue();
      this.#tellOthers(player, { type: 'cut', kept: Boolean(message.kept) });
    } else if (type === 'film' && player.host) {
      lobby.setFilm(message.playing, message.at);
      this.#tellOthers(player, { type: 'film', ...lobby.filmNow() });
    } else if (type === 'remove' && player.host && lobby.phase === 'lobby') {
      const other = lobby.players.find((p) => p.id === message.player && !p.host);
      if (!other) return;
      this.#tell(other, { type: 'closed', reason: 'The host removed you from the lobby.' });
      this.sockets.get(other.id)?.close();
      lobby.leave(other);
    } else if (type === 'link' && player.host) {
      this.#openDoor(message.direct ? 'direct' : 'link');
    } else if (type === 'pack' && player.host && lobby.phase === 'lobby') {
      this.#choosePack(message.id).catch((error) => this.#tell(player, { type: 'problem', message: error.message }));
    } else {
      lobby.act(player, message);
    }
  }

  #checkSockets() {
    for (const ws of this.sockets.values()) {
      if (!ws.alive) ws.terminate();
      ws.alive = false;
      ws.ping();
    }
  }

  // ---- Files ----

  async #handleGuest(req, res) {
    const parts = pathParts(req.url);
    if (parts[0] === 'party') return this.#handleLobby(req, res, parts.slice(1));
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Method not allowed');
    return sendPage(req, res, parts, { visitor: true });
  }

  async #handleLobby(req, res, [area, id]) {
    const { lobby } = this;
    if (!lobby) throw new HttpError(404, 'That lobby has closed.');
    if (req.method === 'POST') {
      if (area !== 'takes') throw new HttpError(404, 'Not found');
      return this.#receiveTake(req, res, Number(id));
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Method not allowed');
    if (area === 'hello') {
      return sendJson(res, {
        app: 'redub',
        protocol: PROTOCOL,
        host: lobby.host?.name ?? '',
        playing: lobby.phase !== 'lobby',
      });
    }
    const { pack } = lobby;
    if (area === 'pack' && pack) return sendJson(res, { ...publicPack(pack), key: lobby.packKey });
    if (area === 'files' && pack && packFiles(pack).has(id)) return sendFile(req, res, path.join(pack.dir, id));
    if (area === 'video' && pack && lobby.video.ready) {
      const { file } = await this.videos.prepare(pack, 'light');
      if (file) return sendFile(req, res, file);
    }
    if (area === 'sound' && this.sound) return sendFile(req, res, this.sound);
    if (area === 'film' && this.sound) return sendFile(req, res, path.join(this.dir, 'film.mp4'), download(pack.title));
    throw new HttpError(404, 'Not found');
  }

  async #receiveTake(req, res, line) {
    const { lobby } = this;
    const token = req.headers[TOKEN];
    const player = token && lobby.players.find((p) => p.token === token);
    if (!player) throw new HttpError(403, 'You’re not in this lobby.');
    if (!lobby.mayRecord(player, line)) throw new HttpError(409, 'It isn’t your turn to record that line.');
    const file = path.join(this.dir, `${player.id}-${line}-${Date.now()}.wav`);
    await receiveFile(req, file, MAX_TAKE);
    if (this.lobby !== lobby || !lobby.mayRecord(player, line)) {
      await fs.rm(file, { force: true });
      throw new HttpError(409, 'That turn has ended.');
    }
    const old = lobby.takes.get(`${line} ${player.id}`);
    lobby.addTake(player, line, file);
    if (old) await fs.rm(old, { force: true });
    return sendJson(res, { ok: true });
  }

  /** Requests from this computer's own page. */
  async handleLocal(req, res, parts) {
    const [area, id, player] = parts;
    if (req.method === 'POST') {
      if (area === 'host') {
        await this.host(await readJson(req));
        return sendJson(res, { ok: true });
      }
      if (area === 'join') return sendJson(res, await this.#join((await readJson(req)).address));
      if (area === 'leave') {
        await this.close();
        return sendJson(res, { ok: true });
      }
      if (area === 'final' && this.lobby?.phase === 'making') return sendJson(res, await this.#makeFilm(req));
    }
    if (area === 'takes' && player && this.lobby) {
      const file = this.lobby.takes.get(`${id} ${player}`);
      if (!file) throw new HttpError(404, 'Not found');
      return sendFile(req, res, file);
    }
    if (this.remote) return this.#passOn(req, res, parts);
    return this.#handleLobby(req, res, parts);
  }

  /** The host's page mixes the sound. This joins it to the video and gives everyone a copy. */
  async #makeFilm(req) {
    const { lobby } = this;
    const wav = path.join(this.dir, 'final.wav');
    const sound = path.join(this.dir, `final-${Date.now()}.m4a`);
    await receiveFile(req, wav, MAX_FINAL);
    const { file } = await this.videos.prepare(lobby.pack);
    await Promise.all([encodeSound(wav, sound), muxExport(file, wav, path.join(this.dir, 'film.mp4'))]);
    await fs.rm(wav, { force: true });
    if (this.lobby !== lobby || lobby.phase !== 'making') return { ok: false };
    this.sound = sound;
    lobby.finished();
    return { ok: true };
  }

  // ---- Playing in someone else's lobby ----

  async #join(invite) {
    const address = parseInvite(invite);
    await this.close();
    let hello;
    try {
      const response = await fetch(`${address}/party/hello`, { signal: AbortSignal.timeout(12000), redirect: 'error' });
      hello = await response.json();
    } catch {
      throw new HttpError(502, 'Couldn’t find that lobby. Check the code, and that the host still has it open.');
    }
    if (hello?.app !== 'redub') throw new HttpError(502, 'There’s no ReDub lobby at that address.');
    if (hello.protocol !== PROTOCOL) throw new HttpError(409, VERSIONS);
    this.remote = address;
    return { ok: true };
  }

  async #passOn(req, res, parts) {
    const [area, file] = parts;
    if (!['pack', 'files', 'video', 'sound', 'film', 'takes', 'hello'].includes(area)) throw new HttpError(404, 'Not found');
    const response = await fetch(`${this.remote}/party/${parts.map(encodeURIComponent).join('/')}`, {
      method: req.method,
      headers: {
        'accept-encoding': 'identity',
        ...(req.headers.range && { range: req.headers.range }),
        ...(req.headers[TOKEN] && { [TOKEN]: req.headers[TOKEN] }),
      },
      redirect: 'error',
      ...(req.method === 'POST' && { body: Readable.toWeb(req), duplex: 'half' }),
    }).catch(() => {
      throw new HttpError(502, 'Lost the connection to the host.');
    });
    // The host says what's in a file but never what kind of file it is, so it can't send us a web page.
    const guess = TYPES[path.extname(file ?? '').toLowerCase()] ?? '';
    const type =
      { files: /^(image|audio)\//.test(guess) ? guess : 'application/octet-stream', video: TYPES['.mp4'], sound: TYPES['.m4a'] }[area] ??
      'application/json';
    const headers = { 'Content-Type': response.ok ? type : 'application/json', 'Cache-Control': 'no-store' };
    for (const name of ['content-length', 'content-range', 'accept-ranges']) {
      if (response.headers.has(name)) headers[name] = response.headers.get(name);
    }
    if (area === 'film' && response.ok) Object.assign(headers, download(this.title ?? 'Dub'));
    res.writeHead(response.status, headers);
    if (response.body && req.method !== 'HEAD') await pipeline(Readable.fromWeb(response.body), res).catch(() => {});
    else res.end();
  }

  upgradeLocal(req, socket, head) {
    if (!this.remote && !this.lobby) {
      socket.destroy();
      return;
    }
    this.wss.handleUpgrade(req, socket, head, (page) => {
      if (this.lobby) this.#connected(page, true);
      else this.#bridge(page, this.remote);
    });
  }

  #bridge(page, address) {
    const far = new WebSocket(`${address.replace(/^http/, 'ws')}/party/socket`, { maxPayload: 4 * 1024 ** 2, handshakeTimeout: 12000 });
    const early = [];
    page.on('message', (data) => {
      if (far.readyState === WebSocket.OPEN) far.send(String(data));
      else early.push(String(data));
    });
    far.on('open', () => early.forEach((m) => far.send(m)));
    far.on('message', (data) => {
      const text = String(data);
      const title = /^\{"type":"state"/.test(text) && JSON.parse(text).pack?.title;
      if (title) this.title = String(title);
      if (page.readyState === WebSocket.OPEN) page.send(text);
    });
    far.on('error', () => {});
    page.on('error', () => {});
    far.on('close', () => page.close());
    page.on('close', () => far.close());
  }
}
