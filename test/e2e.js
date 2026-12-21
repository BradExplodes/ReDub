// Plays a real pack on your own from start to finish, with a fake microphone.
// Usage: node test/e2e.js <pack folder> [path to a packaged ReDub executable]
// Screenshots and the exported video go to test/output/<pack name>.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import electronPath from 'electron';
import ffmpeg from 'ffmpeg-static';
import { _electron } from 'playwright-core';

const root = path.join(import.meta.dirname, '..');
const [packDir, packaged] = process.argv.slice(2);
const out = path.join(import.meta.dirname, 'output', path.basename(packDir) + (packaged ? ' (packaged)' : ''));
await fs.rm(out, { recursive: true, force: true });
const library = path.join(out, 'profile', 'packs');
await fs.cp(packDir, path.join(library, 'Test pack'), { recursive: true });
await fs.writeFile(path.join(library, 'Test pack', '_pack_info.ini'), '[data]\ntitle="Test pack"\nicon="icon.png"');
await fs.mkdir(path.join(library, 'Broken pack'));
await fs.writeFile(path.join(library, 'Broken pack', '_pack_info.ini'), '[data]\ntitle="Broken pack"');

// The fake mic hums at 440 Hz, which makes takes easy to spot in the export.
const micFile = path.join(out, 'mic.wav');
execFileSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'sine=440:d=30', '-ar', '48000', micFile]);

const app = await _electron.launch({
  executablePath: packaged ?? electronPath,
  args: [...(packaged ? [] : [root]), '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-audio-capture=${micFile}`],
  env: { ...process.env, REDUB_DATA: path.join(out, 'profile') },
});
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(20000);
  const problems = [];
  page.on('pageerror', (e) => problems.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && problems.push(m.text()));
  let n = 0;
  const shot = (name) => page.screenshot({ path: path.join(out, `${n++}-${name}.png`) });
  const says = (selector, text) => page.waitForFunction(([s, t]) => document.querySelector(s).textContent.startsWith(t), [selector, text]);

  // Count every sound the game starts, to prove that recording is silent.
  await page.evaluate(() => {
    window.sounds = 0;
    for (const type of [AudioBufferSourceNode, OscillatorNode]) {
      const start = type.prototype.start;
      type.prototype.start = function (...args) {
        window.sounds++;
        return start.apply(this, args);
      };
    }
  });

  // Which music is playing: '' for none.
  const music = (name) =>
    page.waitForFunction((n) => [...document.querySelectorAll('audio')].filter((a) => !a.paused && a.currentTime > 0).map((a) => a.id).join() === n, name);

  await page.waitForSelector('.drift');
  await music('menuMusic');
  await page.waitForTimeout(400);
  await shot('title');
  // The real browser stays shut: this only notes what it was asked to open.
  await app.evaluate(({ shell }) => (shell.openExternal = (url) => (globalThis.opened = url)));
  await page.click('#github');
  await page.waitForTimeout(200);
  assert.equal(await app.evaluate(() => globalThis.opened), 'https://github.com/BradExplodes/ReDub');
  await page.click('#allPacks');
  await page.waitForSelector('#library:not([hidden])');
  await page.click('#library .back');
  await page.click('#start');
  await page.fill('#find', 'pack');
  assert.equal(await page.locator('#packs > article .open').count(), 2);
  await page.locator('.open', { hasText: 'Broken pack' }).click();
  await says('#toast', 'This pack has no dub_video');
  await page.waitForTimeout(300);
  await shot('library');
  await page.locator('.open', { hasText: 'Test pack' }).click();
  await page.waitForSelector('#cast .pick img');
  const roles = await page.locator('#cast .pick').count();
  await page.locator('#cast .pick').last().click();
  await says('#total', `${roles - 1} voice`);
  await music('lobbyMusic');
  await page.waitForTimeout(600);
  await shot('cast');
  await page.click('#enter');
  await page.waitForSelector('#booth:not([hidden])', { timeout: 120000 });
  await says('#listen', 'Stop'); // the original line plays by itself
  const marker = () => page.evaluate(() => document.querySelector('#cursor').getBoundingClientRect().left);
  const started = await marker();
  await page.waitForTimeout(300);
  assert.ok((await marker()) > started + 5, 'the marker moves along the waveform');
  await page.waitForTimeout(900);
  await music('');
  await shot('booth');
  const [above, below] = await page.evaluate(() => {
    const words = document.createRange();
    words.selectNodeContents(document.querySelector('#words'));
    const text = words.getBoundingClientRect();
    return [text.top - document.querySelector('#picture').getBoundingClientRect().bottom, document.querySelector('.track').getBoundingClientRect().top - text.bottom];
  });
  assert.ok(Math.abs(above - below) < 4, `the words sit halfway between the video and the waveform (${above}, ${below})`);
  assert.ok(await page.isDisabled('#next'), 'no moving on without a take');
  // Short lines have a narrower waveform, which still belongs in the middle.
  const offCentre = await page.evaluate(() => {
    const track = document.querySelector('.track');
    const { width } = track.style;
    const measured = ['100%', '40%', width].map((w) => {
      track.style.width = w;
      const box = track.getBoundingClientRect();
      return Math.abs(box.left + box.right - innerWidth) / 2;
    });
    return Math.max(...measured);
  });
  assert.ok(offCentre < 2, `the waveform is centred (off by ${offCentre})`);
  const total = Number((await page.textContent('#line')).split(' of ')[1]);

  const before = await page.evaluate(() => window.sounds);
  const pressed = Date.now();
  await page.keyboard.press(' ');
  await says('#record', 'Ready in');
  await page.waitForTimeout(700);
  await shot('run-up');
  await says('#record', 'Stop');
  const delay = (Date.now() - pressed) / 1000;
  assert.ok(delay > 1.9 && delay < 2.8, `the run-up is about two seconds (${delay})`);
  await page.waitForTimeout(500);
  await shot('recording');
  assert.equal(await page.evaluate(() => window.sounds), before, 'nothing plays while recording');
  assert.ok(await page.evaluate(() => [...document.querySelectorAll('video')].every((v) => v.muted)));
  await says('#record', 'Retake');
  await page.waitForTimeout(300);
  await shot('take');

  // Second line: cancel in the run-up, which keeps nothing, then record everything that's left.
  await page.keyboard.press('ArrowRight');
  await says('#line', 'Line 2');
  await page.waitForTimeout(350);
  await shot('second-line');
  await says('#listen', 'Stop');
  await page.keyboard.press(' ');
  await says('#record', 'Ready in');
  await page.keyboard.press(' ');
  await says('#record', 'Record');
  assert.ok(await page.isDisabled('#next'));
  await page.click('#booth .settings');
  for (const id of ['delay', 'tail']) await page.locator(`#${id}`).fill('0');
  await page.waitForTimeout(300);
  await shot('settings');
  await page.click('#settings .primary');
  await page.waitForSelector('#settings', { state: 'hidden' });
  for (let i = 2; i <= total; i++) {
    await says('#line', `Line ${i} `);
    await page.keyboard.press(' ');
    await says('#record', 'Retake');
    await page.keyboard.press('ArrowRight');
  }

  await page.waitForSelector('#premiere[data-state=working]:not([hidden])');
  assert.equal(await page.isVisible('#waveMatch'), false);
  assert.equal(await page.isVisible('#headerMatch'), false);
  await page.waitForTimeout(700);
  await shot('making');
  await page.waitForSelector('#premiere[data-state=ready]');
  assert.ok(await page.isVisible('#waveMatch'));
  const match = await page.textContent('#waveMatch strong');
  assert.match(match, /^(100|[1-9]?\d)%$/);
  assert.equal(await page.isVisible('#headerMatch'), false);
  await music('');
  await page.waitForTimeout(600);
  await shot('ready');
  await page.click('#playFilm');
  await page.waitForFunction(() => document.querySelector('#film').currentTime > 2);
  assert.ok(await page.isVisible('#headerMatch'));
  assert.equal(await page.textContent('#headerMatch'), `${match} match`);
  await shot('playing');
  await page.waitForSelector('#premiere.idle');
  await page.waitForTimeout(300);
  await shot('idle');

  const file = path.join(out, 'export.mp4');
  await app.evaluate(({ session }, target) => session.defaultSession.prependOnceListener('will-download', (_, item) => item.setSavePath(target)), file);
  await page.mouse.move(300, 300);
  await page.mouse.move(320, 320);
  await page.click('#saveFilm');
  await says('#toast', 'Saved to');
  await page.evaluate(() => {
    const seek = document.querySelector('#seek');
    seek.value = seek.max - 0.4;
    seek.dispatchEvent(new Event('input'));
    seek.dispatchEvent(new Event('change'));
  });
  await page.waitForSelector('#premiere[data-state=ended]');
  await page.click('#filmDone');
  await page.waitForSelector('#library:not([hidden])'); // saved, so there's nothing to warn about
  assert.deepEqual(problems, []);
  console.log(`${path.basename(out)}: dubbed ${total} lines and exported ${(await fs.stat(file)).size} bytes`);
} catch (error) {
  await (await app.firstWindow()).screenshot({ path: path.join(out, 'failed.png') }).catch(() => {});
  throw error;
} finally {
  await app.evaluate(({ app: a }) => a.exit()).catch(() => {});
}
