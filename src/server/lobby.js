// The rules of a multiplayer game: who's here, who's cast, whose turn it is.
// Knows nothing about networking. party.js passes messages in and sends state() out.
import { randomBytes } from 'node:crypto';
import { ALL, MAX_PLAYERS, assign, buildTurns, characterOrder, playerLines, records, removePlayer, shareOut } from '../public/casting.js';

const COLOURS = ['#0877c2', '#cf2f63', '#1d7f46', '#b85200', '#7449cc', '#0a7a77', '#866400', '#a3348a'];

const tidyName = (name) =>
  String(name ?? '')
    .replace(/[\p{C}\p{Zl}\p{Zp}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 18) || 'Player';

const share = (v) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0);

export class Lobby {
  players = [];
  phase = 'lobby'; // then recording, making, ready
  pack = null;
  packKey = 0; // changes with every pack, so nobody mixes up two downloads
  video = { progress: 0, ready: false };
  cast = new Map();
  sameTime = false;
  turns = [];
  turnAt = 0;
  queues = new Map(); // same-time mode: player id -> line ids
  queuesDone = new Set(); // same-time mode: players happy with all their takes
  takes = new Map(); // `${line id} ${player id}` -> whatever party.js stored
  making = 0;
  leaderboard = null;
  film = { playing: false, started: false, at: 0, since: 0 };

  /** `changed` runs after anything in state() changes. */
  constructor(changed = () => {}) {
    this.changed = changed;
  }

  get lines() {
    return this.pack?.lines ?? [];
  }
  get host() {
    return this.players.find((p) => p.host);
  }
  get here() {
    return this.players.filter((p) => p.connected);
  }
  get turn() {
    return this.phase === 'recording' && !this.sameTime ? this.turns[this.turnAt] : undefined;
  }

  // ---- Coming and going ----

  /** Returns the player, or throws with a message to show them. */
  join({ name, token, host = false }) {
    const known = token && this.players.find((p) => p.token === token && p.host === host);
    if (known) {
      known.connected = true;
      this.changed();
      return known;
    }
    if (this.phase !== 'lobby') throw new Error('That game has already started. You can join when it’s over.');
    if (this.players.length >= MAX_PLAYERS) throw new Error(`That lobby is full. It holds ${MAX_PLAYERS} players.`);
    const wanted = tidyName(name);
    let unique = wanted;
    for (let n = 2; this.players.some((p) => p.name === unique); n++) unique = `${wanted} ${n}`;
    const player = {
      id: `p${randomBytes(4).toString('hex')}`,
      token: randomBytes(24).toString('base64url'),
      name: unique,
      host,
      colour: COLOURS.find((c) => !this.players.some((p) => p.colour === c)),
      connected: true,
      progress: 0,
      loaded: false,
    };
    this.players.push(player);
    this.changed();
    return player;
  }

  disconnect(player) {
    player.connected = false;
    this.changed();
  }

  /** In the lobby they disappear. Mid-game their place stays, because their lines still need an answer. */
  leave(player) {
    player.connected = false;
    if (this.phase === 'lobby') this.#drop(player);
    this.changed();
  }

  #drop(player) {
    removePlayer(this.lines, this.cast, player.id);
    this.players = this.players.filter((p) => p !== player);
  }

  // ---- Setting up ----

  choosePack(pack) {
    if (this.phase !== 'lobby') return;
    this.pack = pack;
    this.packKey++;
    this.video = { progress: 0, ready: false };
    this.cast = new Map();
    for (const p of this.players) Object.assign(p, { progress: 0, loaded: false });
    this.changed();
  }

  setLoaded(player, key, progress, loaded) {
    if (key !== this.packKey) return;
    player.progress = share(progress);
    player.loaded = Boolean(loaded);
    this.changed();
  }

  get canStart() {
    return this.phase === 'lobby' && this.video.ready && this.cast.size > 0 && this.here.every((p) => p.loaded);
  }

  start() {
    if (!this.canStart) return;
    for (const p of this.players.filter((q) => !q.connected)) this.#drop(p);
    if (!this.cast.size) {
      this.changed();
      return;
    }
    this.phase = 'recording';
    this.takes.clear();
    this.turnAt = 0;
    this.turns = buildTurns(this.lines, this.cast).map((t) => ({ ...t, at: 0, have: [], kept: 0 }));
    this.queues.clear();
    this.queuesDone.clear();
    if (this.sameTime) {
      for (const { id } of this.players) {
        const mine = playerLines(this.lines, this.cast, id);
        const order = characterOrder(this.lines, mine, (name, line) => records(this.cast.get(name), line, id));
        this.queues.set(id, order.map((l) => l.id));
      }
    }
    this.changed();
  }

  // ---- Recording ----

  hasTake(line, player) {
    return this.takes.has(`${line} ${player}`);
  }

  /** The player in charge of the booth. The host runs turns that everyone records together. */
  get leader() {
    if (!this.turn) return undefined;
    return this.turn.player === ALL ? this.host : this.players.find((p) => p.id === this.turn.player);
  }

  mayRecord(player, line) {
    if (this.phase !== 'recording') return false;
    if (this.sameTime) return Boolean(this.queues.get(player.id)?.includes(line));
    const { turn } = this;
    return Boolean(turn) && [ALL, player.id].includes(turn.player) && turn.lines[turn.at] === line;
  }

  addTake(player, line, take) {
    this.takes.set(`${line} ${player.id}`, take);
    this.#answered(player);
    this.changed();
  }

  /** A player with nothing to give for this line, for example because their microphone failed. */
  pass(player) {
    this.#answered(player);
    this.changed();
  }

  #answered(player) {
    const { turn } = this;
    if (turn && !turn.have.includes(player.id)) turn.have.push(player.id);
  }

  /** Whether the current line is finished with. */
  get lineDone() {
    const { turn } = this;
    if (!turn) return false;
    if (turn.player === ALL) return turn.have.length > 0 && this.here.every((p) => turn.have.includes(p.id));
    return this.hasTake(turn.lines[turn.at], turn.player);
  }

  cue(mode) {
    const { turn } = this;
    if (turn?.player !== ALL) return;
    turn.before = null;
    if (mode !== 'record') return;
    turn.before = turn.have;
    turn.have = [];
    this.changed();
  }

  /** Stopped during the run-up, so the takes from last time still count. */
  uncue() {
    const { turn } = this;
    if (!turn?.before) return;
    turn.have = turn.before;
    turn.before = null;
    this.changed();
  }

  moveTo(at) {
    const { turn } = this;
    if (!turn || !Number.isInteger(at) || at < 0 || at >= turn.lines.length) return;
    if (at > turn.at && (at !== turn.at + 1 || !this.lineDone)) return;
    turn.at = at;
    turn.before = null;
    const line = turn.lines[at];
    turn.have = this.players.filter((p) => this.hasTake(line, p.id)).map((p) => p.id);
    this.changed();
  }

  finishTurn() {
    if (!this.turn || this.turn.at !== this.turn.lines.length - 1 || !this.lineDone) return;
    this.#next();
  }

  #next() {
    this.turnAt++;
    this.#settle();
    this.changed();
  }

  /** Same-time mode: the lines someone still has to record. */
  left(id) {
    return (this.queues.get(id) ?? []).filter((line) => !this.hasTake(line, id));
  }

  finishQueue(player) {
    if (!this.sameTime || this.phase !== 'recording' || this.left(player.id).length) return;
    this.queuesDone.add(player.id);
    this.#settle();
    this.changed();
  }

  /** The host gives up waiting for someone. Their remaining lines keep the original voices. */
  skip(id) {
    if (this.sameTime) {
      if (!this.queues.has(id)) return;
      this.queues.set(id, this.queues.get(id).filter((line) => this.hasTake(line, id)));
      this.queuesDone.add(id);
      this.#settle();
      this.changed();
    } else if (this.turn?.player === id) {
      this.turn.lines = this.turn.lines.filter((line) => this.hasTake(line, id));
      this.#next();
    }
  }

  /** Or hands those lines to another player. */
  give(id, to) {
    const other = this.players.find((p) => p.id === to);
    if (!other?.connected || id === to) return;
    if (this.sameTime) {
      // Theirs first: skipping the last lines anyone has left would end the recording.
      const queue = this.queues.get(to) ?? [];
      this.queuesDone.delete(to);
      this.queues.set(to, [...queue, ...this.left(id).filter((line) => !queue.includes(line))]);
      this.skip(id);
    } else if (this.turn?.player === id) {
      const lines = this.turn.lines.filter((line) => !this.hasTake(line, id) && !this.hasTake(line, to));
      this.turn.kept += this.turn.lines.filter((line) => this.hasTake(line, id)).length;
      Object.assign(this.turn, { player: to, lines, at: 0, have: [], before: null });
      if (lines.length) this.changed();
      else this.#next();
    }
  }

  /** Ends the recording once there's nothing left to record. */
  #settle() {
    if (this.phase !== 'recording') return;
    const done = this.sameTime ? this.players.every((p) => this.queuesDone.has(p.id)) : this.turnAt >= this.turns.length;
    if (!done) return;
    this.phase = 'making';
    this.making = 0;
  }

  // ---- The premiere ----

  finished(scores = {}) {
    const rows = this.players.map(({ id, name }) => {
      const score = scores?.[id];
      const match = Number.isInteger(score) && score >= 0 && score <= 100 ? score : null;
      return { id, name, match, rank: null };
    });
    rows.sort((a, b) => (b.match ?? -1) - (a.match ?? -1));
    for (const [i, row] of rows.entries()) {
      if (row.match === null) continue;
      row.rank = rows[i - 1]?.match === row.match ? rows[i - 1].rank : i + 1;
    }
    this.leaderboard = rows;
    this.phase = 'ready';
    this.film = { playing: false, started: false, at: 0, since: Date.now() };
    for (const p of this.players) p.seated = false;
    this.changed();
  }

  setFilm(playing, at) {
    if (this.phase !== 'ready' || !Number.isFinite(at)) return;
    this.film = { playing: Boolean(playing), started: this.film.started || Boolean(playing), at: Math.max(0, at), since: Date.now() };
  }

  filmNow() {
    const { playing, started, at, since } = this.film;
    return { playing, started, at: at + (playing ? (Date.now() - since) / 1000 : 0) };
  }

  /** Back to casting, with the same pack and players. */
  again() {
    this.phase = 'lobby';
    this.leaderboard = null;
    this.takes.clear();
    this.turns = [];
    this.queues.clear();
    for (const p of this.players.filter((q) => !q.connected)) this.#drop(p);
    this.changed();
  }

  // ---- What everyone sees ----

  /** How much of the whole game is recorded. Lines the host skips no longer count. */
  get linesDone() {
    if (this.phase !== 'recording') return null;
    let done = 0;
    let total = 0;
    if (this.sameTime) {
      for (const [id, queue] of this.queues) {
        total += queue.length;
        done += queue.length - this.left(id).length;
      }
      return { done, total };
    }
    for (const [i, turn] of this.turns.entries()) {
      const recorded = (line, at) => (turn.player === ALL ? at < turn.at || this.players.some((p) => this.hasTake(line, p.id)) : this.hasTake(line, turn.player));
      total += turn.kept + turn.lines.length;
      done += turn.kept + (i < this.turnAt ? turn.lines.length : turn.lines.filter(recorded).length);
    }
    return { done, total };
  }

  state() {
    const { turn } = this;
    const next = turn && this.turns[this.turnAt + 1];
    return {
      phase: this.phase,
      players: this.players.map((p) => {
        const todo = this.queues.get(p.id)?.length ?? 0;
        const { id, name, host, colour, connected, progress, loaded } = p;
        return { id, name, host, colour, connected, progress, loaded, seated: Boolean(p.seated), finished: this.queuesDone.has(id), todo, done: todo - this.left(id).length };
      }),
      pack: this.pack && { id: this.pack.id, title: this.pack.title, key: this.packKey },
      video: this.video,
      cast: [...this.cast],
      sameTime: this.sameTime,
      canStart: this.canStart,
      linesDone: this.linesDone,
      queues: this.phase === 'recording' && this.sameTime ? Object.fromEntries(this.players.map((p) => [p.id, this.left(p.id)])) : null,
      turn: turn && {
        number: this.turnAt,
        character: turn.character,
        player: turn.player,
        lines: turn.lines,
        at: turn.at,
        have: turn.have,
        lineDone: this.lineDone,
        next: next && { player: next.player, character: next.character },
      },
      making: this.making,
      takes: this.phase === 'making' ? [...this.takes.keys()] : null,
      leaderboard: this.phase === 'ready' ? this.leaderboard : null,
      film: this.phase === 'ready' ? this.filmNow() : null,
    };
  }

  // ---- Messages ----

  /** Everything a player can ask for, apart from what party.js handles itself. */
  act(player, message) {
    const { type } = message;
    if (type === 'loading') this.setLoaded(player, message.key, message.progress, message.loaded);
    else if (type === 'seated') {
      player.seated = true;
      this.changed();
    } else if (type === 'pass' && this.turn?.player === ALL) this.pass(player);
    else if (type === 'line' && player === this.leader) this.moveTo(message.at);
    else if (type === 'queueDone') this.finishQueue(player);
    else if (type === 'turnDone' && player === this.leader) this.finishTurn();
    else if (player.host) this.#hostActs(message);
  }

  #hostActs(message) {
    const { type } = message;
    if (this.phase === 'lobby') {
      if (type === 'start') this.start();
      else if (type === 'sameTime') this.sameTime = Boolean(message.on);
      else if (type === 'share') shareOut(this.lines, this.cast, this.here.map((p) => p.id));
      else if (type === 'clear') this.cast.clear();
      else if (type === 'assign') {
        const player = [ALL, ...this.players.map((p) => p.id)].includes(message.player);
        const character = this.lines.some((l) => l.characters.includes(message.name));
        if (player && character) assign(this.lines, this.cast, message.name, message.player);
      }
      this.changed();
    } else if (type === 'again') this.again();
    else if (type === 'making' && this.phase === 'making') {
      this.making = share(message.progress);
      this.changed();
    } else if (this.phase === 'recording') {
      if (type === 'skip') this.skip(message.player);
      if (type === 'give') this.give(message.player, message.to);
    }
  }
}
