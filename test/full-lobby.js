// Fills a lobby with 8 players and gets in the way: too many people, joining late, refreshing, losing the connection.
// Friends use their own app with the host's address, so this also covers playing without a Cloudflare link.
// Usage: node test/full-lobby.js <pack folder>
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { startServer } from '../src/server/server.js';
import { makePlayers, recordLine } from './players.js';

const out = path.join(import.meta.dirname, 'output', 'full lobby');
await fs.rm(out, { recursive: true, force: true });
await fs.mkdir(path.join(out, 'packs'), { recursive: true });
await fs.cp(process.argv[2], path.join(out, 'packs', 'Test pack'), { recursive: true });

const servers = [];
async function app(name, packDirs = []) {
  const server = await startServer({
    packDirs,
    cacheDir: path.join(import.meta.dirname, 'output', 'cache'),
    exportDir: path.join(out, name, 'exports'),
    partyDir: path.join(out, name, 'party'),
    toolsDir: path.join(out, 'tools'),
    tunnel: ({ report }) => report({ status: 'failed', message: 'No link today.' }),
  });
  servers.push(server);
  return server.origin;
}
const { player, problems, close, photographFailure } = makePlayers(out, 30000);
const names = ['Bo', 'Christopher-James', 'Dee', 'Eli', 'Fay', 'Gus', 'Hal'];
let code;
async function join(page, name) {
  if (await page.isVisible('#multiplayer')) await page.click('#multiplayer');
  await page.fill('#playerName', name);
  await page.fill('#invite', code);
  await page.click('#joinPanel .primary');
}

let failed;
try {
  const host = await player('host', await app('host', [path.join(out, 'packs')]), 300);
  await host.click('#multiplayer');
  await host.fill('#playerName', 'Alex');
  await host.click('#hostPanel .primary');
  await host.waitForSelector('#linkFailed:not([hidden])');
  await host.waitForTimeout(400);
  await host.shot('01-no-link');
  await host.click('#useDirect');
  await host.waitForSelector('#linkReady:not([hidden])');
  code = await host.textContent('#code');
  console.log('Joining at the host’s own address');

  const friends = [];
  for (const [i, name] of names.entries()) {
    const page = await player(name, await app(name), 400 + i * 100);
    await join(page, name);
    await page.on('room');
    friends.push(page);
  }
  await host.says('#roomStatus', '8 players');
  await host.waitForTimeout(400);
  await host.shot('02-eight');

  const extra = await player('extra', await app('extra'), 250);
  await join(extra, 'Ivy');
  await extra.says('#toast', 'That lobby is full');

  // Someone leaves, and someone else takes the spot.
  await friends[6].click('#room .back');
  if (await friends[6].isVisible('#confirm')) await friends[6].click('#confirm [value=leave]');
  await host.says('#roomStatus', '7 players');
  await join(extra, 'Ivy');
  await extra.on('room');
  friends[6] = extra;

  await host.click('#choosePack');
  await host.locator('.open').first().click();
  await host.on('host');
  await host.click('#share');
  await host.waitForSelector('#startGame:not(:disabled)', { timeout: 300000 });
  await host.waitForTimeout(700);
  await host.shot('03-cast');
  await friends[1].shot('03-cast');
  for (const [w, h] of [[1920, 1080], [1024, 640], [800, 900]]) {
    await host.setViewportSize({ width: w, height: h });
    await host.waitForTimeout(400);
    await host.shot(`03-cast-${w}`);
  }
  await host.setViewportSize({ width: 1280, height: 720 });
  await host.click('#startGame');
  await Promise.all([host, ...friends].map((p) => p.on('booth')));

  // Nobody can walk in on a game.
  const late = await player('late', await app('late'), 250);
  await join(late, 'Jo');
  await late.says('#toast', 'already started');

  // A dropped connection puts the player back where they were, mid-turn.
  const everyone = [host, ...friends];
  const upNow = async () => {
    for (let tries = 0; tries < 100; tries++) {
      for (const p of everyone) if (await p.evaluate(() => !document.querySelector('#booth').hidden && !document.querySelector('#record').hidden)) return p;
      if (await host.evaluate(() => !document.querySelector('#premiere').hidden)) return null;
      await host.waitForTimeout(100);
    }
    throw new Error('Nobody was up');
  };
  const finishTurn = async (p) => {
    for (let i = 0; i < 60; i++) {
      await recordLine(p);
      if (await p.evaluate(() => document.querySelector('#record').hidden || !document.querySelector('#card').hidden || document.querySelector('#booth').hidden)) return;
    }
  };
  let turns = 0;
  let dropped = false;
  for (let p; (p = await upNow()); turns++) {
    if (!dropped && p !== host && /of [3-9]|of \d\d/.test(await p.textContent('#line'))) {
      dropped = true;
      await recordLine(p);
      const line = await p.textContent('#line');
      await p.evaluate(() => window.dropConnection());
      await p.says('#toast', 'You’re back');
      await p.waitForTimeout(500);
      assert.equal(await p.textContent('#line'), line, 'still on the same line');
      await p.shot('04-back');
    }
    await finishTurn(p);
  }
  assert.ok(dropped, 'a connection was dropped mid-turn');
  console.log(`${turns} turns taken`);
  await host.waitForSelector('#premiere[data-state=ready] #playFilm:not(:disabled)', { timeout: 180000 });
  await host.waitForTimeout(500);
  await host.shot('05-ready');
  await host.click('#playFilm');
  for (const p of everyone) await p.waitForFunction(() => document.querySelector('#film').currentTime > 1);
  await friends[3].evaluate(() => window.dropConnection());
  await friends[3].says('#toast', 'You’re back');
  await friends[3].waitForTimeout(500);
  const at = await Promise.all([host, friends[3]].map((p) => p.evaluate(() => document.querySelector('#film').currentTime - Date.now() / 1000)));
  assert.ok(Math.abs(at[0] - at[1]) < 0.4, `back in step after a drop (${at[0] - at[1]})`);
  const unexpected = problems.filter((p) => !/ERR_|WebSocket/.test(p));
  assert.deepEqual(unexpected, []);
  console.log('Full lobby passed');
} catch (error) {
  failed = error;
  await photographFailure();
}
await close();
await Promise.all(servers.map((s) => s.close()));
if (failed) console.error(problems.join('\n'), failed);
process.exit(failed ? 1 : 0);
