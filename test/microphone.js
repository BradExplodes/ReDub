// node test/microphone.js — headless, with two synthetic inputs and no hardware access.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { startServer } from '../src/server/server.js';

const server = await startServer({ packDirs: [], cacheDir: 'test/output/cache', exportDir: 'test/output/exports', partyDir: 'test/output/mic-party' });
const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--mute-audio', '--use-fake-device-for-media-stream'] });
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(7000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript(() => {
    localStorage.setItem('redub-settings', JSON.stringify({ motion: false, sounds: 0, music: 0 }));
    window.inputs = [];
    const devices = ['quiet', 'loud', 'missing', 'wrong'];
    navigator.mediaDevices.enumerateDevices = async () =>
      devices.map((deviceId) => ({ kind: 'audioinput', deviceId, label: deviceId }));
    navigator.mediaDevices.getUserMedia = async ({ audio }) => {
      const id = audio.deviceId?.exact ?? 'quiet';
      if (id === 'missing') throw new DOMException('Unplugged', 'OverconstrainedError');
      const ctx = new AudioContext({ sampleRate: 48000 });
      const dest = ctx.createMediaStreamDestination();
      const tone = ctx.createOscillator();
      tone.connect(new GainNode(ctx, { gain: id === 'loud' ? 0.5 : 0.02 })).connect(dest);
      tone.start();
      const track = dest.stream.getAudioTracks()[0];
      track.getSettings = () => ({ deviceId: id === 'wrong' ? 'quiet' : id });
      inputs.push(track);
      return dest.stream;
    };
  });
  await page.goto(server.origin);
  await page.click('#title .settings');
  await page.click('#testMic');
  const meter = (low, high) => page.waitForFunction(([a, b]) => {
    const value = parseFloat(document.querySelector('#meter').style.width);
    return value >= a && value <= b;
  }, [low, high]);
  await meter(10, 25);
  await page.selectOption('#device', 'loud');
  await meter(75, 95);
  assert.equal(await page.evaluate(() => inputs[0].readyState), 'ended');

  // Keep the microphone open for the game while closing the test panel.
  await page.evaluate(async () => {
    window.audio = await import('/audio.js');
    window.game = await import('/settings.js');
    await game.holdMic('party');
  });
  await page.click('#settings .primary');
  async function capture() {
    return page.evaluate(async () => {
      await game.holdMic('booth');
      game.mic.start();
      const ctx = audio.audioContext();
      const start = ctx.currentTime;
      await new Promise((done) => setTimeout(done, 250));
      return audio.loudness(game.mic.stop(start, ctx.currentTime));
    });
  }
  assert.ok((await capture()) > 0.25);
  assert.equal(await page.evaluate(() => inputs.length), 2, 'the recorder reuses the tested input');
  await page.click('#title .settings');
  await page.selectOption('#device', 'quiet');
  const quiet = await capture();
  assert.ok(quiet > 0.005 && quiet < 0.03);
  assert.equal(await page.evaluate(() => inputs[1].readyState), 'ended');
  for (const id of ['missing', 'wrong']) {
    await page.selectOption('#device', id);
    await page.waitForSelector('#micError');
    assert.equal(await page.evaluate(() => inputs.every((t) => t.readyState === 'ended')), true);
  }
  await page.selectOption('#device', '');
  await page.click('#testMic');
  await meter(10, 25);
  assert.ok(await page.isHidden('#micError'));
  await page.evaluate(() => {
    const device = document.querySelector('#device');
    for (const value of ['missing', 'quiet', 'loud']) {
      device.value = value;
      device.dispatchEvent(new Event('change'));
    }
  });
  await meter(75, 95);
  assert.ok(await page.isHidden('#micError'));
  assert.ok((await capture()) > 0.25);
  assert.deepEqual(errors, []);
  console.log('Input selection, live meter, recording and unavailable-device checks passed');
} finally {
  await browser.close();
  await server.close();
}
