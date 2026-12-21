// A friend in their own app shares a pack with a host who doesn't have it. The host picks it, it is sent over,
// kept in the host's library, and played. Turning sharing off takes the friend's packs off the host's list.
// Usage: node test/share.js <pack folder> [--link]   (--link sends a bigger pack through a real Cloudflare link)
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { startServer } from '../src/server/server.js';
import { makePlayers } from './players.js';

const [packDir, ...flags] = process.argv.slice(2);
const realLink = flags.includes('--link');
const out = path.join(import.meta.dirname, 'output', realLink ? 'share (link)' : 'share');
await fs.rm(out, { recursive: true, force: true });
const hostLibrary = path.join(out, 'host', 'library');
const friendLibrary = path.join(out, 'friend', 'library');
await fs.mkdir(hostLibrary, { recursive: true });
await fs.cp(packDir, path.join(friendLibrary, 'Shared pack'), { recursive: true });
await fs.writeFile(path.join(friendLibrary, 'Shared pack', '_pack_info.ini'), '[data]\ntitle="Shared pack"\nicon="icon.png"');
// Big enough to need several pieces, which is how packs get past Cloudflare's size limit.
if (realLink) await fs.writeFile(path.join(friendLibrary, 'Shared pack', 'extra.png'), randomBytes(40 * 1024 * 1024));

async function hashes(dir) {
  const files = (await fs.readdir(dir)).filter((f) => !f.startsWith('.')).sort();
  return Promise.all(files.map(async (f) => `${f} ${createHash('sha256').update(await fs.readFile(path.join(dir, f))).digest('hex')}`));
}

const shared = path.join(import.meta.dirname, 'output');
const options = (name, library) => ({
  packDirs: [library],
  library,
  cacheDir: path.join(shared, 'cache'),
  toolsDir: path.join(shared, 'tools'),
  exportDir: path.join(out, name, 'exports'),
  partyDir: path.join(out, name, 'party'),
  ...(!realLink && { tunnel: ({ port, report }) => report({ status: 'open', url: `http://127.0.0.1:${port}` }) }),
  gamebanana: { api: 'http://127.0.0.1:9/', images: 'http://127.0.0.1:9/' }, // never reached
});
const hostApp = await startServer(options('host', hostLibrary));
const friendApp = await startServer(options('friend', friendLibrary));
const { player, shots, problems, close, photographFailure } = makePlayers(out, realLink ? 90000 : 20000);

let failed;
try {
  const alex = await player('alex', hostApp.origin, 440);
  await alex.click('#multiplayer');
  await alex.fill('#playerName', 'Alex');
  await alex.click('#hostPanel .primary');
  await alex.on('room');
  await alex.waitForSelector('#linkReady:not([hidden])', { timeout: 120000 });
  const code = await alex.textContent('#code');
  const link = realLink ? code : `http://${code}`;

  const jess = await player('jess', friendApp.origin, 880);
  await jess.click('#multiplayer');
  await jess.fill('#playerName', 'Jess');
  await jess.fill('#invite', link);
  await jess.click('#joinPanel .primary');
  await jess.on('room');
  assert.ok(await jess.isChecked('#sharePacks'), 'sharing is on to start with');
  await jess.shot('01-switch');

  // The host sees Jess's pack next to their own (they have none).
  await alex.click('#choosePack');
  const card = alex.locator('.friend', { hasText: 'Shared pack' });
  await card.waitFor();
  assert.equal(await card.locator('em').textContent(), 'Jess');
  await alex.waitForTimeout(400);
  await alex.shot('02-friend-pack');

  // Turning sharing off takes Jess's packs away, and on brings them back.
  await jess.click('#room .shareSwitch');
  await card.waitFor({ state: 'detached' });
  await jess.click('#room .shareSwitch');
  await alex.locator('.friend', { hasText: 'Shared pack' }).waitFor();

  // Picking it brings it over, then casting opens with it.
  await jess.evaluate(() => {
    window.seen = [];
    const status = document.querySelector('#room .waiting span');
    new MutationObserver(() => window.seen.push(status.textContent)).observe(status, { childList: true, characterData: true, subtree: true });
  });
  const asked = Date.now();
  await alex.locator('.friend .open', { hasText: 'Shared pack' }).click();
  await alex.on('host');
  console.log(`The pack arrived after ${((Date.now() - asked) / 1000).toFixed(1)} s`);
  await jess.on('guest');
  const seen = await jess.evaluate(() => window.seen);
  assert.ok(seen.some((t) => t.startsWith('Sending “Shared pack” to Alex')), `Jess saw: ${seen.join(' | ')}`);
  await shots('03-playing', alex, jess);
  const kept = await fs.readdir(hostLibrary);
  assert.equal(kept.length, 1, 'the pack is kept in the host’s library');
  assert.deepEqual(await hashes(path.join(hostLibrary, kept[0])), await hashes(path.join(friendLibrary, 'Shared pack')), 'every file arrives unchanged');
  const packs = await alex.evaluate(() => fetch('/packs').then((r) => r.json()));
  assert.ok(packs.some((p) => p.title === 'Shared pack' && !p.problem));

  // The host can go back to choosing a pack, from casting or from the lobby. A pack they have now isn't offered twice.
  await alex.click('#swapPack');
  await alex.on('library');
  await alex.says('#libraryTitle', 'Change pack');
  await alex.locator('#library .open', { hasText: 'Shared pack' }).first().waitFor();
  assert.equal(await alex.locator('.friend').count(), 0, 'a pack the host has is not offered again');
  await alex.waitForTimeout(400);
  await alex.shot('04-change-pack');
  await alex.click('#library .back');
  await alex.on('host');
  await alex.waitForTimeout(400);
  await alex.shot('05-casting-header');
  await alex.click('#host .back');
  await alex.on('room');
  await alex.says('#choosePack', 'Back to casting');
  await alex.waitForTimeout(500);
  await alex.shot('06-lobby-with-pack');
  await alex.click('#changePack');
  await alex.on('library');
  await alex.click('#library .back');
  await alex.on('room');
  await alex.click('#choosePack');
  await alex.on('host');

  assert.equal(problems.length, 0, problems.join('\n'));
  console.log('Sharing works. Pictures are in', out);
} catch (error) {
  failed = error;
  await photographFailure();
} finally {
  await close();
  await hostApp.close?.();
  await friendApp.close?.();
}
if (failed) {
  console.error(failed);
  process.exit(1);
}
process.exit(0);
