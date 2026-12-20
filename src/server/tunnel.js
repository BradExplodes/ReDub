// Gives a lobby a temporary public address with Cloudflare Quick Tunnels: free, no account,
// and nothing to set up on the router. The small program that does it, cloudflared, is
// downloaded from its official release the first time someone hosts.
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';

// The checksums come from the release page. Change them together with the version.
const VERSION = '2026.12.2';
const BUILDS = {
  'win32-x64': ['cloudflared-windows-amd64.exe', '6957105acaf646bd45a85f651057bde93738a7124dc41d6324f8abfe530a7264'],
  'darwin-x64': ['cloudflared-darwin-amd64.tgz', 'f64432dc7b116f78f70853900cc2bb2fd8bc2d9b38acd704b23dcdce2cacfa97'],
  'darwin-arm64': ['cloudflared-darwin-arm64.tgz', '9a01239dc2fbdb1af4b7ea7230db612069ae2e6a2ca4466ee70e18b04b7156e3'],
  'linux-x64': ['cloudflared-linux-amd64', '758796d8fdea3c095a6899865e50a7a80b99d12d63a6e0e881ac14dcb1da51c2'],
  'linux-arm64': ['cloudflared-linux-arm64', '4dcab96c353485a9b7f3919c2762f2875560553469460c821a696b6f16e2d947'],
};
// Windows on ARM runs the ordinary Windows build.
BUILDS['win32-arm64'] = BUILDS['win32-x64'];

const wait = (ms, signal) =>
  new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => (clearTimeout(timer), resolve()), { once: true });
  });

async function getTool(dir, report, signal) {
  const build = BUILDS[`${process.platform}-${process.arch}`];
  if (!build) throw new Error(`No cloudflared build for ${process.platform}-${process.arch}`);
  const [asset, checksum] = build;
  const program = path.join(dir, `cloudflared-${VERSION}${process.platform === 'win32' ? '.exe' : ''}`);
  if (await fs.access(program).then(() => true, () => false)) return program;

  await fs.mkdir(dir, { recursive: true });
  const partial = path.join(dir, `${asset}.partial`);
  try {
    const response = await fetch(`https://github.com/cloudflare/cloudflared/releases/download/${VERSION}/${asset}`, { signal });
    if (!response.ok) throw new Error(`The cloudflared download answered ${response.status}`);
    const total = Number(response.headers.get('content-length'));
    const hash = createHash('sha256');
    let got = 0;
    let shown = 0;
    const watch = new Transform({
      transform(chunk, _, done) {
        hash.update(chunk);
        got += chunk.length;
        if (total && got / total - shown > 0.01) report({ status: 'downloading', progress: (shown = got / total) });
        done(null, chunk);
      },
    });
    await pipeline(response.body, watch, createWriteStream(partial), { signal });
    if (hash.digest('hex') !== checksum) throw new Error('The cloudflared download doesn’t match its checksum');
    if (asset.endsWith('.tgz')) {
      await promisify(execFile)('tar', ['-xzf', partial, '-C', dir, 'cloudflared']);
      await fs.rename(path.join(dir, 'cloudflared'), program);
    } else {
      await fs.rename(partial, program);
    }
    await fs.chmod(program, 0o755);
  } finally {
    await fs.rm(partial, { force: true });
  }
  return program;
}

/** Runs until `signal` aborts. Calls `report` with { status, progress?, url?, message? } as things change. */
export async function openTunnel({ port, dir, signal, report }) {
  report({ status: 'opening' });
  let program;
  const config = path.join(dir, 'empty.yml');
  try {
    program = await getTool(dir, report, signal);
    // A quick tunnel refuses to run when the user has their own cloudflared settings, so point it at empty ones.
    await fs.writeFile(config, '');
  } catch (error) {
    if (signal.aborted) return;
    console.error(error);
    report({ status: 'failed', message: 'Couldn’t download the tool that makes links. Check your internet connection.' });
    return;
  }

  let failures = 0;
  while (!signal.aborted && failures < 3) {
    report({ status: 'opening' });
    failures = (await run({ program, config, port, signal, report })) ? 0 : failures + 1;
    await wait(1500, signal);
  }
  if (!signal.aborted) report({ status: 'failed', message: 'Couldn’t make a link. Cloudflare may be busy, or blocked on your network.' });
}

/** Resolves when the tunnel stops, with whether it ever worked. */
function run({ program, config, port, signal, report }) {
  return new Promise((resolve) => {
    const args = ['tunnel', '--no-autoupdate', '--config', config, '--url', `http://127.0.0.1:${port}`];
    const child = spawn(program, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    const stop = () => child.kill();
    process.once('exit', stop);
    signal.addEventListener('abort', stop, { once: true });
    if (signal.aborted) stop();

    let log = '';
    let checking = false;
    let open = false;
    const giveUp = setTimeout(() => !open && stop(), 75000);
    child.stderr.on('data', async (chunk) => {
      if (checking) return;
      log += chunk;
      const url = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/.exec(log)?.[0];
      if (!url || !log.includes('Registered tunnel connection')) return;
      checking = true;
      open = await reachable(url, signal);
      if (signal.aborted) return;
      if (open) report({ status: 'open', url });
      else stop();
    });
    const ended = () => {
      clearTimeout(giveUp);
      process.removeListener('exit', stop);
      signal.removeEventListener('abort', stop);
      if (!open && !signal.aborted) console.error(`cloudflared stopped:\n${log.trim().split('\n').slice(-5).join('\n')}`);
      resolve(open);
    };
    child.on('error', ended);
    child.on('close', ended);
  });
}

/** New addresses take a moment to work. Waiting here means friends never get a dead link. */
async function reachable(url, signal) {
  const until = Date.now() + 45000;
  await wait(2500, signal); // asking too early can make this computer remember that the address doesn't exist
  while (Date.now() < until && !signal.aborted) {
    const ok = await fetch(`${url}/party/hello`, { signal: AbortSignal.timeout(6000) }).then((r) => r.ok, () => false);
    if (ok) return true;
    await wait(1500, signal);
  }
  return false;
}
