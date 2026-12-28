// Multiplayer networking. The page always talks to its own server at /party/...
// When you host, that is answered here. When you join, it's passed on to the host's computer.
// Friends reach the host through a second server that only offers the lobby, never the library.
import { randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { WebSocket, WebSocketServer } from 'ws';
import { PROTOCOL } from '../public/protocol.js';
import { HttpError, TYPES, answer, download, pathParts, readJson, receiveFile, sendFile, sendJson, sendPage } from './http.js';
import { Lobby } from './lobby.js';
import { encodeSound, muxExport } from './media.js';
import { importPack, packFiles, publicPack, readPack } from './packs.js';
import { openPort } from './portmap.js';
import { openTunnel } from './tunnel.js';

const DIRECT_PORT = 47614;
const MAX_TAKE = 60 * 1024 ** 2;
const MAX_FINAL = 1024 ** 3;
const GRACE = 30000; // time to come back after losing connection in the lobby
const TOKEN = 'x-redub-player';
const VERSIONS = 'You and the host have different versions of ReDub. Update both to play together.';
const HOST_LEFT = 'The host closed the lobby.';
// Friends can share their packs with the host. They're sent in pieces, because links limit each upload.
const PIECE = 16 * 1024 ** 2;
const MAX_LENT = 4 * 1024 ** 3;
const MAX_LENT_FILES = 3000;
const MAX_SHELF = 4 * 1024 ** 2;
const LENT_IDLE = 60000; // a friend who sends nothing for this long has stopped
const fileName = (name) => typeof name === 'string' && /^[^<>:"/\\|?*\x00-\x1f]{1,200}$/.test(name) && !/^\.\.?$/.test(name);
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
  /**
   * Tests pass their own `tunnel` and `openPort`, so they don't need the internet or a router, and a
   * `directAddress` only this computer can reach, so the system's firewall has nothing to ask about.
   * `library`, `refresh` and `gamebanana` let a host keep packs that friends share.
   */
  constructor({ videos, getPack, dir, toolsDir, tunnel = openTunnel, openPort: open = openPort, directAddress = '0.0.0.0', library, refresh = async () => {}, gamebanana }) {
    Object.assign(this, { videos, getPack, dir, toolsDir, tunnel, openPort: open, directAddress, library, refresh, gamebanana });
    this.shelves = new Map(); // player id -> the packs they share
    this.shelfStamp = 0; // changes whenever a shelf does
    this.borrow = null; // a pack on its way from a friend
    this.sockets = new Map(); // player id -> socket
    this.wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
    setInterval(() => this.#checkSockets(), 15000).unref();
  }

  // ---- Hosting ----

  async host({ direct = false, sameTime = false } = {}) {
    await this.close();
    this.lobby = new Lobby(() => this.#changed());
    this.lobby.sameTime = Boolean(sameTime);
    this.shelves = new Map();
    this.borrow = null;
    await this.#openDoor(direct ? 'direct' : 'link');
  }

  /** Starts the server friends connect to, and the link to it if there is one. */
  async #openDoor(kind) {
    const { lobby } = this;
    this.closing?.abort();
    this.#closePort();
    this.server?.close();
    const closing = (this.closing = new AbortController());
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
      this.link = { kind, status: 'opening' };
      this.#changed();
      await listen(DIRECT_PORT, this.directAddress).catch(() => listen(0, this.directAddress));
      if (closing.signal.aborted) {
        server.close();
        return;
      }
      const { port } = server.address();
      const home = ownAddresses().map((a) => (port === DIRECT_PORT ? a : `${a}:${port}`));
      this.port = this.openPort({ port, signal: closing.signal });
      this.port.then(
        // Friends anywhere can use the router's address. The others are for friends in the same home.
        (door) => ({ outside: true, code: `${door.address}:${door.port}`, others: home.slice(0, 3) }),
        (error) => {
          if (!closing.signal.aborted) console.error(error);
          return { outside: false, reason: error.reason, code: home[0] ?? `127.0.0.1:${port}`, others: home.slice(1, 4) };
        },
      ).then((link) => {
        if (this.lobby !== lobby || closing.signal.aborted) return;
        this.link = { kind, status: 'open', ...link };
        this.#changed();
      });
      return;
    }
    this.link = { kind, status: 'opening' };
    this.#changed();
    await listen(0, '127.0.0.1');
    if (closing.signal.aborted) {
      server.close();
      return;
    }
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

  /** Closes the port on the router, if one was opened. Never takes long, even if the router stops answering. */
  #closePort() {
    const { port } = this;
    this.port = null;
    return Promise.race([port?.then((door) => door.close()).catch(() => {}), port && wait(4500)]);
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
    this.shelves = new Map();
    this.borrow?.fail?.(new Error(''));
    this.borrow = null;
    // The link stays open until everyone has heard the goodbye, or has had long enough to.
    const heard = [...sockets.values()].map((ws) => {
      const gone = new Promise((resolve) => ws.once('close', resolve));
      send(ws, { type: 'closed', reason: HOST_LEFT });
      ws.close();
      return gone;
    });
    await Promise.race([Promise.all(heard), wait(2000)]);
    closing?.abort();
    await this.#closePort();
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
    const borrow = this.borrow && (({ key, from, id, title, state: stage, received, total, error, via, localId }) => ({ key, from, id, title, state: stage, received, total, error, via, localId }))(this.borrow);
    for (const p of this.lobby.players) this.#tell(p, { type: 'state', you: p.id, link: this.link, borrow, shelves: this.shelfStamp, ...state });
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
      if (this.borrow?.from === player.id && this.borrow.via === 'friend') this.#failBorrow(`${player.name} lost connection.`);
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
      this.#dropShelf(player.id);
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
      this.#dropShelf(other.id);
    } else if (type === 'link' && player.host) {
      this.#openDoor(message.direct ? 'direct' : 'link');
    } else if (type === 'pack' && player.host && lobby.phase === 'lobby') {
      this.#choosePack(message.id).catch((error) => this.#tell(player, { type: 'problem', message: error.message }));
    } else if (type === 'borrow' && player.host && lobby.phase === 'lobby') {
      this.#borrowPack(String(message.player), String(message.id)).catch((error) => error.message && this.#tell(player, { type: 'problem', message: error.message }));
    } else if (type === 'lendFailed' && this.borrow?.from === player.id && this.borrow.key === message.key) {
      this.#failBorrow(String(message.message || `${player.name} couldn’t send it.`).slice(0, 200));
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

  async #handleLobby(req, res, [area, id, file]) {
    const { lobby } = this;
    if (!lobby) throw new HttpError(404, 'That lobby has closed.');
    if (req.method === 'POST') {
      if (area === 'takes') return this.#receiveTake(req, res, Number(id));
      if (area === 'shelf') return this.#receiveShelf(req, res);
      if (area === 'lent') return this.#receiveLent(req, res, id, file);
      if (area === 'lent-done') return this.#lentDone(req, res, id);
      throw new HttpError(404, 'Not found');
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
    if (area === 'shelves' && this.lobby && req.method === 'GET') return sendJson(res, this.library ? this.#shelfList() : []);
    if (req.method === 'POST') {
      if (area === 'lend' && this.remote) return sendJson(res, await this.#lend(req));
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
    const scores = JSON.parse(req.headers['x-redub-scores'] ?? '{}');
    const wav = path.join(this.dir, 'final.wav');
    const sound = path.join(this.dir, `final-${Date.now()}.m4a`);
    await receiveFile(req, wav, MAX_FINAL);
    const { file } = await this.videos.prepare(lobby.pack);
    await Promise.all([encodeSound(wav, sound), muxExport(file, wav, path.join(this.dir, 'film.mp4'))]);
    await fs.rm(wav, { force: true });
    if (this.lobby !== lobby || lobby.phase !== 'making') return { ok: false };
    this.sound = sound;
    lobby.finished(scores);
    return { ok: true };
  }

  // ---- Packs that friends share ----

  #playerFor(req) {
    const token = req.headers[TOKEN];
    const player = token && this.lobby.players.find((p) => p.token === token);
    if (!player) throw new HttpError(403, 'You’re not in this lobby.');
    return player;
  }

  /** A friend's list of packs, with a small picture of each. Only the host's page sees it. */
  async #receiveShelf(req, res) {
    const player = this.#playerFor(req);
    if (player.host) throw new HttpError(409, 'The host’s packs are already here.');
    const list = await readJson(req, MAX_SHELF);
    const text = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
    const count = (v) => (Number.isInteger(v) && v >= 0 ? Math.min(v, 1e6) : 0);
    const shelf = (Array.isArray(list.packs) ? list.packs : []).slice(0, 2000).flatMap((p) => {
      if (!p || typeof p.id !== 'string' || !/^[a-f0-9]{1,40}$/.test(p.id)) return [];
      return [
        {
          id: p.id,
          title: text(p.title, 200) || 'Untitled',
          lines: count(p.lines),
          voices: count(p.voices),
          added: Number(p.added) || 0,
          characters: (Array.isArray(p.characters) ? p.characters : []).slice(0, 60).map((c) => text(c, 60)),
          gamebanana: Number.isInteger(p.gamebanana) && p.gamebanana > 0 ? p.gamebanana : null,
          // Pictures are drawn by the page, never fetched, so only small JPEGs are kept.
          thumb: typeof p.thumb === 'string' && p.thumb.startsWith('data:image/jpeg;base64,') && p.thumb.length < 80000 ? p.thumb : null,
        },
      ];
    });
    if (shelf.length) this.shelves.set(player.id, shelf);
    else this.shelves.delete(player.id);
    this.shelfStamp++;
    this.#changed();
    return sendJson(res, { ok: true });
  }

  #dropShelf(id) {
    if (!this.shelves.delete(id)) return;
    this.shelfStamp++;
    this.#changed();
  }

  #shelfList() {
    const here = this.lobby.players.filter((p) => !p.host && this.shelves.has(p.id));
    return here.map((p) => ({ player: { id: p.id, name: p.name, colour: p.colour }, packs: this.shelves.get(p.id) }));
  }

  /** Add the pack to the host's library. Only the host knows if they're still waiting to play it. */
  async #borrowPack(owner, id) {
    const { lobby } = this;
    if (!this.library) throw new HttpError(409, 'Packs can’t be shared in this lobby.');
    const from = lobby.players.find((p) => p.id === owner && !p.host && p.connected);
    const entry = this.shelves.get(owner)?.find((e) => e.id === id);
    if (!from || !entry) throw new HttpError(404, 'That pack isn’t shared any more.');
    if (this.borrow && !['done', 'failed'].includes(this.borrow.state)) throw new HttpError(409, `Still getting “${this.borrow.title}”.`);
    const borrow = { key: randomUUID(), from: owner, id, title: entry.title, state: 'asking', received: 0, total: 0, error: null, via: 'friend' };
    this.borrow = borrow;
    this.#changed();
    const still = () => this.lobby === lobby && this.borrow === borrow;
    try {
      let dirs = null;
      // A pack from GameBanana comes quicker from there than from a friend's home connection.
      if (entry.gamebanana && this.gamebanana) {
        borrow.via = 'gamebanana';
        borrow.state = 'sending';
        dirs = await this.gamebanana
          .fetchAndWait(entry.gamebanana, entry.title, (received, total) => {
            Object.assign(borrow, { received, total });
            this.#changed();
          })
          .catch(() => null);
        if (!still()) return;
        Object.assign(borrow, { via: 'friend', state: 'asking', received: 0, total: 0 });
      }
      if (!dirs) {
        borrow.dir = path.join(this.dir, `lent-${borrow.key}`);
        await fs.mkdir(borrow.dir, { recursive: true });
        dirs = await new Promise((resolve, reject) => {
          Object.assign(borrow, { finish: resolve, fail: reject, files: 0 });
          this.#idle(borrow);
          this.#tell(from, { type: 'lend', id, key: borrow.key });
          this.#changed();
        });
      }
      if (!still()) return;
      await this.refresh();
      const pack = await readPack(dirs[0]);
      if (!still() || borrow.state === 'failed') return;
      borrow.localId = pack.id;
      borrow.state = 'done';
      this.#changed();
    } catch (error) {
      if (still()) this.#failBorrow(error.message || 'The pack couldn’t be added.');
    } finally {
      clearTimeout(borrow.timer);
      if (borrow.dir) await fs.rm(borrow.dir, { recursive: true, force: true });
    }
  }

  /** Gives up on a friend who has gone quiet. */
  #idle(borrow) {
    clearTimeout(borrow.timer);
    borrow.timer = setTimeout(() => this.borrow === borrow && this.#failBorrow(`${this.lobby?.players.find((p) => p.id === borrow.from)?.name ?? 'They'} stopped sending it.`), LENT_IDLE);
    borrow.timer.unref?.();
  }

  #failBorrow(message) {
    const borrow = this.borrow;
    if (!borrow || ['done', 'failed'].includes(borrow.state)) return;
    clearTimeout(borrow.timer);
    Object.assign(borrow, { state: 'failed', error: message });
    borrow.fail?.(new Error(message));
    this.#changed();
  }

  #lentTo(req, key) {
    const player = this.#playerFor(req);
    const borrow = this.borrow;
    if (!borrow || borrow.key !== key || borrow.from !== player.id || borrow.via !== 'friend' || !['asking', 'sending'].includes(borrow.state)) {
      throw new HttpError(409, 'The host isn’t waiting for that pack any more.');
    }
    return borrow;
  }

  /** One piece of one file of a pack a friend is sending. */
  async #receiveLent(req, res, key, name) {
    const borrow = this.#lentTo(req, key);
    if (!fileName(name)) throw new HttpError(400, 'Bad file name');
    const offset = Number(req.headers['x-redub-offset']) || 0;
    const file = path.join(borrow.dir, name);
    const had = (await fs.stat(file).catch(() => null))?.size ?? 0;
    if (offset === 0 && !had && ++borrow.files > MAX_LENT_FILES) throw new HttpError(413, 'That pack has too many files.');
    if (offset !== 0 && offset !== had) throw new HttpError(409, 'A piece went missing.');
    borrow.state = 'sending';
    borrow.total = Math.min(MAX_LENT, Math.max(0, Number(req.headers['x-redub-total']) || 0));
    const before = borrow.received;
    const count = new Transform({
      transform: (chunk, _, done) => {
        borrow.received += chunk.length;
        this.#idle(borrow);
        this.#changed();
        done(borrow.received > MAX_LENT ? new HttpError(413, 'That pack is too large.') : null, chunk);
      },
    });
    try {
      await pipeline(req, count, createWriteStream(file, { flags: offset ? 'a' : 'w' }));
    } catch (error) {
      // The piece is sent again from the start, so what arrived of it is taken back off.
      borrow.received = before;
      await fs.truncate(file, offset).catch(() => {});
      throw error;
    }
    return sendJson(res, { ok: true });
  }

  async #lentDone(req, res, key) {
    const borrow = this.#lentTo(req, key);
    borrow.state = 'adding';
    clearTimeout(borrow.timer);
    this.#changed();
    try {
      const pack = await readPack(borrow.dir);
      if (!pack || pack.problem) throw new Error(pack?.problem ?? 'That isn’t a dub pack.');
      const added = await importPack(borrow.dir, this.library, { name: borrow.title });
      borrow.finish(added.map((p) => p.dir));
    } catch (error) {
      borrow.fail(error);
    }
    return sendJson(res, { ok: true });
  }

  /** The host asked for one of this player's packs. Sends it, in pieces, straight to the host. */
  async #lend(req) {
    const { id, key } = await readJson(req);
    const token = req.headers[TOKEN];
    if (!token || typeof key !== 'string') throw new HttpError(400, 'Bad request');
    const pack = this.getPack(String(id));
    const entries = (await fs.readdir(pack.dir, { withFileTypes: true })).filter((e) => e.isFile() && fileName(e.name));
    const files = await Promise.all(entries.map(async (e) => ({ name: e.name, size: (await fs.stat(path.join(pack.dir, e.name))).size })));
    const total = files.reduce((sum, f) => sum + f.size, 0);
    if (total > MAX_LENT) throw new HttpError(413, 'That pack is too large to send.');
    const post = async (url, headers, body) => {
      for (let attempt = 0; ; attempt++) {
        let response;
        try {
          response = await fetch(url, { method: 'POST', headers: { [TOKEN]: token, ...headers }, redirect: 'error', ...(body && { body: body(), duplex: 'half' }) });
        } catch {
          if (attempt === 4 || !this.remote) throw new HttpError(502, 'Lost the connection to the host.');
          await wait(800 * 2 ** attempt);
          continue;
        }
        if (response.ok) return;
        const { error } = await response.json().catch(() => ({}));
        // Busy or briefly unreachable is worth another try. Being told no is not.
        if (response.status < 500 || attempt === 4) throw new HttpError(response.status, error ?? 'The host stopped taking the pack.');
        await wait(800 * 2 ** attempt);
      }
    };
    for (const { name, size } of files) {
      const source = path.join(pack.dir, name);
      for (let offset = 0; offset < size || offset === 0; offset += PIECE) {
        const end = Math.min(size, offset + PIECE);
        await post(
          `${this.remote}/party/lent/${encodeURIComponent(key)}/${encodeURIComponent(name)}`,
          { 'x-redub-offset': String(offset), 'x-redub-total': String(total) },
          end > offset ? () => Readable.toWeb(createReadStream(source, { start: offset, end: end - 1 })) : () => new Uint8Array(0),
        );
      }
    }
    await post(`${this.remote}/party/lent-done/${encodeURIComponent(key)}`, {});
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
    if (!['pack', 'files', 'video', 'sound', 'film', 'takes', 'hello', 'shelf'].includes(area)) throw new HttpError(404, 'Not found');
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
