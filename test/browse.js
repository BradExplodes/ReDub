// Finds a pack on a stand-in for GameBanana, downloads it in the app and starts playing it.
// Usage: node test/browse.js <pack folder> [path to a packaged ReDub executable]
// Screenshots go to test/output/browse.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import electronPath from 'electron';
import { _electron } from 'playwright-core';
import { makeZip, standIn } from './gamebanana-standin.js';

const root = path.join(import.meta.dirname, '..');
const [packDir, packaged] = process.argv.slice(2);
const out = path.join(import.meta.dirname, 'output', 'browse');
await fs.rm(out, { recursive: true, force: true });
await fs.mkdir(out, { recursive: true });

const files = {};
for (const name of await fs.readdir(packDir)) files[`Downloaded/${name}`] = await fs.readFile(path.join(packDir, name));
files['Downloaded/_pack_info.ini'] = '[data]\ntitle="Downloaded pack"\nicon="icon.png"';
const site = await standIn(makeZip(files));

const app = await _electron.launch({
  executablePath: packaged ?? electronPath,
  args: packaged ? [] : [root],
  env: { ...process.env, REDUB_DATA: path.join(out, 'profile'), REDUB_GAMEBANANA: site.images },
});
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(20000);
  const problems = [];
  page.on('pageerror', (e) => problems.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && !m.text().includes('502') && problems.push(m.text()));
  let n = 0;
  const shot = (name) => page.screenshot({ path: path.join(out, `${n++}-${name}.png`) });
  const says = (selector, text) => page.waitForFunction(([s, t]) => document.querySelector(s)?.textContent.includes(t), [selector, text]);
  const card = (i) => page.locator('#gbPacks article').nth(i);

  await page.click('#start');
  // A packaged app starts with no packs, so it offers Find packs in the middle of the page.
  await page.locator('#findButton:visible, .noPacks .findOnline').first().click();
  await page.waitForSelector('#browse:not([hidden])');
  await page.waitForSelector('#gbPacks article');
  await says('#gbCount', '41');
  await says('#gbPage', '1 / 2');
  await page.waitForTimeout(500);
  await shot('find');
  assert.equal(await page.locator('#gbPacks article').count(), 4);
  assert.equal(await card(3).getAttribute('data-state'), '', 'a .rar pack can be downloaded');
  assert.equal(await card(2).getAttribute('data-state'), 'locked', 'a .7z pack can’t be downloaded');
  assert.equal(await card(2).locator('.get').getAttribute('title'), 'Can’t add .7z packs yet');
  assert.ok(await card(1).evaluate((n) => n.classList.contains('mature')), 'mature packs are blurred');
  assert.ok(await page.locator('#gbCategory option', { hasText: 'Movies' }).count(), 'categories load');

  // The queue follows you back to the library, including packs off the current page.
  site.holdDownloads(true);
  for (const i of [0, 1, 3]) await card(i).locator('.get').click();
  await says('#browse .downloads span', '3');
  await page.click('#browse .downloads');
  const row = (id) => page.locator(`#downloads li[data-id="${id}"]`);
  await says('#downloads .queueSummary', '2 downloading · 1 waiting');
  await says('#downloads li small', '33%');
  await page.waitForTimeout(350);
  await shot('queue');
  await row(5).locator('button').click();
  await row(5).waitFor({ state: 'detached' });
  assert.ok(!site.asked.includes('/dl/5'), 'the queued pack never started');
  await page.keyboard.press('Escape');
  await card(3).locator('.get').click();
  await page.click('#browse .back');
  await says('#library .downloads span', '3');
  await page.click('#library .downloads');
  await row(1).locator('button').click();
  await row(1).waitFor({ state: 'detached' });
  await page.waitForSelector('#downloads li[data-id="5"][data-state="downloading"]');
  assert.ok(await row(2).isVisible());
  for (const id of [2, 5]) await row(id).locator('button').click();
  await says('#downloads .queueSummary', 'No downloads');
  await page.click('#downloads .flat');
  site.holdDownloads(false);
  await page.locator('#findButton:visible, .noPacks .findOnline').first().click();
  await page.waitForSelector('#gbPacks article');

  // A damaged download is refused, and can be tried again.
  await card(1).locator('.get').click();
  await says('#toast', 'damaged');
  await page.waitForFunction(() => document.querySelectorAll('#gbPacks article')[1].dataset.state === 'failed');
  await says('#gbPacks article:nth-child(2) small', 'Couldn’t download');

  // A .rar pack downloads straight from its card.
  await card(3).locator('.get').click();
  await page.waitForFunction(() => document.querySelectorAll('#gbPacks article')[3].dataset.state === 'have', null, { timeout: 60000 });
  await says('#toast', 'Added Diner');

  // The details, then the download.
  await card(0).locator('.open').click();
  await says('#gbPack .about', 'Hi & welcome');
  await says('#gbPack .facts', 'Crude or Profane');
  await says('#gbPack .by', 'with Helper');
  await page.waitForTimeout(300);
  await shot('details');
  // A long description scrolls by itself, and never the whole pop-up.
  const scrolls = await page.evaluate(() => {
    const about = document.querySelector('#gbPack .about');
    const text = about.textContent;
    about.textContent = 'A long description. '.repeat(200);
    const over = (n) => n.scrollHeight > n.clientHeight + 1;
    const found = [over(document.querySelector('#gbPack')), over(about)];
    about.textContent = text;
    return found;
  });
  assert.deepEqual(scrolls, [false, true]);
  await page.click('#gbPack .fetch');
  await page.waitForFunction(() => document.querySelector('#gbPack').dataset.state === 'have', null, { timeout: 60000 });
  await says('#toast', 'Added Downloaded pack');
  await says('#gbPack .fetch', 'Play it');
  assert.equal(await card(0).getAttribute('data-state'), 'have');
  await shot('downloaded');
  const saved = await fs.readFile(path.join(out, 'profile', 'packs', 'Downloaded', '.redub-source.json'), 'utf8');
  assert.equal(JSON.parse(saved).gamebanana, 1);

  // Play it goes straight to choosing characters.
  await page.click('#gbPack .fetch');
  await page.waitForSelector('#cast:not([hidden])');
  await says('#castTitle', 'Downloaded pack');
  await shot('cast');

  // Back on Packs, it's there and marked new.
  await page.click('#cast .back');
  await page.waitForSelector('#library:not([hidden])');
  await page.locator('#packs article', { hasText: 'Downloaded pack' }).locator('em', { hasText: 'New' }).waitFor();

  // Without GameBanana, the page says so and can try again.
  await page.click('#findButton');
  site.close();
  await page.waitForTimeout(200);
  await page.fill('#gbFind', 'something else');
  await says('#gbPacks', 'Couldn’t reach GameBanana');
  await page.waitForTimeout(300);
  await shot('offline');
  assert.ok(await page.isVisible('#gbPacks .offline button'));

  assert.deepEqual(problems, []);
  console.log('Finding and downloading packs passed');
} finally {
  site.close();
  await app.close();
}
