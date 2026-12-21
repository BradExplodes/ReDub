// Renders the 3D icon scene to PNGs with a transparent background, using Microsoft Edge.
// Usage: npm run icon   (writes build/icon.glb, build/icon.png and src/public/art/icon.png)
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { chromium } from 'playwright-core';

const root = path.resolve(import.meta.dirname, '..', '..');
const three = path.join(root, 'node_modules', 'three');
const types = { '.html': 'text/html', '.js': 'text/javascript' };
const server = http.createServer(async (req, res) => {
  const url = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const file = url.startsWith('/three/') ? path.join(three, url.slice(7)) : path.join(import.meta.dirname, url);
  if (!file.startsWith(three) && !file.startsWith(import.meta.dirname)) return res.writeHead(404).end();
  try {
    const body = await fs.readFile(file);
    res.writeHead(200, { 'Content-Type': types[path.extname(file)] ?? 'application/octet-stream' }).end(body);
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const { port } = server.address();

const browser = await chromium.launch({ channel: 'msedge', args: ['--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const page = await browser.newPage();
page.on('pageerror', (e) => console.error(e));
const outputs = [
  [path.join(root, 'build', 'icon.png'), 1024],
  [path.join(root, 'src', 'public', 'art', 'icon.png'), 256],
  ...process.argv.slice(2).map((spec) => spec.split('@')).map(([file, size]) => [file, Number(size)]),
];
for (const [file, size] of outputs) {
  // Rendered at twice the size and scaled down, for smooth edges.
  await page.setViewportSize({ width: size, height: size });
  await page.goto(`http://127.0.0.1:${port}/scene.html?size=${size * 2}`);
  await page.waitForFunction(() => window.done);
  const data = await page.evaluate((s) => {
    const big = document.querySelector('canvas');
    const small = Object.assign(document.createElement('canvas'), { width: s, height: s });
    const context = small.getContext('2d');
    context.imageSmoothingQuality = 'high';
    context.drawImage(big, 0, 0, s, s);
    return small.toDataURL('image/png');
  }, size);
  await fs.writeFile(file, Buffer.from(data.split(',')[1], 'base64'));
  console.log('Wrote', path.relative(root, file));
}
const model = await page.evaluate(() => window.exportModel());
await fs.writeFile(path.join(root, 'build', 'icon.glb'), Buffer.from(model, 'base64'));
console.log('Wrote build/icon.glb');
await browser.close();
server.close();
