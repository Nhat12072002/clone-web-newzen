import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { syncProject, sha256, metaFiles } from '../src/sync.mjs';
import { tmpDir, setupClone, fakeContentApi, makePng, writeFileDeep, readIfExists } from './helpers/util.mjs';

const LINUX = 'linux';
const entry = (bytes) => ({ sha256: sha256(Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes)), size: (Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes)).length });
const items = (...paths) => paths.map((p) => ({ path: p }));
const readManifest = (dir) => JSON.parse(fs.readFileSync(metaFiles(dir).manifest, 'utf8'));
const diskOf = (dir, rel) => readIfExists(path.join(dir, ...rel.split('/')));

// ---- clone ----

test('clone: writes exact bytes (binary PNG + UTF-8 Vietnamese) and a correct manifest', async (t) => {
  const dir = tmpDir(t);
  const png = makePng();
  const viet = Buffer.from('Xin chào — ăâđêôơư ✅', 'utf8');
  const html = Buffer.from('<h1>Trang chủ</h1>', 'utf8');
  const jsonText = Buffer.from(`${JSON.stringify({ name: 'plugin', version: 2 }, null, 2)}\n`, 'utf8');

  const api = fakeContentApi({
    content: {
      'index.html': { bytes: html, contentType: 'text/html' },
      'noi-dung.txt': { bytes: viet, contentType: 'text/plain; charset=utf-8' },
      'data/plugin.json': { bytes: jsonText, contentType: 'application/json' },
    },
    asset: { 'img/logo.png': { bytes: png, contentType: 'image/png' } },
  });

  const result = await syncProject({
    api,
    projectId: 99,
    dir,
    mode: 'clone',
    platform: LINUX,
    items: items('index.html', 'noi-dung.txt', 'img/logo.png', 'data/plugin.json', 'empty/'),
  });

  assert.deepEqual(diskOf(dir, 'index.html'), html);
  assert.deepEqual(diskOf(dir, 'noi-dung.txt'), viet);
  assert.deepEqual(diskOf(dir, 'img/logo.png'), png);
  assert.deepEqual(diskOf(dir, 'data/plugin.json'), jsonText, 'real .json must stay byte-identical');
  assert.ok(fs.statSync(path.join(dir, 'empty')).isDirectory());

  const manifest = readManifest(dir);
  assert.equal(manifest.projectId, 99);
  assert.equal(manifest.complete, true);
  assert.equal(manifest.files['img/logo.png'].sha256, sha256(png));
  assert.equal(manifest.files['img/logo.png'].size, png.length);
  assert.equal(manifest.files['noi-dung.txt'].sha256, sha256(viet));
  assert.equal(result.added.length, 4);
  assert.equal(result.failed.length, 0);
});

// ---- pull three-way ----

test('pull: a web-only change updates the local file', async (t) => {
  const dir = tmpDir(t);
  const old = Buffer.from('v1');
  setupClone(dir, { files: { 'a.txt': old }, manifest: { version: 1, files: { 'a.txt': entry(old) } } });
  const api = fakeContentApi({ content: { 'a.txt': 'v2' } });
  const r = await syncProject({ api, projectId: 1, dir, mode: 'pull', platform: LINUX, items: items('a.txt') });
  assert.deepEqual(r.updated, ['a.txt']);
  assert.equal(diskOf(dir, 'a.txt').toString(), 'v2');
  assert.equal(readManifest(dir).files['a.txt'].sha256, sha256(Buffer.from('v2')));
});

test('pull: a local-only change is kept', async (t) => {
  const dir = tmpDir(t);
  const old = Buffer.from('v1');
  setupClone(dir, { files: { 'a.txt': Buffer.from('my local edit') }, manifest: { version: 1, files: { 'a.txt': entry(old) } } });
  const api = fakeContentApi({ content: { 'a.txt': 'v1' } }); // web unchanged
  const r = await syncProject({ api, projectId: 1, dir, mode: 'pull', platform: LINUX, items: items('a.txt') });
  assert.ok(r.keptLocal.includes('a.txt'));
  assert.equal(diskOf(dir, 'a.txt').toString(), 'my local edit');
});

test('pull: both changed -> conflict copy under .newzen/conflicts, local kept', async (t) => {
  const dir = tmpDir(t);
  const old = Buffer.from('v1');
  setupClone(dir, { files: { 'a.txt': Buffer.from('local edit') }, manifest: { version: 1, files: { 'a.txt': entry(old) } } });
  const api = fakeContentApi({ content: { 'a.txt': 'web change' } });
  const r = await syncProject({ api, projectId: 1, dir, mode: 'pull', platform: LINUX, items: items('a.txt') });
  assert.deepEqual(r.conflicts, ['a.txt']);
  assert.equal(diskOf(dir, 'a.txt').toString(), 'local edit');
  assert.equal(fs.readFileSync(path.join(metaFiles(dir).conflicts, 'a.txt'), 'utf8'), 'web change');
  assert.equal(readManifest(dir).files['a.txt'].sha256, sha256(old)); // manifest stays at base
});

test('pull --force: both changed overwrites with the web copy', async (t) => {
  const dir = tmpDir(t);
  const old = Buffer.from('v1');
  setupClone(dir, { files: { 'a.txt': Buffer.from('local edit') }, manifest: { version: 1, files: { 'a.txt': entry(old) } } });
  const api = fakeContentApi({ content: { 'a.txt': 'web change' } });
  const r = await syncProject({ api, projectId: 1, dir, mode: 'pull', force: true, platform: LINUX, items: items('a.txt') });
  assert.deepEqual(r.updated, ['a.txt']);
  assert.equal(diskOf(dir, 'a.txt').toString(), 'web change');
});

test('pull: web deletion of an unmodified file deletes it locally', async (t) => {
  const dir = tmpDir(t);
  const a = Buffer.from('a');
  const b = Buffer.from('b');
  setupClone(dir, { files: { 'a.txt': a, 'b.txt': b }, manifest: { version: 1, files: { 'a.txt': entry(a), 'b.txt': entry(b) } } });
  const api = fakeContentApi({ content: { 'a.txt': 'a' } });
  const r = await syncProject({ api, projectId: 1, dir, mode: 'pull', platform: LINUX, items: items('a.txt') });
  assert.ok(r.deleted.includes('b.txt'));
  assert.equal(diskOf(dir, 'b.txt'), null);
  assert.ok(!('b.txt' in readManifest(dir).files));
});

test('pull: web deletion of a locally-modified file keeps it', async (t) => {
  const dir = tmpDir(t);
  const a = Buffer.from('a');
  const b = Buffer.from('b');
  setupClone(dir, { files: { 'a.txt': a, 'b.txt': Buffer.from('b edited') }, manifest: { version: 1, files: { 'a.txt': entry(a), 'b.txt': entry(b) } } });
  const api = fakeContentApi({ content: { 'a.txt': 'a' } });
  const r = await syncProject({ api, projectId: 1, dir, mode: 'pull', platform: LINUX, items: items('a.txt') });
  assert.ok(!r.deleted.includes('b.txt'));
  assert.equal(diskOf(dir, 'b.txt').toString(), 'b edited');
});

test('pull: empty remote list guard throws instead of deleting', async (t) => {
  const dir = tmpDir(t);
  const a = Buffer.from('a');
  setupClone(dir, { files: { 'a.txt': a }, manifest: { version: 1, files: { 'a.txt': entry(a) } } });
  const api = fakeContentApi({ content: {} });
  await assert.rejects(
    () => syncProject({ api, projectId: 1, dir, mode: 'pull', platform: LINUX, items: [] }),
    (err) => err.code === 'EMPTY_LISTING' && /rỗng/.test(err.message),
  );
  assert.equal(diskOf(dir, 'a.txt').toString(), 'a'); // nothing deleted
});

test('pull: mass-deletion guard keeps files when more than half vanish', async (t) => {
  const dir = tmpDir(t);
  const old = Buffer.from('v1');
  const files = {};
  const manifestFiles = {};
  for (let i = 0; i < 30; i += 1) {
    files[`f${i}.txt`] = old;
    manifestFiles[`f${i}.txt`] = entry(old);
  }
  setupClone(dir, { files, manifest: { version: 1, files: manifestFiles } });
  const remaining = Array.from({ length: 9 }, (_, i) => `f${i}.txt`);
  const api = fakeContentApi({ content: Object.fromEntries(remaining.map((r) => [r, 'v1'])) });
  const r = await syncProject({ api, projectId: 1, dir, mode: 'pull', platform: LINUX, items: items(...remaining) });
  assert.equal(r.deleted.length, 0);
  assert.ok(r.warnings.some((w) => /biến mất/.test(w)));
  assert.equal(r.massDelete?.code, 'MASS_DELETE');
  assert.equal(diskOf(dir, 'f20.txt').toString(), 'v1'); // still there
  assert.ok('f20.txt' in readManifest(dir).files);
});

test('pull --dry-run: reports changes but writes nothing', async (t) => {
  const dir = tmpDir(t);
  const old = Buffer.from('v1');
  setupClone(dir, { files: { 'a.txt': old }, manifest: { version: 1, files: { 'a.txt': entry(old) } } });
  const manifestBefore = fs.readFileSync(metaFiles(dir).manifest);
  const api = fakeContentApi({ content: { 'a.txt': 'v2' } });
  const r = await syncProject({ api, projectId: 1, dir, mode: 'pull', dryRun: true, platform: LINUX, items: items('a.txt') });
  assert.deepEqual(r.updated, ['a.txt']);
  assert.equal(diskOf(dir, 'a.txt').toString(), 'v1'); // unchanged on disk
  assert.deepEqual(fs.readFileSync(metaFiles(dir).manifest), manifestBefore); // manifest untouched
});

test('pull: filtered-out files stay tracked and are not deleted', async (t) => {
  const dir = tmpDir(t);
  const ka = Buffer.from('keep-a');
  const ob = Buffer.from('other-b');
  setupClone(dir, { files: { 'keep/a.txt': ka, 'other/b.txt': ob }, manifest: { version: 1, files: { 'keep/a.txt': entry(ka), 'other/b.txt': entry(ob) } } });
  const api = fakeContentApi({ content: { 'keep/a.txt': 'keep-a' } });
  const { makeFilter } = await import('../src/paths.mjs');
  const r = await syncProject({ api, projectId: 1, dir, mode: 'pull', platform: LINUX, filter: makeFilter(['keep/**'], []), items: items('keep/a.txt') });
  assert.equal(r.deleted.length, 0);
  assert.equal(diskOf(dir, 'other/b.txt').toString(), 'other-b');
  assert.ok('other/b.txt' in readManifest(dir).files);
});

test('pull: a failed download keeps the previous manifest entry', async (t) => {
  const dir = tmpDir(t);
  const a = Buffer.from('a');
  const bad = Buffer.from('bad-old');
  setupClone(dir, { files: { 'a.txt': a, 'bad.txt': bad }, manifest: { version: 1, files: { 'a.txt': entry(a), 'bad.txt': entry(bad) } } });
  const api = fakeContentApi({ content: { 'a.txt': 'a', 'bad.txt': { throw: new Error('download failed') } } });
  const r = await syncProject({ api, projectId: 1, dir, mode: 'pull', platform: LINUX, items: items('a.txt', 'bad.txt') });
  assert.equal(r.failed.length, 1);
  assert.equal(r.failed[0].path, 'bad.txt');
  assert.deepEqual(readManifest(dir).files['bad.txt'], entry(bad)); // entry preserved
  assert.equal(diskOf(dir, 'bad.txt').toString(), 'bad-old'); // file untouched
  assert.equal(readManifest(dir).complete, false);
});

test('pull: an aborted signal stops early but still writes a manifest', async (t) => {
  const dir = tmpDir(t);
  const controller = new AbortController();
  let n = 0;
  const api = {
    async listFiles() {
      return items('a.txt', 'b.txt', 'c.txt');
    },
    async readFile(pid, p) {
      n += 1;
      if (n === 1) controller.abort();
      return { bytes: Buffer.from(`content-${p}`), contentType: 'text/plain' };
    },
    async getPublicAsset() {
      throw new Error('unused');
    },
    async fetchPublic() {
      throw new Error('unused');
    },
  };
  const r = await syncProject({ api, projectId: 1, dir, mode: 'pull', concurrency: 1, platform: LINUX, signal: controller.signal, items: items('a.txt', 'b.txt', 'c.txt') });
  assert.equal(r.aborted, true);
  const manifest = readManifest(dir);
  assert.equal(manifest.complete, false);
  assert.equal(diskOf(dir, 'a.txt').toString(), 'content-a.txt');
  assert.equal(diskOf(dir, 'c.txt'), null); // never reached
});

test('pull: UNAUTHORIZED mid-run is captured and stops the run', async (t) => {
  const dir = tmpDir(t);
  const err = Object.assign(new Error('expired'), { code: 'UNAUTHORIZED' });
  const api = fakeContentApi({ content: { 'a.txt': { throw: err }, 'b.txt': 'ok' } });
  const r = await syncProject({ api, projectId: 1, dir, mode: 'pull', concurrency: 1, platform: LINUX, items: items('a.txt', 'b.txt') });
  assert.ok(r.unauthorized);
  assert.equal(r.unauthorized.code, 'UNAUTHORIZED');
  assert.equal(readManifest(dir).complete, false);
});
