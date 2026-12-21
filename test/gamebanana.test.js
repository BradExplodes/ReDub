// Finding and downloading packs, against a stand-in for GameBanana. Nothing here goes online.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { GameBanana, plainText } from '../src/server/gamebanana.js';
import { findPacks } from '../src/server/packs.js';
import { PACK, standIn } from './gamebanana-standin.js';

async function temp(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'redub-gb-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

async function setUp(t) {
  const dir = await temp(t);
  const site = await standIn();
  t.after(site.close);
  const library = path.join(dir, 'packs');
  const gamebanana = new GameBanana({ library, cacheDir: path.join(dir, 'cache'), api: site.api, images: site.images });
  return { site, library, gamebanana };
}

async function finished(gamebanana, id) {
  for (let i = 0; i < 200; i++) {
    const job = gamebanana.status().find((j) => j.id === id);
    if (job && !['waiting', 'downloading', 'adding'].includes(job.state)) return job;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error('The download never finished');
}

test('descriptions keep their words and lose their HTML', () => {
  assert.equal(plainText('<p>One &amp; <b>two</b></p><ul><li>a</li></ul>&#x1F600; &lt;3'), 'One & two\n• a\n😀 <3');
  assert.equal(plainText('<script>x</script>'), 'x');
  assert.equal(plainText('a'.repeat(20), 5), 'aaaaa…');
});

test('lists dub packs, with search and categories passed on safely', async (t) => {
  const { site, gamebanana } = await setUp(t);
  const page = await gamebanana.list({ page: 2, sort: 'newest', category: '48023', search: 'shrek, donkey' });
  assert.equal(page.total, 41);
  assert.deepEqual(
    page.packs.map((p) => [p.id, p.name, p.author, p.category, p.mature, p.installed, p.archive]),
    [
      [1, 'Pack 1', 'Pothas', 'Movies', false, false, 'zip'],
      [2, 'Pack 2', 'Pothas', 'Movies', true, false, 'zip'],
      [4, 'Pack 4', 'Pothas', 'Movies', false, false, '7z'],
      [5, 'Pack 5', 'Pothas', 'Movies', false, false, 'rar'],
    ],
  );
  assert.equal(page.packs[0].image, '/gamebanana/images/img/ss/mods/530-a.jpg');
  const query = new URL(site.asked.find((u) => u.includes('/Mod/Index')), 'http://x').searchParams;
  assert.equal(query.get('_nPage'), '2');
  assert.equal(query.get('_sSort'), 'Generic_Newest');
  assert.equal(query.get('_aFilters[Generic_Category]'), '48023');
  assert.equal(query.get('_aFilters[Generic_Name]'), 'contains,shrek  donkey');

  // Anything but a known category falls back to every dub pack.
  await gamebanana.list({ category: '12345' });
  const fallback = new URL(site.asked.filter((u) => u.includes('/Mod/Index')).at(-1), 'http://x').searchParams;
  assert.equal(fallback.get('_aFilters[Generic_Category]'), '44064');
  assert.deepEqual((await gamebanana.categories()).map((c) => c.name), ['Movies', 'Compilations']);

  // The same page again comes from memory.
  const before = site.asked.length;
  await gamebanana.list({ page: 2, sort: 'newest', category: '48023', search: 'shrek, donkey' });
  assert.equal(site.asked.length, before);
});

test('details are plain text with credits and ratings', async (t) => {
  const { gamebanana } = await setUp(t);
  const pack = await gamebanana.details(1);
  assert.equal(pack.text, 'Hi & welcome\nLine two');
  assert.equal(pack.licence, 'CC BY-NC-ND');
  assert.deepEqual(pack.ratings, ['Crude or Profane']);
  assert.deepEqual(pack.credits, ['Pothas', 'Helper']);
  assert.equal(pack.size, PACK.length);
  assert.equal(pack.problem, null);
  assert.match((await gamebanana.details(4)).problem, /a \.7z file/);
});

test('the lobby can use a download after the pack browser dismisses it', async (t) => {
  const { gamebanana } = await setUp(t);
  gamebanana.download(1, 'Diner');
  const lobby = gamebanana.fetchAndWait(1, 'Diner');
  assert.equal((await finished(gamebanana, 1)).state, 'done');
  gamebanana.dismiss(1);
  assert.equal((await lobby).length, 1);
});

test('downloads a pack into the library and remembers it', async (t) => {
  const { gamebanana, library } = await setUp(t);
  gamebanana.download(1, 'Diner Scene [DUB]');
  const job = await finished(gamebanana, 1);
  assert.equal(job.state, 'done', job.error);
  assert.deepEqual(job.titles, ['Diner']);
  assert.equal(job.received, PACK.length);
  const [pack] = await findPacks(library);
  assert.equal(path.basename(pack.dir), 'Diner Scene [DUB]');
  assert.deepEqual(pack.origin, { gamebanana: 1 });
  assert.equal(pack.lines.length, 1);
  assert.deepEqual((await fs.readdir(library)).sort(), ['Diner Scene [DUB]']);
  assert.equal((await gamebanana.list({})).packs[0].installed, true);
  gamebanana.dismiss(1);
  assert.deepEqual(gamebanana.status(), []);
});

test('cancelling and immediately retrying a pack keeps the replacement download', async (t) => {
  const { site, library, gamebanana } = await setUp(t);
  site.holdDownloads(true);
  gamebanana.download(1, 'First attempt');
  for (let i = 0; i < 200 && !gamebanana.status()[0].received; i++) await new Promise((r) => setTimeout(r, 20));
  assert.ok(gamebanana.status()[0].received > 0);
  gamebanana.cancel(1);
  site.holdDownloads(false);
  gamebanana.download(1, 'Second attempt');
  assert.equal((await finished(gamebanana, 1)).state, 'done');
  assert.deepEqual(await fs.readdir(library), ['Second attempt']);
});

test('downloads a .rar pack too', async (t) => {
  const { gamebanana, library } = await setUp(t);
  gamebanana.download(5, 'Diner in a rar');
  const job = await finished(gamebanana, 5);
  assert.equal(job.state, 'done', job.error);
  const [pack] = await findPacks(library);
  assert.equal(path.basename(pack.dir), 'Diner in a rar');
  assert.deepEqual(pack.origin, { gamebanana: 5 });
  assert.equal(pack.lines.length, 1);
});

test('refuses damaged downloads and files from anywhere else', async (t) => {
  const { gamebanana, library } = await setUp(t);
  gamebanana.download(2, 'Broken');
  assert.match((await finished(gamebanana, 2)).error, /damaged/);
  gamebanana.download(3, 'Elsewhere');
  assert.match((await finished(gamebanana, 3)).error, /isn’t on GameBanana/);
  gamebanana.download(4, 'Not a zip');
  assert.match((await finished(gamebanana, 4)).error, /a \.7z file/);
  assert.deepEqual(await findPacks(library), []);
  assert.deepEqual((await fs.readdir(library)).filter((f) => !f.startsWith('.import-')), []);
});

test('keeps preview pictures, and only GameBanana ones', async (t) => {
  const { site, gamebanana } = await setUp(t);
  const file = await gamebanana.image(['img', 'ss', 'mods', 'a.jpg']);
  assert.equal(await fs.readFile(file, 'utf8'), 'picture');
  const before = site.asked.length;
  assert.equal(await gamebanana.image(['img', 'ss', 'mods', 'a.jpg']), file);
  assert.equal(site.asked.length, before);
  for (const bad of [['..', 'secret.jpg'], ['img', '..', '..', 'a.jpg'], ['img', 'a.exe'], ['other', 'a.jpg']]) {
    await assert.rejects(gamebanana.image(bad), { status: 404 });
  }
});
