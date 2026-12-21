// A stand-in for GameBanana, so tests never go online.
import { createHash } from 'node:crypto';
import http from 'node:http';
import { crc32 } from 'node:zlib';

/** A .zip with its files stored as they are, which is all yauzl needs. */
export function makeZip(files) {
  const local = [];
  const central = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text);
    const nameBytes = Buffer.from(name);
    const crc = crc32(data);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(20, 4);
    head.writeUInt32LE(crc, 14);
    head.writeUInt32LE(data.length, 18);
    head.writeUInt32LE(data.length, 22);
    head.writeUInt16LE(nameBytes.length, 26);
    local.push(head, nameBytes, data);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt32LE(crc, 16);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt32LE(data.length, 24);
    entry.writeUInt16LE(nameBytes.length, 28);
    entry.writeUInt32LE(offset, 42);
    central.push(entry, nameBytes);
    offset += head.length + nameBytes.length + data.length;
  }
  const centralSize = central.reduce((n, b) => n + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(central.length / 2, 8);
  end.writeUInt16LE(central.length / 2, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, ...central, end]);
}

/** A .rar with its files stored as they are (RAR 4), since nothing here can make real ones. */
export function makeRar(files) {
  const block = (type, flags, body, data = Buffer.alloc(0)) => {
    const head = Buffer.alloc(5);
    head.writeUInt8(type, 0);
    head.writeUInt16LE(flags, 1);
    head.writeUInt16LE(7 + body.length, 3);
    const crc = Buffer.alloc(2);
    crc.writeUInt16LE(crc32(Buffer.concat([head, body])) & 0xffff);
    return Buffer.concat([crc, head, body, data]);
  };
  const parts = [Buffer.from('Rar!\x1a\x07\x00', 'latin1'), block(0x73, 0, Buffer.alloc(6))];
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text);
    const nameBytes = Buffer.from(name.replace(/\//g, '\\'));
    const body = Buffer.alloc(25);
    body.writeUInt32LE(data.length, 0); // packed size
    body.writeUInt32LE(data.length, 4); // unpacked size
    body.writeUInt8(2, 8); // made on Windows
    body.writeUInt32LE(crc32(data), 9);
    body.writeUInt32LE(0x5a210000, 13); // date
    body.writeUInt8(20, 17); // version needed
    body.writeUInt8(0x30, 18); // stored
    body.writeUInt16LE(nameBytes.length, 19);
    body.writeUInt32LE(0x20, 21); // a plain file
    parts.push(block(0x74, 0x8000, Buffer.concat([body, nameBytes]), data));
  }
  parts.push(Buffer.from([0xc4, 0x3d, 0x7b, 0x00, 0x40, 0x07, 0x00]));
  return Buffer.concat(parts);
}

const PACK_FILES = {
  '_pack_info.ini': '[data]\ntitle="Diner"\nauthors=["Pothas"]',
  'dub_video.ogv': 'video',
  '01_nikki.ogg': 'sound',
  '01_nikki.ini': '[data]\ndub_timestamps=[1.5]\ndub_characters=["Nikki"]',
};
export const RAR = makeRar(PACK_FILES);

export const PACK = makeZip(PACK_FILES);
export const md5 = (bytes) => createHash('md5').update(bytes).digest('hex');

/** Answers like GameBanana does, and notes what it was asked. */
export async function standIn(pack = PACK) {
  const asked = [];
  let holdDownloads = false;
  const files = {
    1: { _sFile: 'diner.zip', _nFilesize: pack.length, _sDownloadUrl: '/dl/1', _sMd5Checksum: md5(pack), _sVersion: '1.5' },
    2: { _sFile: 'broken.zip', _nFilesize: pack.length, _sDownloadUrl: '/dl/1', _sMd5Checksum: '0'.repeat(32) },
    3: { _sFile: 'elsewhere.zip', _nFilesize: 10, _sDownloadUrl: 'https://example.com/pack.zip' },
    4: { _sFile: 'pack.7z', _nFilesize: 10, _sDownloadUrl: '/dl/1' },
    5: { _sFile: 'diner.rar', _nFilesize: RAR.length, _sDownloadUrl: '/dl/5', _sMd5Checksum: md5(RAR) },
  };
  const server = http.createServer((req, res) => {
    asked.push(req.url);
    const url = new URL(req.url, 'http://x');
    const json = (data) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(data));
    const origin = `http://127.0.0.1:${server.address().port}`;
    if (url.pathname === '/apiv11/Mod/Categories') return json([{ _idRow: 48023, _sName: 'Movies', _nItemCount: 3 }, { _idRow: 9, _sName: 'Empty', _nItemCount: 0 }]);
    if (url.pathname === '/apiv11/Mod/Multi') {
      const ids = url.searchParams.get('_csvRowIds').split(',').map(Number);
      return json(ids.map((id) => ({ _idRow: id, _aFiles: [{ _sFile: { 4: 'pack.7z', 5: 'pack.rar' }[id] ?? 'pack.zip' }] })));
    }
    if (url.pathname === '/apiv11/Mod/Index') {
      return json({
        _aMetadata: { _nRecordCount: 41 },
        _aRecords: [1, 2, 4, 5].map((id) => ({
          _idRow: id,
          _sModelName: 'Mod',
          _sName: `Pack ${id}`,
          _aSubmitter: { _sName: 'Pothas' },
          _aSubCategory: { _sName: 'Movies' },
          _sInitialVisibility: id === 2 ? 'warn' : 'show',
          _aPreviewMedia: { _aImages: [{ _sBaseUrl: `${origin}/img/ss/mods`, _sFile: 'a.jpg', _sFile530: '530-a.jpg' }] },
        })),
      });
    }
    const page = /^\/apiv11\/Mod\/(\d+)\/(ProfilePage|DownloadPage)$/.exec(url.pathname);
    if (page && page[2] === 'DownloadPage') {
      const file = files[page[1]];
      return json({ _aFiles: [{ ...file, _sDownloadUrl: file._sDownloadUrl.startsWith('/') ? origin + file._sDownloadUrl : file._sDownloadUrl }] });
    }
    if (page) {
      return json({
        _idRow: Number(page[1]),
        _sName: 'Diner',
        _aSubmitter: { _sName: 'Pothas' },
        _sText: '<b>Hi</b> &amp; welcome<br>Line two',
        _sLicense: '<a href="x">CC BY-NC-ND</a>',
        _aContentRatings: { cp: 'Crude or Profane' },
        _aCredits: [{ _aAuthors: [{ _sName: 'Pothas' }, { _sName: 'Helper' }] }],
        _aCategory: { _idRow: 48023, _sName: 'Movies' },
        _nDownloadCount: 7,
      });
    }
    if (holdDownloads && url.pathname.startsWith('/dl/')) {
      const bytes = url.pathname === '/dl/5' ? RAR : pack;
      res.writeHead(200, { 'content-length': bytes.length });
      res.write(bytes.subarray(0, Math.ceil(bytes.length / 3)));
      return; // keep the transfer open until the client cancels
    }
    if (url.pathname === '/dl/5') return res.writeHead(200, { 'content-length': RAR.length }).end(RAR);
    if (url.pathname === '/dl/1') return res.writeHead(200, { 'content-length': pack.length }).end(pack);
    if (url.pathname.startsWith('/img/')) return res.writeHead(200, { 'content-type': 'image/jpeg' }).end('picture');
    res.writeHead(404).end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const close = () => {
    server.close();
    server.closeAllConnections();
  };
  return { asked, api: `${origin}/apiv11`, images: origin, close, holdDownloads: (hold) => (holdDownloads = hold) };
}

