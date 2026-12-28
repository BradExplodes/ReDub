// Lets friends connect straight to this computer, by asking the router to open a port (UPnP).
// The port is a random one, so scanners looking for ReDub don't find it, and it's only lent for an
// hour at a time. If ReDub crashes, the router closes it by itself.
import dgram from 'node:dgram';
import { randomInt } from 'node:crypto';
import os from 'node:os';

const LEASE = 3600; // seconds
const RENEW = 20 * 60 * 1000;
const SEARCH_TIME = 3500;
const TARGETS = [
  'urn:schemas-upnp-org:device:InternetGatewayDevice:1',
  'urn:schemas-upnp-org:device:InternetGatewayDevice:2',
  'urn:schemas-upnp-org:service:WANIPConnection:1',
  'urn:schemas-upnp-org:service:WANPPPConnection:1',
];
// What routers answer when they want to be asked differently.
const TAKEN = 718;
const SAME_PORT_ONLY = 724;
const PERMANENT_ONLY = 725;

/** `reason` is 'none' (no router answered), 'refused' or 'shared' (the internet provider shares one address between homes). */
export class PortError extends Error {
  constructor(reason, message = reason) {
    super(message);
    this.reason = reason;
  }
}

/** Addresses that only mean something inside a network, so friends elsewhere can't use them. */
export function isPrivate(address) {
  const [a, b] = address.split('.').map(Number);
  return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 172 && b >= 16 && b < 32) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b < 128);
}

const tag = (xml, name) => new RegExp(`<(?:\\w+:)?${name}[^>]*>([^<]*)<`).exec(xml)?.[1].trim();

/** Calls `found` with each router that answers: where it describes itself, and this computer's address as it sees it. */
function searchNetwork(found, signal) {
  const addresses = Object.values(os.networkInterfaces()).flat().filter((a) => a.family === 'IPv4' && !a.internal).map((a) => a.address);
  return Promise.all(
    addresses.map(
      (address) =>
        new Promise((resolve) => {
          const socket = dgram.createSocket('udp4');
          const timers = [];
          let ended = false;
          const end = () => {
            if (ended) return;
            ended = true;
            timers.forEach(clearTimeout);
            signal.removeEventListener('abort', end);
            socket.close(resolve);
          };
          signal.addEventListener('abort', end, { once: true });
          socket.on('error', end);
          socket.on('message', (data, from) => {
            const location = /^location:\s*(\S+)/im.exec(data)?.[1];
            const url = location && URL.parse(location);
            // A device may only speak for itself, so it can't point ReDub at something else.
            if (url?.protocol === 'http:' && url.hostname === from.address) found({ location, client: address });
          });
          socket.bind(0, address, () => {
            const ask = () => {
              for (const target of TARGETS) {
                socket.send(`M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: "ssdp:discover"\r\nMX: 2\r\nST: ${target}\r\n\r\n`, 1900, '239.255.255.250', () => {});
              }
            };
            ask();
            timers.push(setTimeout(ask, 800), setTimeout(end, SEARCH_TIME));
          });
          if (signal.aborted) end();
        }),
    ),
  );
}

async function request(url, options = {}) {
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(4000), ...options });
  return { ok: response.ok, text: await response.text() };
}

/** The parts of a router that open ports, from its description of itself. */
async function connections(location) {
  const { ok, text } = await request(location);
  if (!ok) return [];
  return [...text.matchAll(/<service>([\s\S]*?)<\/service>/g)]
    .map(([, service]) => ({ type: tag(service, 'serviceType'), control: tag(service, 'controlURL') }))
    .filter(({ type, control }) => /^urn:schemas-upnp-org:service:WAN(IP|PPP)Connection:\d$/.test(type) && control)
    .map(({ type, control }) => ({ type, url: new URL(control, location) }))
    .filter(({ url }) => url.hostname === new URL(location).hostname);
}

async function call({ type, url }, action, values = {}) {
  const body = Object.entries(values).map(([name, value]) => `<${name}>${value}</${name}>`).join('');
  const { ok, text } = await request(url, {
    method: 'POST',
    headers: { 'Content-Type': 'text/xml; charset="utf-8"', SOAPAction: `"${type}#${action}"` },
    body: `<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body><u:${action} xmlns:u="${type}">${body}</u:${action}></s:Body></s:Envelope>`,
  });
  if (!ok) throw Object.assign(new PortError('refused', `The router refused ${action}: ${tag(text, 'errorDescription') ?? 'no reason given'}`), { code: Number(tag(text, 'errorCode')) });
  return text;
}

async function openOn(router, client, port) {
  const address = tag(await call(router, 'GetExternalIPAddress'), 'NewExternalIPAddress') ?? '';
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(address)) throw new PortError('refused', 'The router has no internet address.');
  if (isPrivate(address)) throw new PortError('shared', 'The router’s own address isn’t on the internet.');

  let outside = randomInt(20000, 60000);
  let lease = LEASE;
  const add = () =>
    call(router, 'AddPortMapping', {
      NewRemoteHost: '',
      NewExternalPort: outside,
      NewProtocol: 'TCP',
      NewInternalPort: port,
      NewInternalClient: client,
      NewEnabled: 1,
      NewPortMappingDescription: 'ReDub',
      NewLeaseDuration: lease,
    });
  for (let attempt = 0; ; attempt++) {
    try {
      await add();
      break;
    } catch (error) {
      if (attempt === 4) throw error;
      if (error.code === PERMANENT_ONLY && lease) lease = 0;
      else if (error.code === SAME_PORT_ONLY && outside !== port) outside = port;
      else if (error.code === TAKEN && outside !== port) outside = randomInt(20000, 60000);
      else throw error;
    }
  }
  const renewing = lease ? setInterval(() => add().catch((error) => console.error(error)), RENEW) : null;
  renewing?.unref();
  return {
    address,
    port: outside,
    async close() {
      clearInterval(renewing);
      await call(router, 'DeletePortMapping', { NewRemoteHost: '', NewExternalPort: outside, NewProtocol: 'TCP' }).catch((error) => console.error(error));
    },
  };
}

/**
 * Opens a port on the router that leads to `port` here. Resolves to { address, port, close }.
 * Throws a PortError if it can't. Tests pass their own `search`, so they don't touch a real router.
 */
export async function openPort({ port, signal, search = searchNetwork }) {
  const stop = new AbortController();
  const seen = new Set();
  let problem = new PortError('none', 'No router answered.');
  let opened = null;
  let queue = Promise.resolve();
  const attempt = async ({ location, client }) => {
    if (opened || signal.aborted) return;
    try {
      for (const router of await connections(location)) {
        opened = await openOn(router, client, port);
        stop.abort(); // no need to hear from anyone else
        return;
      }
    } catch (error) {
      problem = error instanceof PortError ? error : new PortError('refused', error.message);
    }
  };
  await search((router) => {
    if (seen.has(router.location)) return;
    seen.add(router.location);
    queue = queue.then(() => attempt(router));
  }, AbortSignal.any([signal, stop.signal]));
  await queue;
  if (opened && signal.aborted) await opened.close();
  if (signal.aborted) throw new PortError('stopped');
  if (!opened) throw problem;
  return opened;
}
