// Simulated players for the multiplayer tests: real browser windows, each with its own microphone tone.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import ffmpeg from 'ffmpeg-static';
import { chromium } from 'playwright-core';

export function makePlayers(out, timeout) {
  const browsers = [];
  const problems = [];
  async function player(name, url, tone) {
    const wav = path.join(out, `${name}.wav`);
    execFileSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', `sine=${tone}:d=30`, '-ar', '48000', wav]);
    const browser = await chromium.launch({
      channel: 'msedge',
      args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-audio-capture=${wav}`, '--autoplay-policy=no-user-gesture-required'],
    });
    browsers.push(browser);
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, acceptDownloads: true });
    await context.addInitScript(() => {
      localStorage.getItem('redub-settings') ?? localStorage.setItem('redub-settings', '{"delay":0.5,"tail":0}');
      window.sounds = 0;
      window.mics = 0;
      const start = AudioBufferSourceNode.prototype.start;
      AudioBufferSourceNode.prototype.start = function (...args) {
        window.sounds++;
        return start.apply(this, args);
      };
      const Socket = window.WebSocket;
      window.WebSocket = class extends Socket {
        constructor(...args) {
          super(...args);
          window.dropConnection = () => this.close();
        }
      };
      const ask = MediaDevices.prototype.getUserMedia;
      MediaDevices.prototype.getUserMedia = function (...args) {
        window.mics++;
        return ask.apply(this, args);
      };
    });
    const page = await context.newPage();
    page.setDefaultTimeout(timeout);
    page.on('pageerror', (e) => problems.push(`${name}: ${e}`));
    page.on('console', (m) => m.type() === 'error' && problems.push(`${name}: ${m.text()}`));
    await page.goto(url);
    return Object.assign(page, {
      called: name,
      says: (selector, text) => page.waitForFunction(([s, t]) => document.querySelector(s)?.textContent.includes(t), [selector, text]),
      on: (screen) => page.waitForSelector(`#${screen}:not([hidden])`),
      shot: (file) => page.screenshot({ path: path.join(out, `${file}-${name}.png`) }),
    });
  }
  const shots = (name, ...pages) => Promise.all(pages.map((p) => p.shot(name)));
  return {
    player,
    shots,
    problems,
    close: () => Promise.all(browsers.map((b) => b.close())),
    async photographFailure() {
      let i = 0;
      for (const b of browsers) for (const c of b.contexts()) for (const p of c.pages()) await p.screenshot({ path: path.join(out, `failed-${i++}.png`) }).catch(() => {});
    },
  };
}

export async function recordLine(page) {
  const line = await page.textContent('#line');
  await page.keyboard.press(' ');
  await page.says('#record', 'Retake');
  await page.waitForSelector('#next:not(:disabled)');
  await page.keyboard.press('ArrowRight');
  await page.waitForFunction((was) => document.querySelector('#line').textContent !== was || document.querySelector('#booth').hidden || !document.querySelector('#card').hidden || document.querySelector('#record').hidden, line);
}
