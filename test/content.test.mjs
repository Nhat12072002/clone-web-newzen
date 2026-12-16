import test from 'node:test';
import assert from 'node:assert/strict';
import { sniff, decodeReadFile, downloadItem, extOf, isBinaryPath } from '../src/content.mjs';
import { makePng, makeGif } from './helpers/util.mjs';

// ---- extOf / isBinaryPath ----

test('extOf: lowercased extension without the dot', () => {
  assert.equal(extOf('a/b/Logo.PNG'), 'png');
  assert.equal(extOf('noext'), '');
  assert.equal(extOf('archive.tar.GZ'), 'gz');
});

test('isBinaryPath: images and known binaries are binary, source is not', () => {
  assert.equal(isBinaryPath('a/logo.png'), true);
  assert.equal(isBinaryPath('f/font.woff2'), true);
  assert.equal(isBinaryPath('v/clip.mp4'), true);
  assert.equal(isBinaryPath('index.html'), false);
  assert.equal(isBinaryPath('data/plugin.json'), false);
});

// ---- sniff ----

test('sniff: recognizes matching magic bytes', () => {
  assert.equal(sniff('png', makePng()), true);
  assert.equal(sniff('gif', makeGif()), true);
  assert.equal(sniff('jpg', Buffer.from([0xff, 0xd8, 0xff, 0x00])), true);
  assert.equal(sniff('pdf', Buffer.from('%PDF-1.4')), true);
  assert.equal(sniff('zip', Buffer.from('PK\x03\x04')), true);
  assert.equal(sniff('svg', Buffer.from('<svg xmlns="...">')), true);
});

test('sniff: rejects clearly wrong content', () => {
  assert.equal(sniff('png', Buffer.from('<html>not a png</html>')), false);
  assert.equal(sniff('gif', Buffer.from('nope')), false);
});

test('sniff: unknown extension yields null (no rule)', () => {
  assert.equal(sniff('txt', Buffer.from('anything')), null);
  assert.equal(sniff('json', Buffer.from('{}')), null);
});

test('sniff: .ico accepts a renamed PNG', () => {
  assert.equal(sniff('ico', makePng()), true);
  assert.equal(sniff('ico', Buffer.from([0, 0, 1, 0])), true);
});

// ---- decodeReadFile ----

test('decodeReadFile: non-JSON content-type is returned byte-for-byte', () => {
  const bytes = Buffer.from('<html>{"status":true}</html>', 'utf8');
  const out = decodeReadFile({ bytes, contentType: 'text/html' });
  assert.equal(out, bytes);
});

test('decodeReadFile: a JSON-encoded string body is unwrapped', () => {
  const bytes = Buffer.from(JSON.stringify('hello world'), 'utf8');
  const out = decodeReadFile({ bytes, contentType: 'application/json' });
  assert.equal(out.toString('utf8'), 'hello world');
});

test('decodeReadFile: a success envelope {status:true,data} is unwrapped', () => {
  const bytes = Buffer.from(JSON.stringify({ status: true, data: 'file text', code: 200 }), 'utf8');
  const out = decodeReadFile({ bytes, contentType: 'application/json; charset=utf-8' });
  assert.equal(out.toString('utf8'), 'file text');
});

test('decodeReadFile: a real .json object served as application/json stays byte-identical', () => {
  const original = Buffer.from(JSON.stringify({ name: 'plugin', version: 2 }, null, 2), 'utf8');
  const out = decodeReadFile({ bytes: original, contentType: 'application/json' });
  assert.deepEqual(out, original);
});

test('decodeReadFile: envelope with unexpected extra keys is NOT unwrapped', () => {
  const bytes = Buffer.from(JSON.stringify({ status: true, data: 'x', surprise: 1 }), 'utf8');
  const out = decodeReadFile({ bytes, contentType: 'application/json' });
  assert.deepEqual(out, bytes);
});

test('decodeReadFile: invalid JSON with a JSON content-type is kept as-is', () => {
  const bytes = Buffer.from('{not valid json', 'utf8');
  const out = decodeReadFile({ bytes, contentType: 'application/json' });
  assert.equal(out, bytes);
});

// ---- downloadItem ----

function recordingApi(responses) {
  const calls = [];
  const give = (via) => {
    const r = responses[via];
    if (r && typeof r === 'object' && 'throw' in r) throw r.throw;
    return r;
  };
  return {
    calls,
    async fetchPublic(url) {
      calls.push(['public_url', url]);
      return give('public_url');
    },
    async getPublicAsset(pid, p) {
      calls.push(['get-public-asset', p]);
      return give('get-public-asset');
    },
    async readFile(pid, p) {
      calls.push(['read-file', p]);
      return give('read-file');
    },
  };
}

test('downloadItem: a text file with no public_url goes straight to read-file', async () => {
  const api = recordingApi({ 'read-file': { bytes: Buffer.from('<h1>hi</h1>'), contentType: 'text/html' } });
  const out = await downloadItem(api, 1, { path: 'index.html' });
  assert.equal(out.via, 'read-file');
  assert.equal(out.bytes.toString(), '<h1>hi</h1>');
  assert.deepEqual(
    api.calls.map((c) => c[0]),
    ['read-file'],
  );
});

test('downloadItem: public_url wins when present', async () => {
  const png = makePng();
  const api = recordingApi({ public_url: { bytes: png, contentType: 'image/png' } });
  const out = await downloadItem(api, 1, { path: 'img/logo.png', public_url: 'https://cdn.example/logo.png' });
  assert.equal(out.via, 'public_url');
  assert.deepEqual(out.bytes, png);
  assert.deepEqual(
    api.calls.map((c) => c[0]),
    ['public_url'],
  );
});

test('downloadItem: binary falls back public_url -> get-public-asset -> read-file', async () => {
  const png = makePng();
  const api = recordingApi({
    public_url: { bytes: Buffer.from(JSON.stringify({ status: false, data: [], message: 'gone', messages: 'gone', code: 200 })), contentType: 'application/json' },
    'get-public-asset': { bytes: Buffer.from('still wrong'), contentType: 'application/octet-stream' },
    'read-file': { bytes: png, contentType: 'application/octet-stream' },
  });
  const out = await downloadItem(api, 1, { path: 'img/logo.png', public_url: 'https://cdn.example/logo.png' });
  assert.equal(out.via, 'read-file');
  assert.deepEqual(out.bytes, png);
  assert.deepEqual(
    api.calls.map((c) => c[0]),
    ['public_url', 'get-public-asset', 'read-file'],
  );
});

test('downloadItem: an error envelope at HTTP 200 is treated as a failed source', async () => {
  const api = recordingApi({
    'get-public-asset': { bytes: Buffer.from(JSON.stringify({ status: false, data: [], message: 'no asset', messages: 'no asset', code: 200 })), contentType: 'application/json' },
    'read-file': { bytes: makePng(), contentType: 'application/octet-stream' },
  });
  const out = await downloadItem(api, 1, { path: 'logo.png' });
  assert.equal(out.via, 'read-file');
});

test('downloadItem: a real file in another format (a GIF named .png) is kept with a warning', async () => {
  const gif = makeGif();
  const api = recordingApi({
    'get-public-asset': { bytes: gif, contentType: 'image/gif' },
    'read-file': { bytes: gif, contentType: 'text/html' },
  });
  const out = await downloadItem(api, 1, { path: 'logo.png' });
  assert.ok(out.warning, 'expected a warning for mismatched format');
  assert.match(out.warning, /\.gif.*\.png/);
  assert.deepEqual(out.bytes, gif);
  assert.equal(out.via, 'get-public-asset');
});

test('downloadItem: an HTML error page is never saved as an image', async () => {
  const page = Buffer.from('<!doctype html><html><body><svg></svg>Not found</body></html>');
  const api = recordingApi({
    'get-public-asset': { bytes: page, contentType: 'text/html' },
    'read-file': { bytes: page, contentType: 'text/html' },
  });
  await assert.rejects(() => downloadItem(api, 1, { path: 'logo.png' }), /không khớp định dạng \.png/);
  await assert.rejects(() => downloadItem(api, 1, { path: 'icons/menu.svg' }), /không khớp định dạng \.svg/);
});

test('downloadItem: read-file serving a JSON-encoded SVG is unwrapped', async () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0"/></svg>';
  const api = recordingApi({
    'get-public-asset': { throw: new Error('boom') },
    'read-file': { bytes: Buffer.from(JSON.stringify(svg)), contentType: 'application/json' },
  });
  const out = await downloadItem(api, 1, { path: 'icons/menu.svg' });
  assert.equal(out.bytes.toString(), svg);
});

test('downloadItem: a non-binary path read-file cannot serve falls back to get-public-asset', async () => {
  const glb = Buffer.from([0x67, 0x6c, 0x54, 0x46, 2, 0, 0, 0]);
  const api = recordingApi({
    'read-file': { throw: new Error('Malformed UTF-8 characters') },
    'get-public-asset': { bytes: glb, contentType: 'application/octet-stream' },
  });
  const out = await downloadItem(api, 1, { path: 'models/chair.glb' });
  assert.deepEqual(out.bytes, glb);
  assert.deepEqual(
    api.calls.map((c) => c[0]),
    ['read-file', 'get-public-asset'],
  );
});

test('downloadItem: UNAUTHORIZED from a source propagates (not swallowed)', async () => {
  const err = Object.assign(new Error('401'), { code: 'UNAUTHORIZED' });
  const api = recordingApi({ 'get-public-asset': { throw: err } });
  await assert.rejects(() => downloadItem(api, 1, { path: 'logo.png' }), (e) => e.code === 'UNAUTHORIZED');
});

test('downloadItem: all sources failing throws a combined error', async () => {
  const api = recordingApi({ 'read-file': { throw: new Error('boom') } });
  await assert.rejects(() => downloadItem(api, 1, { path: 'index.html' }), /boom|không tải/);
});
