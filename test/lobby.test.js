import assert from 'node:assert/strict';
import test from 'node:test';
import { ALL, buildTurns, playerLines, setPlayers, shareOut } from '../src/public/casting.js';
import { Lobby } from '../src/server/lobby.js';
import { parseInvite } from '../src/server/party.js';

// Lines 0, 1, 2 and 4 are A. Line 3 is B. Line 5 is both, and C only speaks at the end.
const LINES = [['A'], ['A'], ['A'], ['B'], ['A'], ['A', 'B'], ['C']].map((characters, id) => ({ id, characters }));
const pack = { id: 'x', title: 'Pack', lines: LINES };

/** A lobby that has started. `parts` are [character, ...player numbers or ALL]. */
function started(names, parts, sameTime = false) {
  const lobby = new Lobby();
  const players = names.map((name, i) => lobby.join({ name, host: i === 0 }));
  const [host] = players;
  lobby.choosePack(pack);
  lobby.video = { ready: true, progress: 1 };
  for (const p of players) lobby.act(p, { type: 'loading', key: lobby.packKey, progress: 1, loaded: true });
  for (const [name, ...who] of parts) {
    for (const i of who) lobby.act(host, { type: 'assign', name, player: i === ALL ? ALL : players[i].id });
  }
  lobby.act(host, { type: 'sameTime', on: sameTime });
  lobby.act(host, { type: 'start' });
  return { lobby, players };
}

/** Records every line of the current turn. */
function play(lobby, player) {
  const { turn } = lobby;
  for (let at = 0; at < turn.lines.length; at++) {
    lobby.act(player, { type: 'line', at });
    assert.ok(lobby.mayRecord(player, turn.lines[at]));
    lobby.addTake(player, turn.lines[at], 'take');
  }
  lobby.act(player, { type: 'turnDone' });
}

test('the final leaderboard shares tie ranks and keeps zero separate from missing scores', () => {
  const { lobby, players } = started(['Alex', 'Sam', 'Jess', 'Kim'], [['A', 0]]);
  const [alex, sam, jess] = players;
  assert.equal(lobby.state().leaderboard, null);
  play(lobby, alex);
  assert.equal(lobby.state().leaderboard, null);
  lobby.finished({ [alex.id]: 0, [sam.id]: 92, [jess.id]: 92, stranger: 100 });
  const rows = lobby.state().leaderboard;
  assert.deepEqual(rows.map(({ name, match, rank }) => [name, match, rank]), [
    ['Sam', 92, 1], ['Jess', 92, 1], ['Alex', 0, 3], ['Kim', null, null],
  ]);
  lobby.disconnect(jess);
  assert.deepEqual(lobby.state().leaderboard, rows);
  lobby.again();
  assert.equal(lobby.state().leaderboard, null);
});

test('shared lines are dealt evenly and completely', () => {
  for (let run = 0; run < 50; run++) {
    const cast = new Map();
    setPlayers(LINES, cast, 'A', ['p', 'q', 'r']);
    assert.deepEqual(['p', 'q', 'r'].map((p) => playerLines(LINES, cast, p).length).sort(), [1, 2, 2]);
  }
});

test('sharing out gives each character one player and everyone a part', () => {
  const cast = new Map();
  shareOut(LINES, cast, ['p', 'q', 'r']);
  assert.deepEqual([...cast.values()].map((e) => e.who.length), [1, 1, 1]);
  assert.equal(new Set([...cast.values()].flatMap((e) => e.who)).size, 3);
});

test('turns go one character at a time, in order of appearance', () => {
  const cast = new Map();
  setPlayers(LINES, cast, 'B', ['p']);
  setPlayers(LINES, cast, 'A', ['p']);
  cast.set('C', { all: true });
  assert.deepEqual(buildTurns(LINES, cast), [
    { character: 'A', player: 'p', lines: [0, 1, 2, 4, 5] },
    { character: 'B', player: 'p', lines: [3] }, // line 5 is already done
    { character: 'C', player: ALL, lines: [6] },
  ]);
});

test('a game goes turn by turn and ends at the premiere', () => {
  const { lobby, players } = started(['Alex', 'Sam'], [['A', 0], ['B', 1], ['C', ALL]]);
  const [alex, sam] = players;
  assert.equal(lobby.phase, 'recording');
  assert.equal(lobby.mayRecord(sam, 0), false, 'only the player whose turn it is records');
  lobby.act(sam, { type: 'turnDone' });
  lobby.act(alex, { type: 'line', at: 1 });
  assert.equal(lobby.turn.at, 0, 'no moving on without a take');
  play(lobby, alex);
  assert.equal(lobby.turn.player, sam.id);
  play(lobby, sam);
  assert.equal(lobby.turn.player, ALL);
  assert.ok(lobby.mayRecord(alex, 6) && lobby.mayRecord(sam, 6));
  lobby.cue('record');
  lobby.addTake(alex, 6, 'take');
  lobby.act(alex, { type: 'turnDone' });
  assert.equal(lobby.phase, 'recording', 'waits for everyone’s take');
  lobby.act(sam, { type: 'pass' });
  lobby.act(alex, { type: 'turnDone' });
  assert.equal(lobby.phase, 'making');
  lobby.finished();
  lobby.act(alex, { type: 'again' });
  assert.equal(lobby.phase, 'lobby');
  assert.equal(lobby.cast.size, 3, 'the cast is still there for another go');
});

test('the host can hand over or skip an absent player’s lines', () => {
  const { lobby, players } = started(['Alex', 'Sam', 'Jess'], [['A', 1], ['B', 1]]);
  const [alex, sam, jess] = players;
  lobby.addTake(sam, 0, 'take');
  lobby.disconnect(sam);
  lobby.act(jess, { type: 'give', player: sam.id, to: jess.id });
  assert.equal(lobby.turn.player, sam.id, 'guests can’t');
  lobby.act(alex, { type: 'give', player: sam.id, to: jess.id });
  assert.deepEqual(lobby.turn.lines, [1, 2, 4, 5], 'the line Sam finished is kept');
  play(lobby, jess);
  assert.equal(lobby.turn.character, 'B');
  lobby.act(alex, { type: 'skip', player: sam.id });
  assert.equal(lobby.phase, 'making');
});

test('recording at the same time gives each player their own list', () => {
  const { lobby, players } = started(['Alex', 'Sam', 'Jess'], [['A', 0], ['B', 1]], true);
  const [alex, sam, jess] = players;
  assert.equal(lobby.turn, undefined);
  assert.deepEqual(lobby.queues.get(sam.id), [3, 5]);
  for (const line of lobby.queues.get(alex.id)) lobby.addTake(alex, line, 'take');
  lobby.act(alex, { type: 'queueDone' });
  lobby.act(sam, { type: 'queueDone' });
  assert.equal(lobby.phase, 'recording', 'Sam still has lines left');
  lobby.act(jess, { type: 'queueDone' });
  lobby.addTake(sam, 3, 'take');
  lobby.act(alex, { type: 'give', player: sam.id, to: jess.id });
  assert.equal(lobby.phase, 'recording');
  assert.deepEqual(lobby.queues.get(jess.id), [5]);
  lobby.addTake(jess, 5, 'take');
  assert.equal(lobby.phase, 'recording', 'the last take can still be redone');
  lobby.act(jess, { type: 'queueDone' });
  assert.equal(lobby.phase, 'making');
});

test('everyone sees how many lines are done in the whole game', () => {
  const { lobby, players } = started(['Alex', 'Sam', 'Jess'], [['A', 1], ['B', 2], ['C', ALL]]);
  const [alex, sam, jess] = players;
  const is = (done, total) => assert.deepEqual(lobby.state().linesDone, { done, total });
  is(0, 8); // line 5 is recorded by both A and B
  lobby.addTake(sam, 0, 'take');
  is(1, 8);
  lobby.addTake(sam, 0, 'retake');
  is(1, 8);
  lobby.act(alex, { type: 'give', player: sam.id, to: jess.id });
  is(1, 8); // Sam's finished line still counts
  play(lobby, jess);
  is(6, 8); // Jess’s take of line 5 covers their own half of it too
  lobby.act(alex, { type: 'skip', player: jess.id });
  is(6, 7);
  play(lobby, alex); // the others still have to answer
  is(7, 7);
  lobby.act(sam, { type: 'pass' });
  lobby.act(jess, { type: 'pass' });
  lobby.act(alex, { type: 'turnDone' });
  assert.equal(lobby.state().linesDone, null);

  const together = started(['Alex', 'Sam'], [['A', 0], ['B', 1]], true);
  assert.deepEqual(together.lobby.state().linesDone, { done: 0, total: 7 });
  together.lobby.addTake(together.players[1], 3, 'take');
  assert.deepEqual(together.lobby.state().linesDone, { done: 1, total: 7 });
  together.lobby.act(together.players[0], { type: 'skip', player: together.players[1].id });
  assert.deepEqual(together.lobby.state().linesDone, { done: 1, total: 6 });
});

test('lobbies fill up, names stay unique, and players can come back', () => {
  const lobby = new Lobby();
  const all = Array.from({ length: 8 }, (_, i) => lobby.join({ name: 'Sam\u202e', host: i === 0 }));
  assert.equal(new Set(all.map((p) => p.name)).size, 8);
  assert.equal(new Set(all.map((p) => p.colour)).size, 8);
  assert.throws(() => lobby.join({ name: 'Late' }), /full/);
  lobby.disconnect(all[3]);
  assert.equal(lobby.join({ name: 'x', token: all[3].token }), all[3]);
  assert.throws(() => lobby.join({ name: 'x', token: all[0].token }), /full/, 'a guest can’t become the host');
  lobby.leave(all[3]);
  assert.equal(lobby.players.length, 7);
});

test('invites can be links, codes or addresses', () => {
  const url = 'https://acute-llama-dancing-roundly.trycloudflare.com';
  for (const text of [url, `${url}/`, ' acute-llama-dancing-roundly ', 'Acute Llama Dancing Roundly', url.slice(8)]) {
    assert.equal(parseInvite(text), url);
  }
  assert.equal(parseInvite('192.168.1.5'), 'http://192.168.1.5:47614');
  assert.equal(parseInvite('192.168.1.5:5000'), 'http://192.168.1.5:5000');
  assert.throws(() => parseInvite('file:///c:/x'), /link or code/);
  assert.throws(() => parseInvite(''), /link or code/);
});
