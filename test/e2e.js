// Plays a real pack from start to finish with a fake microphone.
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
await fs.cp(packDir, path.join(out, 'profile', 'packs', 'Test pack'), { recursive: true });
await fs.writeFile(path.join(out, 'profile', 'packs', 'Test pack', '_pack_info.ini'), '[data]\ntitle="Test pack"\nicon="icon.png"');

// The fake mic beeps at 440 Hz, which makes takes easy to spot in the export.
const micFile = path.join(out, 'mic.wav');
execFileSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'sine=440:d=30', '-ar', '48000', micFile]);

const app = await _electron.launch({
  executablePath: packaged ?? electronPath,
  args: [...(packaged ? [] : [root]), '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-audio-capture=${micFile}`],
  env: { ...process.env, REDUB_DATA: path.join(out, 'profile') },
});
try {
  const page = await app.firstWindow();
  const problems = [];
  page.on('pageerror', (e) => problems.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && problems.push(m.text()));
  const shot = (name) => page.screenshot({ path: path.join(out, `${name}.png`) });

  const view = (id) => page.waitForFunction((v) => !document.getElementById(v).hidden && getComputedStyle(document.getElementById('iris')).visibility === 'hidden', id, { timeout: 120000 });
  const taken = (n) => page.waitForFunction((i) => document.querySelectorAll('#lines button')[i].classList.contains('done'), n, { timeout: 20000 });
  const heard = () => page.waitForFunction(() => document.getElementById('record').ariaDisabled === 'false', null, { timeout: 20000 });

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

  await page.waitForTimeout(900);
  await shot('0-title');
  await page.click('#play-game');
  await view('library');
  await page.waitForSelector('.vhs');
  await page.waitForTimeout(300);
  await shot('1-library');
  await page.locator('.vhs', { hasText: 'Test pack' }).click();
  await view('cast');
  await page.waitForTimeout(700);
  await page.locator('.polaroid').last().click();
  await page.waitForTimeout(300);
  await shot('2-cast');
  await page.click('#start');
  await view('booth');

  // The original plays by itself, and recording is locked until it has.
  await page.waitForTimeout(500);
  await shot('3-listen');
  await page.keyboard.press(' ');
  assert.equal(await page.textContent('#record b'), 'Listen…', 'cannot record before hearing the line');
  await heard();
  await page.waitForTimeout(300);
  await shot('4-your-turn');

  const before = await page.evaluate(() => window.sounds);
  const pressed = Date.now();
  await page.keyboard.press(' ');
  await page.waitForTimeout(650);
  await shot('5-countdown');
  await page.waitForSelector('#sign.live');
  const delay = (Date.now() - pressed) / 1000;
  assert.ok(delay > 0.9 && delay < 1.7, `the default countdown is about a second (${delay})`);
  await page.waitForTimeout(500);
  await shot('6-recording');
  assert.equal(await page.evaluate(() => window.sounds), before, 'nothing plays while recording');
  assert.ok(await page.evaluate(() => [...document.querySelectorAll('video')].every((v) => v.muted)));
  await taken(0);
  await page.waitForTimeout(350);
  await shot('7-take');

  // Second line: cancel in the countdown, then record it.
  await page.keyboard.press('ArrowRight');
  await heard();
  await page.keyboard.press(' ');
  await page.waitForTimeout(400);
  await page.keyboard.press(' ');
  await page.waitForTimeout(300);
  assert.equal(await page.locator('#lines button.done').count(), 1, 'a cancelled countdown keeps nothing');
  await page.keyboard.press(' ');
  await taken(1);

  await page.click('#to-premiere');
  await view('premiere');
  await page.waitForTimeout(400);
  await shot('8-card');
  await page.waitForFunction(() => document.getElementById('premiere-video').currentTime > 2, null, { timeout: 15000 });
  await shot('9-premiere');

  const file = path.join(out, 'export.mp4');
  await app.evaluate(({ session }, target) => session.defaultSession.once('will-download', (_, item) => {
    item.setSavePath(target);
    item.once('done', (__, state) => (globalThis.downloaded = state));
  }), file);
  await page.click('#save');
  for (let i = 0; i < 100 && !(await app.evaluate(() => globalThis.downloaded)); i++) await page.waitForTimeout(200);
  assert.equal(await app.evaluate(() => globalThis.downloaded), 'completed');
  await page.evaluate(() => {
    const video = document.getElementById('premiere-video');
    video.currentTime = video.duration - 0.3;
  });
  await page.waitForSelector('#card:not([hidden])', { timeout: 15000 });
  await shot('10-end');
  await page.click('#premiere [data-settings]');
  await page.waitForTimeout(600);
  await shot('11-settings');
  assert.deepEqual(problems, []);
  console.log(`${path.basename(out)}: dubbed and exported ${(await fs.stat(file)).size} bytes`);
} finally {
  await app.close();
}
