import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { parseConfig } from '../src/server/godot-config.js';
import { findPacks, importPack, packFiles, readPack } from '../src/server/packs.js';
import { makeRar } from './gamebanana-standin.js';

async function temp(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'redub-test-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

async function write(dir, files) {
  await fs.mkdir(dir, { recursive: true });
  for (const [name, body] of Object.entries(files)) await fs.writeFile(path.join(dir, name), body);
}

test('parses Godot values', () => {
  const { data } = parseConfig(
    '\uFEFF[data]\r\n\r\ncaption="a \\"b\\"\nsecond; = line"\r\ntimes=[0.000, 3.5]\r\n' +
      'names=Array[String](["A", "B"])\npacked=PackedStringArray("C", "D")\non=true\nd={"k": 1}\n',
  );
  assert.deepEqual(data, {
    caption: 'a "b"\nsecond; = line',
    times: [0, 3.5],
    names: ['A', 'B'],
    packed: ['C', 'D'],
    on: true,
    d: { k: 1 },
  });
});

test('a broken value does not lose the other keys', () => {
  assert.deepEqual(parseConfig('[data]\nbad=what is this\ngood=1').data, { good: 1 });
  assert.deepEqual(parseConfig('[data]\ngood=1\nbad="never closed').data, { good: 1 });
});

test('reads a pack, sorts lines and keeps references inside it', async (t) => {
  const root = await temp(t);
  await write(root, { 'secret.png': 'x' });
  const dir = path.join(root, 'Pack');
  await write(dir, {
    'dub_video.ogv': '',
    '_backing_track.MP3': '',
    'icon.png': '',
    '_pack_info.ini': '[data]\ntitle="T"\nicon="icon.png"',
    '01_a.mp3': '',
    '01_a.txt': '[data]\ncaption="Hi"\nimage="../secret.png"\ndub_timestamps=[9.0, 2.0]\ndub_characters=["A"]',
    '02_b.wav': '',
    '02_b.ini': '[data]\ndub_timestamps=[1.0]', // some packs use .ini
    'extra.mp3': '',
  });
  const pack = await readPack(dir);
  assert.equal(pack.problem, null);
  assert.equal(pack.backing, '_backing_track.MP3');
  assert.deepEqual(
    pack.lines.map((l) => [l.audio, l.times, l.characters, l.image]),
    [
      ['02_b.wav', [1], ['Unnamed'], 'icon.png'],
      ['01_a.mp3', [2, 9], ['A'], 'icon.png'],
    ],
  );
  assert.ok(!packFiles(pack).has('../secret.png'));
});

test('imports nested folders without overwriting, and rejects non-packs', async (t) => {
  const root = await temp(t);
  const library = path.join(root, 'library');
  const download = path.join(root, 'download');
  await write(path.join(download, 'Pack'), { 'dub_video.ogv': '', '_pack_info.ini': '[data]\ntitle="T"' });
  await importPack(download, library);
  await importPack(download, library);
  assert.equal((await findPacks(library)).length, 2);

  await write(path.join(root, 'nope'), { 'a.txt': '' });
  await assert.rejects(importPack(path.join(root, 'nope'), library), /No dub pack/);
  assert.deepEqual((await fs.readdir(library)).sort(), ['Pack', 'Pack (2)']);
});

test('imports a .rar, keeping everything inside the library', async (t) => {
  const root = await temp(t);
  const library = path.join(root, 'library');
  const rar = path.join(root, 'Shared.rar');
  await fs.writeFile(
    rar,
    makeRar({
      'Pack/dub_video.ogv': 'video',
      'Pack/_pack_info.ini': '[data]\ntitle="From a rar"',
      'Pack/01_a.mp3': 'sound',
      'Pack/01_a.txt': '[data]\ndub_timestamps=[1.0]',
      '../escaped.txt': 'should not land outside',
    }),
  );
  assert.deepEqual(
    (await importPack(rar, library)).map((p) => [p.title, path.basename(p.dir)]),
    [['From a rar', 'Pack']],
  );
  assert.deepEqual((await fs.readdir(root)).sort(), ['Shared.rar', 'library']);
  const [pack] = await findPacks(library);
  assert.equal(pack.lines.length, 1);

  await fs.writeFile(rar, 'not really a rar');
  await assert.rejects(importPack(rar, library), /couldn’t be opened/);
});

test('only files a pack can use are added to the library', async (t) => {
  const dir = await temp(t);
  const source = path.join(dir, 'source', 'Pack');
  const useful = ['dub_video.ogv', '_pack_info.ini', '01_A.MP3', '01_A.txt', '01_A.png', '.redub-source.json'];
  const others = ['setup.exe', 'video.mp4.lnk', 'run.bat', 'page.html', 'Desktop.ini', 'noextension'];
  await write(source, Object.fromEntries([...useful, ...others].map((name) => [name, '[data]\ndub_timestamps=[1.0]\n'])));
  await write(path.join(source, 'more'), { 'setup.exe': 'x' });
  const [added] = await importPack(source, path.join(dir, 'library'));
  assert.deepEqual((await fs.readdir(added.dir)).sort(), [...useful].sort());
  assert.equal((await readPack(added.dir)).lines.length, 1);
  assert.equal((await fs.readdir(source)).length, useful.length + others.length + 1, 'the original is left alone');
});
