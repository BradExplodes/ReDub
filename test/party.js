// Plays multiplayer with three real players: a host, a friend in a browser, and a friend in their own app.
// Each has a microphone with its own tone, so the finished video shows who ended up where.
// Usage: node test/party.js <pack folder> [--link]   (--link goes through a real Cloudflare link)
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { startServer } from '../src/server/server.js';
import { makePlayers, recordLine } from './players.js';

const [packDir, ...flags] = process.argv.slice(2);
const realLink = flags.includes('--link');
const out = path.join(import.meta.dirname, 'output', realLink ? 'party (link)' : 'party');
await fs.rm(out, { recursive: true, force: true });
await fs.mkdir(path.join(out, 'packs'), { recursive: true });
await fs.cp(packDir, path.join(out, 'packs', 'Test pack'), { recursive: true });
await fs.writeFile(path.join(out, 'packs', 'Test pack', '_pack_info.ini'), '[data]\ntitle="Test pack"\nicon="icon.png"');

const shared = path.join(import.meta.dirname, 'output'); // conversions and cloudflared are slow to fetch, so keep them
const options = (name, packs) => ({
  packDirs: packs,
  cacheDir: path.join(shared, 'cache'),
  toolsDir: path.join(shared, 'tools'),
  exportDir: path.join(out, name, 'exports'),
  partyDir: path.join(out, name, 'party'),
  ...(!realLink && { tunnel: ({ port, report }) => report({ status: 'open', url: `http://127.0.0.1:${port}` }) }),
});
const hostApp = await startServer(options('host', [path.join(out, 'packs')]));
const friendApp = await startServer(options('friend', []));

const { player, shots, problems, close, photographFailure } = makePlayers(out, realLink ? 60000 : 20000);

// Which music someone hears: '' for none.
const music = (name, ...people) =>
  Promise.all(
    people.map((p) => p.waitForFunction((n) => [...document.querySelectorAll('audio')].filter((a) => !a.paused && a.currentTime > 0).map((a) => a.id).join() === n, name)),
  );

let failed;
try {
  // ---- Getting together ----
  const alex = await player('alex', hostApp.origin, 440);
  await alex.click('#multiplayer');
  await alex.fill('#playerName', 'Alex');
  await alex.waitForTimeout(400);
  await alex.shot('01-start');
  await alex.click('#hostPanel .primary');
  await alex.on('room');
  if (realLink) await alex.shot('02-opening');
  await alex.waitForSelector('#linkReady:not([hidden])', { timeout: 120000 });
  const link = await alex.evaluate(() => document.querySelector('#code').textContent).then((code) => (realLink ? `https://${code}.trycloudflare.com` : `http://${code}`));

  const sam = await player('sam', link, 660);
  await sam.says('#multiTitle', 'Join Alex’s lobby');
  await sam.fill('#playerName', 'Sam');
  await sam.waitForTimeout(300);
  await sam.shot('03-browser');
  await sam.click('#joinPanel .primary');
  await sam.on('room');
  const jess = await player('jess', friendApp.origin, 880);
  await jess.click('#multiplayer');
  await jess.fill('#playerName', 'Jess');
  await jess.fill('#invite', 'no-such-lobby.invalid');
  await jess.click('#joinPanel .primary');
  await jess.says('#toast', 'Couldn’t find that lobby');
  problems.length = 0; // that one was on purpose
  await jess.fill('#invite', realLink ? new URL(link).hostname.split('.')[0] : link);
  await jess.click('#joinPanel .primary');
  await jess.on('room');
  await alex.says('#roomStatus', '3 players');
  await music('lobbyMusic', alex, sam, jess);
  await alex.waitForTimeout(400);
  await shots('04-lobby', alex, sam);

  // Friends can't see the host's library, export or files.
  for (const url of ['/packs', '/party/takes/0/x', '/party/../packs', '/exports/x']) {
    assert.equal((await sam.request.get(link + url)).status(), 404, url);
  }
  assert.equal((await sam.request.post(`${link}/party/host`, { data: '{}' })).status(), 404);
  assert.equal((await sam.request.post(`${link}/party/takes/0`, { data: 'x' })).status(), 403);

  // ---- Casting ----
  await alex.click('#choosePack');
  await alex.waitForTimeout(900);
  await music('lobbyMusic', alex); // looking for a pack doesn't change it
  await alex.locator('.open', { hasText: 'Test pack' }).click();
  await alex.on('host');
  await sam.on('guest');
  const began = Date.now();
  const tile = (name) => alex.locator('#hostList .pick', { hasText: name });
  const row = (name) => alex.locator('#players .player', { hasText: name });
  await tile('Charlie').click();
  await row('Sam').click();
  await tile('Charlie').click();
  await row('Everyone').click();
  await tile('Random Guy').click();
  await alex.waitForTimeout(700);
  await shots('05-casting', alex, sam, jess);
  await alex.waitForSelector('#startGame:not(:disabled)', { timeout: 240000 });
  console.log(`Everyone had the pack after ${((Date.now() - began) / 1000).toFixed(1)} s`);
  await sam.says('#myParts', 'You’re voicing');

  // ---- Taking turns ----
  await alex.click('#startGame');
  await Promise.all([alex, sam, jess].map((p) => p.on('booth')));
  // The original plays by itself, for everyone.
  await sam.says('#watching strong', 'The original line');
  await music('', alex, sam, jess);
  await alex.waitForTimeout(600);
  await shots('06-turn', alex, sam, jess);
  await alex.says('#listen', 'Original');
  const heard = () => Promise.all([sam, jess].map((p) => p.evaluate(() => window.sounds)));
  const before = await heard();
  await alex.keyboard.press('l');
  await sam.says('#watching strong', 'The original line');
  await alex.says('#listen', 'Original');
  assert.deepEqual(await heard(), before.map((n) => n + 1), 'replaying the original plays it for everyone');
  await alex.keyboard.press(' ');
  await sam.says('#watching strong', 'Alex is recording');
  await alex.waitForTimeout(700);
  await shots('07-recording', alex, sam);
  await alex.says('#record', 'Retake');
  await Promise.all([alex, sam, jess].map((p) => p.waitForFunction(() => /^1 of \d+ lines done$/.test(document.querySelector('#linesDone').textContent))));
  assert.deepEqual(await heard(), before.map((n) => n + 1), 'nobody hears the take');
  await alex.keyboard.press('ArrowRight');
  await jess.says('#line', 'Line 2');
  const turnOf = async (page) => {
    for (;;) {
      await recordLine(page);
      if (await page.evaluate(() => document.querySelector('#record').hidden || !document.querySelector('#card').hidden || document.querySelector('#booth').hidden)) return;
    }
  };
  await turnOf(alex);
  await sam.waitForSelector('#record:not([hidden])');
  await alex.says('#watching', 'Sam');
  await alex.waitForTimeout(500);
  await shots('08-next', alex, sam);
  for (const [name, width, height] of [['phone', 390, 844], ['landscape', 844, 390]]) {
    await sam.setViewportSize({ width, height });
    await sam.waitForTimeout(300);
    await sam.shot(`08-${name}`);
  }
  await sam.setViewportSize({ width: 1280, height: 720 });
  await turnOf(sam);

  // Everyone, at the same moment. The host leads.
  await alex.waitForSelector('#record:not([hidden])');
  await jess.says('#watching strong', 'Everyone');
  await alex.waitForTimeout(300);
  await jess.shot('09-everyone');
  await alex.keyboard.press(' ');
  await alex.waitForTimeout(800);
  await shots('10-together', alex, jess);
  await alex.waitForSelector('#next:not(:disabled)');
  await alex.keyboard.press('ArrowRight');
  for (let i = 1; i < 4; i++) await recordLine(alex);

  // ---- The premiere ----
  await sam.on('premiere');
  await sam.waitForTimeout(500);
  await sam.shot('11-making');
  for (const p of [alex, sam, jess]) await p.waitForSelector('#premiere[data-state=ready]', { timeout: 90000 });
  await alex.waitForSelector('#playFilm:not(:disabled)');
  await alex.waitForTimeout(500);
  const standings = (page) => page.locator('#leaderboard li').evaluateAll((rows) =>
    rows.map((row) => ['span', 'strong', 'b'].map((tag) => row.querySelector(tag).textContent)),
  );
  const board = await standings(alex);
  assert.equal(board.length, 3);
  const average = Math.round(board.reduce((sum, [, , score]) => sum + parseInt(score, 10), 0) / board.length);
  for (const p of [alex, sam, jess]) {
    assert.ok(await p.isVisible('#waveMatch'));
    assert.ok(await p.isVisible('#leaderboard'));
    assert.deepEqual(await standings(p), board);
    assert.equal((await p.textContent('#leaderboard .mine strong')).toLowerCase(), p.called);
    assert.equal(await p.textContent('#waveMatch strong'), `${average}%`);
    assert.equal(await p.textContent('#waveMatch span'), 'Team waveform match');
  }
  await shots('12-ready', alex, sam);
  await alex.click('#playFilm');
  await sam.waitForFunction(() => document.querySelector('#film').currentTime > 3);
  const times = await Promise.all([alex, sam, jess].map((p) => p.evaluate(() => [document.querySelector('#film').currentTime, Date.now()])));
  const starts = times.map(([t, now]) => now / 1000 - t);
  const spread = Math.max(...starts) - Math.min(...starts);
  console.log(`Players were within ${Math.round(spread * 1000)} ms of each other`);
  assert.ok(spread < 0.35, `the film is in step (${spread})`);
  await shots('13-playing', alex, sam);
  assert.ok(!(await alex.isVisible('#leaderboard')));
  await alex.keyboard.press(' ');
  await jess.waitForSelector('#premiere[data-state=paused]');
  await sam.keyboard.press(' ');
  await sam.waitForTimeout(300);
  assert.equal(await sam.getAttribute('#premiere', 'data-state'), 'paused', 'only the host controls the film');
  for (const [p, name] of [[alex, 'host'], [sam, 'browser'], [jess, 'app']]) {
    const [file] = await Promise.all([p.waitForEvent('download'), p.click('#saveFilm')]);
    await file.saveAs(path.join(out, `${name}.mp4`));
    assert.equal(file.suggestedFilename(), 'Test pack - ReDub.mp4');
  }

  await alex.evaluate(() => {
    const seek = document.querySelector('#seek');
    seek.value = seek.max - 1;
    seek.dispatchEvent(new Event('input'));
    seek.dispatchEvent(new Event('change'));
  });
  await alex.click('#toggleFilm');
  for (const p of [alex, sam, jess]) {
    await p.waitForSelector('#premiere[data-state=ended] #leaderboard');
    assert.equal(await p.textContent('#headerMatch'), `${average}% team match`);
    assert.deepEqual(await standings(p), board);
  }
  await shots('13-results', alex, sam);

  // ---- Again, all at the same time, with someone leaving halfway ----
  await alex.click('#filmDone');
  await Promise.all([alex.on('host'), sam.on('guest'), jess.on('guest')]);
  await alex.click('#clearHost');
  await row('Jess').click();
  await tile('Random Guy').click();
  await row('Alex').or(row('You (host)')).first().click();
  await tile('Charlie').click();
  await alex.click('#host .switch');
  await alex.waitForSelector('#startGame:not(:disabled)');
  await alex.click('#startGame');
  await sam.says('#card h2', 'You’re done');
  await jess.waitForSelector('#record:not([hidden])');
  await sam.waitForTimeout(400);
  await sam.shot('14-same-time');
  await jess.keyboard.press(' ');
  await jess.says('#record', 'Retake');
  for (let i = 0; i < 13; i++) {
    await alex.keyboard.press(' ');
    await alex.says('#record', 'Retake');
    await alex.keyboard.press('ArrowRight');
  }
  await alex.says('#card h2', 'You’re done');
  await jess.close();
  await alex.says('#card .roster', 'Lost connection');
  await alex.waitForTimeout(400);
  await alex.shot('15-waiting');
  await alex.locator('#card .player', { hasText: 'Jess' }).click();
  await alex.waitForTimeout(400);
  await alex.shot('16-absent');
  await alex.locator('#absentGive .player', { hasText: 'Sam' }).click();
  await sam.says('#toast', 'gave you 3 lines');
  for (let i = 0; i < 3; i++) {
    await sam.keyboard.press(' ');
    await sam.says('#record', 'Retake');
    await sam.keyboard.press('ArrowRight');
  }
  await alex.waitForSelector('#premiere[data-state=ready]', { timeout: 60000 });
  await alex.waitForSelector('#playFilm:not(:disabled)');
  assert.deepEqual(await standings(alex), await standings(sam));
  assert.ok((await standings(alex)).some(([, name, score]) => name === 'Jess' && score.endsWith('%')));

  // Closing the lobby sends everyone home.
  await alex.click('#premiere .back');
  await alex.click('#confirm [value=leave]');
  await alex.on('multi');
  await sam.says('#toast', 'The host closed the lobby');
  for (const p of [alex, sam]) assert.equal(await p.evaluate(() => window.mics), 1, `${p.called} was asked for the microphone once`);
  assert.deepEqual(problems, []);
  console.log('Multiplayer passed');
} catch (error) {
  failed = error;
  await photographFailure();
}
await close();
await Promise.all([hostApp.close(), friendApp.close()]);
if (failed) {
  console.error(problems.join('\n'));
  console.error(failed);
}
process.exit(failed ? 1 : 0);
