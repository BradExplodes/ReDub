// Updates an installed ReDub to a newer version, from a stand-in for GitHub.
// This really replaces the installed app, so it's meant for GitHub's test machines, not your own PC.
// Usage: node test/update.js <installed ReDub.exe or AppImage> <folder with the newer build> --replace-it
// Screenshots go to test/output/update.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, readFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { _electron } from 'playwright-core';

const [installed, newer, agreed] = process.argv.slice(2);
if (agreed !== '--replace-it') throw new Error('This replaces the installed app. Add --replace-it if that’s what you want.');
const windows = process.platform === 'win32';
const out = path.join(import.meta.dirname, 'output', 'update');
await fs.rm(out, { recursive: true, force: true });
await fs.mkdir(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const listing = await fs.readFile(path.join(newer, windows ? 'latest.yml' : 'latest-linux.yml'), 'utf8');
const version = /^version: (.+)$/m.exec(listing)[1].trim();
const build = /^path: (.+)$/m.exec(listing)[1].trim();

let mode = 'good'; // or: damaged, slow, none (nothing newer), down
const site = http.createServer(async (req, res) => {
  const name = path.basename(decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (mode === 'down') return req.socket.destroy();
  if (name.endsWith('.yml')) return res.end(mode === 'none' ? listing.replace(/^version: .+$/m, 'version: 0.0.1') : listing);
  if (name !== build) return res.writeHead(404).end();
  const file = path.join(newer, build);
  const { size } = await fs.stat(file);
  res.writeHead(200, { 'Content-Length': size });
  if (mode === 'damaged') return res.end(Buffer.alloc(size));
  if (mode === 'good') return createReadStream(file).pipe(res);
  for await (const chunk of createReadStream(file, { highWaterMark: 1 << 20 })) {
    if (res.destroyed) return;
    res.write(chunk);
    await wait(100);
  }
  res.end();
});
await new Promise((r) => site.listen(0, '127.0.0.1', r));

async function open() {
  const app = await _electron.launch({
    executablePath: installed,
    env: { ...process.env, REDUB_DATA: path.join(out, 'profile'), REDUB_UPDATES: `http://127.0.0.1:${site.address().port}` },
  });
  const page = await app.firstWindow();
  page.setDefaultTimeout(30000);
  const says = (selector, text) => page.waitForFunction(([s, t]) => document.querySelector(s).textContent.includes(t), [selector, text]);
  return { app, page, says, shot: (name) => page.screenshot({ path: path.join(out, `${name}.png`) }) };
}

try {
  // Nothing newer, or no connection: nothing is said.
  for (mode of ['none', 'down']) {
    const { app, page } = await open();
    await page.waitForSelector('#title:not([hidden])');
    await wait(4000);
    assert.equal(await page.locator('#update[open]').count(), 0, `no pop-up when the site is ${mode}`);
    await app.close();
  }
  console.log('Stays quiet when there’s nothing newer, or no connection');

  // Not now: it goes away, and doesn't come back until the app is opened again.
  mode = 'good';
  {
    const { app, page, says, shot } = await open();
    await page.waitForSelector('#update[open]');
    await says('#updateText', `ReDub ${version} is out`);
    await wait(400);
    await shot('0-offer');
    await page.click('#update .later');
    await page.waitForSelector('#update', { state: 'hidden' });
    await page.click('#start');
    await page.waitForSelector('#library:not([hidden])');
    await page.click('#library .back');
    await page.waitForSelector('#title:not([hidden])');
    await wait(500);
    assert.equal(await page.locator('#update[open]').count(), 0, 'it only asks once');
    await app.close();
  }
  console.log('Not now leaves the player alone');

  // A damaged download is refused, and one on its way can be cancelled.
  {
    const { app, page, says, shot } = await open();
    await page.waitForSelector('#update[open]');
    mode = 'damaged';
    await page.click('#update .go');
    await says('#updateText', 'didn’t work');
    await wait(400);
    await shot('1-failed');
    mode = 'slow';
    await page.click('#update .go');
    await page.waitForFunction(() => parseFloat(document.querySelector('#update .bar i').style.width) > 10);
    await shot('2-downloading');
    await page.click('#update .later');
    await page.waitForSelector('#update', { state: 'hidden' });
    await app.close();
  }
  console.log('Refuses a damaged download, and can be cancelled');

  // The real thing.
  mode = 'good';
  const { page } = await open();
  await page.waitForSelector('#update[open]');
  await page.click('#update .go');
  const sum = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
  const wanted = windows ? version : sum(path.join(newer, build));
  const replaced = async () => {
    if (windows) {
      const script = `(Get-Item -LiteralPath '${installed}').VersionInfo.ProductVersion`;
      return execFileSync('powershell', ['-NoProfile', '-Command', script], { encoding: 'utf8' }).trim().startsWith(wanted);
    }
    const names = (await fs.readdir(path.dirname(installed))).filter((n) => n.endsWith('.AppImage'));
    return names.length === 1 && sum(path.join(path.dirname(installed), names[0])) === wanted;
  };
  const running = () => {
    const list = windows ? execFileSync('tasklist', ['/FI', 'IMAGENAME eq ReDub.exe'], { encoding: 'utf8' }) : execFileSync('ps', ['-eo', 'args'], { encoding: 'utf8' });
    return windows ? list.includes('ReDub.exe') : /\/redub( |$)/im.test(list);
  };
  const until = async (check, what) => {
    for (const end = Date.now() + 90000; Date.now() < end; await wait(1000)) if (await Promise.resolve().then(check).catch(() => false)) return;
    throw new Error(`Timed out waiting: ${what}`);
  };
  await until(replaced, 'the app is replaced');
  await until(running, 'the new version opens');
  await wait(3000);
  assert.ok(running(), 'and stays open');
  console.log(`Updated to ${version}, and it opened again`);
} finally {
  site.close();
  site.closeAllConnections();
}
process.exit();
