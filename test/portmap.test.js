import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { WebSocket } from 'ws';
import { PROTOCOL } from '../src/public/protocol.js';
import { parseInvite } from '../src/server/party.js';
import { PortError, isPrivate, openPort } from '../src/server/portmap.js';
import { startServer } from '../src/server/server.js';

/** A stand-in for a router. `refuse` gets each request to open a port, and can answer with an error code. */
async function router(t, { address = '81.2.69.142', refuse = () => 0 } = {}) {
  const open = new Map();
  const asked = [];
  const server = http.createServer(async (req, res) => {
    if (req.method === 'GET') {
      res.end('<root><service><serviceType>urn:schemas-upnp-org:service:WANIPConnection:1</serviceType><controlURL>/control</controlURL></service></root>');
      return;
    }
    let body = '';
    for await (const chunk of req) body += chunk;
    const value = (name) => new RegExp(`<${name}>(.*?)</${name}>`).exec(body)?.[1];
    const action = /#(\w+)"/.exec(req.headers.soapaction)[1];
    const outside = Number(value('NewExternalPort'));
    if (action === 'AddPortMapping') {
      const request = { outside, inside: Number(value('NewInternalPort')), client: value('NewInternalClient'), lease: Number(value('NewLeaseDuration')) };
      asked.push(request);
      const code = refuse(request, asked.length);
      if (code) {
        res.writeHead(500).end(`<UPnPError><errorCode>${code}</errorCode><errorDescription>No</errorDescription></UPnPError>`);
        return;
      }
      open.set(outside, request);
    }
    if (action === 'DeletePortMapping') open.delete(outside);
    res.end(action === 'GetExternalIPAddress' ? `<NewExternalIPAddress>${address}</NewExternalIPAddress>` : '<ok/>');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const location = `http://127.0.0.1:${server.address().port}/device.xml`;
  return { open, asked, search: async (found) => found({ location, client: '192.168.1.5' }) };
}
const signal = new AbortController().signal;

test('opens a random port on the router, and closes it again', async (t) => {
  const { open, search } = await router(t);
  const door = await openPort({ port: 47614, signal, search });
  assert.equal(door.address, '81.2.69.142');
  assert.notEqual(door.port, 47614);
  assert.deepEqual([...open.values()], [{ outside: door.port, inside: 47614, client: '192.168.1.5', lease: 3600 }]);
  assert.equal(parseInvite(`${door.address}:${door.port}`), `http://81.2.69.142:${door.port}`);
  await door.close();
  assert.equal(open.size, 0);
});

test('asks again in the way the router wants', async (t) => {
  const taken = await router(t, { refuse: (_, n) => (n === 1 ? 718 : 0) });
  const door = await openPort({ port: 47614, signal, search: taken.search });
  assert.notEqual(taken.asked[0].outside, door.port);
  await door.close();

  const fussy = await router(t, { refuse: ({ outside, inside, lease }) => (lease ? 725 : outside !== inside ? 724 : 0) });
  const same = await openPort({ port: 47614, signal, search: fussy.search });
  assert.equal(same.port, 47614);
  assert.equal(fussy.asked.at(-1).lease, 0);
  await same.close();
});

test('says why a port couldn’t be opened', async (t) => {
  const reason = async (search) => (await openPort({ port: 1, signal, search }).then(() => assert.fail('opened'), (e) => (assert.ok(e instanceof PortError), e))).reason;
  assert.equal(await reason(async () => {}), 'none');
  assert.equal(await reason((await router(t, { refuse: () => 606 })).search), 'refused');
  const shared = await router(t, { address: '100.72.3.4' });
  assert.equal(await reason(shared.search), 'shared');
  assert.equal(shared.asked.length, 0);
  for (const address of ['10.0.0.1', '172.20.0.1', '192.168.0.1', '100.64.0.1', '0.0.0.0']) assert.ok(isPrivate(address), address);
  for (const address of ['81.2.69.142', '172.32.0.1', '100.128.0.1']) assert.ok(!isPrivate(address), address);
});

test('a port opened after the lobby has gone is closed again', async (t) => {
  const stop = new AbortController();
  const { open, asked, search } = await router(t, { refuse: () => void stop.abort() });
  await assert.rejects(openPort({ port: 1, signal: stop.signal, search }));
  assert.equal(asked.length, 1);
  assert.equal(open.size, 0);
});

test('a host can stop waiting for a link and connect directly', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'redub-test-'));
  const { open, search } = await router(t);
  let tunnelStopped = false;
  const app = await startServer({
    packDirs: [],
    ...Object.fromEntries(['cacheDir', 'exportDir', 'partyDir', 'toolsDir'].map((name) => [name, path.join(dir, name)])),
    tunnel: ({ signal: s, report }) => (report({ status: 'opening' }), s.addEventListener('abort', () => (tunnelStopped = true))),
    openPort: (options) => openPort({ ...options, search }),
    directAddress: '127.0.0.1',
  });
  t.after(async () => {
    await app.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  assert.ok((await fetch(`${app.origin}/party/host`, { method: 'POST', body: '{}' })).ok);
  const ws = new WebSocket(`${app.origin.replace('http', 'ws')}/party/socket`);
  let link;
  ws.on('message', (data) => (link = JSON.parse(data).link ?? link));
  const until = async (check) => {
    for (let i = 0; i < 100 && !check(); i++) await new Promise((r) => setTimeout(r, 30));
    assert.ok(check(), JSON.stringify(link));
  };
  await new Promise((resolve) => ws.once('open', resolve));
  ws.send(JSON.stringify({ type: 'hello', name: 'Alex', protocol: PROTOCOL }));
  await until(() => link?.kind === 'link' && link.status === 'opening');

  ws.send('{"type":"link","direct":true}');
  await until(() => link.kind === 'direct' && link.status === 'open');
  assert.ok(tunnelStopped);
  assert.ok(link.outside);
  const [mapping] = open.values();
  assert.equal(link.code, `81.2.69.142:${mapping.outside}`);
  // What the router passes on arrives at the lobby.
  assert.equal((await (await fetch(`http://127.0.0.1:${mapping.inside}/party/hello`)).json()).host, 'Alex');

  ws.send('{"type":"link"}');
  await until(() => link.kind === 'link' && open.size === 0);
  ws.send('{"type":"link","direct":true}');
  await until(() => link.kind === 'direct' && link.status === 'open');
  await fetch(`${app.origin}/party/leave`, { method: 'POST', body: '{}' });
  assert.equal(open.size, 0, 'leaving closes the port');
});
