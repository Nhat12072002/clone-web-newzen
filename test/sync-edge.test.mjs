// Edge semantics of syncProject(): --force backups, the mass-delete guard, conflict memory,
// deletedLocally / keptDeleted, CRLF tolerance, .newzen/lock, case-only renames, dry runs,
// the deletion-before-download order and .newzen/tmp. The plain three-way pull cases live in
// sync.test.mjs. Everything runs in temp folders against fake or local mock APIs.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { syncProject, fingerprint, sha256, metaFiles } from '../src/sync.mjs';
import { makeFilter } from '../src/paths.mjs';
import { NewzenApi } from '../src/api.mjs';
import { tmpDir, rmrf, setupClone, fakeContentApi, makePng, writeFileDeep, readIfExists } from './helpers/util.mjs';
import { createApi } from './helpers/mock-api.mjs';

const READ = '/api/v1/web_portal/project/project-path/read-file';

// syncProject reads no settings itself, but nothing in this file may reach the real home folder
// or the real API: point both at throwaway stand-ins for the whole run.
const ENV_KEYS = ['NEWZEN_HOME', 'NEWZEN_API_URL', 'NEWZEN_APP_URL', 'NEWZEN_TOKEN'];
const savedEnv = {};
let envHome = null;
let envServer = null;

before(async () => {
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
  envHome = tmpDir(null, 'newzen-sync-edge-home-');
  envServer = await createApi({});
  process.env.NEWZEN_HOME = envHome;
  process.env.NEWZEN_API_URL = envServer.origin;
  process.env.NEWZEN_APP_URL = envServer.origin;
  delete process.env.NEWZEN_TOKEN;
});

after(async () => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  await envServer?.close();
  if (envHome) rmrf(envHome);
});

// ---- helpers ----

const LINUX = 'linux';
const bytesOf = (value) => (Buffer.isBuffer(value) ? value : Buffer.from(value, 'utf8'));
/** A manifest entry exactly as the tool writes one: sha256, size and, for text, the LF hash. */
const fp = (value) => fingerprint(bytesOf(value));
const hashOf = (value) => sha256(bytesOf(value));
const items = (...paths) => paths.map((p) => ({ path: p }));
const abs = (dir, rel) => path.join(dir, ...rel.split('/'));
const readText = (dir, rel) => readIfExists(abs(dir, rel))?.toString('utf8') ?? null;
const readManifest = (dir) => JSON.parse(fs.readFileSync(metaFiles(dir).manifest, 'utf8'));
const sorted = (list) => [...list].sort();
const exists = (p) => fs.existsSync(p);
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** A pull with the defaults used here: Linux path rules, no progress bar on stderr. */
const pull = (opts) => syncProject({ projectId: 1, mode: 'pull', platform: LINUX, showProgress: false, ...opts });

/** A cloned folder: `base` is each file as of the last sync (the manifest), `local` what is on disk now. */
function makeClone(t, { base = {}, local = {} } = {}) {
  const dir = tmpDir(t);
  const files = Object.fromEntries(Object.entries(base).map(([rel, value]) => [rel, fp(value)]));
  setupClone(dir, { files: local, manifest: { version: 1, projectId: 1, complete: true, files } });
  return dir;
}

/** Every folder ("x/" → 'dir') and file (path → sha256) under `root`: proves a run changed nothing. */
function snapshot(root) {
  const out = {};
  const walk = (folder) => {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      const full = path.join(folder, entry.name);
      const rel = path.relative(root, full).split(path.sep).join('/');
      if (entry.isDirectory()) {
        out[`${rel}/`] = 'dir';
        walk(full);
      } else {
        out[rel] = sha256(fs.readFileSync(full));
      }
    }
  };
  walk(root);
  return out;
}

const filesUnder = (root) => Object.keys(snapshot(root)).filter((rel) => !rel.endsWith('/')).sort();
const tempLeftovers = (root) => filesUnder(root).filter((rel) => /\.tmp$|newzen-tmp/.test(rel));

// ---- pull --force: backups ----

test('pull --force: a conflicting local edit is copied to .newzen/backup/<stamp>/ before the web version is written', async (t) => {
  const dir = makeClone(t, {
    base: { 'pages/home.html': '<h1>v1</h1>', 'web-only.txt': 'w1', 'mine-only.txt': 'm1', 'same.txt': 's' },
    local: { 'pages/home.html': '<h1>my edit</h1>', 'web-only.txt': 'w1', 'mine-only.txt': 'm mine', 'same.txt': 's' },
  });
  const api = fakeContentApi({ content: { 'pages/home.html': '<h1>web v2</h1>', 'web-only.txt': 'w2', 'mine-only.txt': 'm1', 'same.txt': 's' } });
  const r = await pull({ api, dir, force: true, items: items('pages/home.html', 'web-only.txt', 'mine-only.txt', 'same.txt') });

  assert.deepEqual(r.backedUp, ['pages/home.html'], 'only the local edit being overwritten is backed up');
  assert.deepEqual(sorted(r.updated), ['pages/home.html', 'web-only.txt']);
  assert.deepEqual(r.keptLocal, ['mine-only.txt'], 'force settles conflicts; an edit the web did not touch stays');
  assert.deepEqual(r.unchanged, ['same.txt']);
  assert.deepEqual(r.conflicts, []);
  assert.equal(readText(dir, 'pages/home.html'), '<h1>web v2</h1>');
  assert.equal(readText(dir, 'mine-only.txt'), 'm mine');

  const backupRoot = metaFiles(dir).backup;
  const stamps = fs.readdirSync(backupRoot);
  assert.equal(stamps.length, 1, 'one backup folder per run');
  assert.match(stamps[0], /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z$/, 'named after the run time, without ":" (Windows-safe)');
  assert.deepEqual(filesUnder(path.join(backupRoot, stamps[0])), ['pages/home.html']);
  assert.equal(
    fs.readFileSync(path.join(backupRoot, stamps[0], 'pages', 'home.html'), 'utf8'),
    '<h1>my edit</h1>',
    'the backup holds your version, so it was taken before the web version was written',
  );

  assert.equal(exists(metaFiles(dir).conflicts), false, 'force writes no conflict copy');
  const entry = readManifest(dir).files['pages/home.html'];
  assert.equal(entry.sha256, hashOf('<h1>web v2</h1>'));
  assert.equal('conflict' in entry, false);
});

test('pull --force: an edited file the web deleted is backed up, then deleted; every run keeps its own backup folder', async (t) => {
  const dir = makeClone(t, {
    base: { 'a.txt': 'a1', 'gone-edited.txt': 'g1', 'gone-clean.txt': 'c1' },
    local: { 'a.txt': 'a mine', 'gone-edited.txt': 'g mine', 'gone-clean.txt': 'c1' },
  });
  const content = { 'a.txt': 'a web' };
  const api = fakeContentApi({ content });

  const r1 = await pull({ api, dir, force: true, items: items('a.txt') });
  assert.deepEqual(sorted(r1.backedUp), ['a.txt', 'gone-edited.txt']);
  assert.deepEqual(sorted(r1.deleted), ['gone-clean.txt', 'gone-edited.txt']);
  assert.deepEqual(r1.keptDeleted, [], 'with force the web deletion wins too');
  assert.equal(readText(dir, 'gone-edited.txt'), null);
  assert.equal(readText(dir, 'a.txt'), 'a web');

  const backupRoot = metaFiles(dir).backup;
  const [first] = fs.readdirSync(backupRoot);
  assert.deepEqual(filesUnder(path.join(backupRoot, first)), ['a.txt', 'gone-edited.txt'], 'one folder for the run; the unedited file needs no backup');
  assert.equal(fs.readFileSync(path.join(backupRoot, first, 'gone-edited.txt'), 'utf8'), 'g mine');
  assert.deepEqual(Object.keys(readManifest(dir).files), ['a.txt']);

  // A later forced run gets a folder of its own; the first backup is never overwritten.
  await delay(5); // the folder name has millisecond resolution
  fs.writeFileSync(abs(dir, 'a.txt'), 'a mine again');
  content['a.txt'] = 'a web 2';
  const r2 = await pull({ api, dir, force: true, items: items('a.txt') });
  assert.deepEqual(r2.backedUp, ['a.txt']);
  const stamps = fs.readdirSync(backupRoot);
  assert.equal(stamps.length, 2);
  const second = stamps.find((stamp) => stamp !== first);
  assert.equal(fs.readFileSync(path.join(backupRoot, first, 'a.txt'), 'utf8'), 'a mine');
  assert.equal(fs.readFileSync(path.join(backupRoot, second, 'a.txt'), 'utf8'), 'a mine again');
});

test('pull --force: a conflict you merged since it was reported is not overwritten', async (t) => {
  const dir = makeClone(t, { base: { 'a.txt': 'base' }, local: { 'a.txt': 'mine' } });
  const api = fakeContentApi({ content: { 'a.txt': 'web' } });
  assert.deepEqual((await pull({ api, dir, items: items('a.txt') })).conflicts, ['a.txt']);
  fs.writeFileSync(abs(dir, 'a.txt'), 'mine + web'); // merged by hand; the web has not changed since
  // A plain pull now reports "resolved" and keeps the merge. --force (taken to settle other
  // conflicts) should see the same resolution instead of replacing the merge with the web copy.
  const r = await pull({ api, dir, force: true, items: items('a.txt') });
  assert.deepEqual(r.resolved, ['a.txt']);
  assert.deepEqual(r.backedUp, []);
  assert.deepEqual(r.updated, []);
  assert.equal(readText(dir, 'a.txt'), 'mine + web');
  assert.equal(exists(metaFiles(dir).backup), false, 'nothing was overwritten, so nothing is backed up');
  assert.equal(exists(path.join(metaFiles(dir).conflicts, 'a.txt')), false, 'the web copy is cleared, as without force');
  const entry = readManifest(dir).files['a.txt'];
  assert.equal(entry.sha256, hashOf('web'), 'the web version you merged becomes the base');
  assert.equal('conflict' in entry, false);
});

test('pull --force: the web wins only the conflicts still open; one settled by a merge or by deleting the copy stays settled', async (t) => {
  const names = ['merged.txt', 'kept.txt', 'open.txt', 'moved.txt'];
  const dir = makeClone(t, {
    base: Object.fromEntries(names.map((name) => [name, `${name} base`])),
    local: Object.fromEntries(names.map((name) => [name, `${name} mine`])),
  });
  const content = Object.fromEntries(names.map((name) => [name, `${name} web`]));
  const api = fakeContentApi({ content });
  const list = items(...names);
  const copies = metaFiles(dir).conflicts;
  assert.deepEqual(sorted((await pull({ api, dir, items: list })).conflicts), sorted(names));

  fs.writeFileSync(abs(dir, 'merged.txt'), 'merged.txt mine + web'); // merged by hand
  fs.rmSync(path.join(copies, 'kept.txt')); // "keep mine"
  fs.rmSync(path.join(copies, 'moved.txt')); // "keep mine" as well, but the web changes again before the next pull
  content['moved.txt'] = 'moved.txt web 2';
  // open.txt: nothing done about it.

  const r = await pull({ api, dir, force: true, items: list });
  assert.deepEqual(sorted(r.resolved), ['kept.txt', 'merged.txt']);
  assert.deepEqual(sorted(r.updated), ['moved.txt', 'open.txt']);
  assert.deepEqual(sorted(r.backedUp), ['moved.txt', 'open.txt'], 'only what force overwrites is backed up');
  assert.deepEqual(r.conflicts, []);
  assert.equal(readText(dir, 'merged.txt'), 'merged.txt mine + web');
  assert.equal(readText(dir, 'kept.txt'), 'kept.txt mine');
  assert.equal(readText(dir, 'open.txt'), 'open.txt web');
  assert.equal(readText(dir, 'moved.txt'), 'moved.txt web 2', 'deleting the copy only settled the web version you saw');
  const files = readManifest(dir).files;
  for (const name of names) assert.equal('conflict' in files[name], false, name);
  assert.equal(files['merged.txt'].sha256, hashOf('merged.txt web'));
  assert.equal(files['kept.txt'].sha256, hashOf('kept.txt web'));

  // Settled files are your edits from now on: a further forced pull leaves them alone.
  const again = await pull({ api, dir, force: true, items: list });
  assert.deepEqual(sorted(again.keptLocal), ['kept.txt', 'merged.txt']);
  assert.deepEqual(sorted(again.unchanged), ['moved.txt', 'open.txt']);
  assert.deepEqual(again.backedUp, []);
});

// ---- mass-delete guard ----

test('mass-delete guard: an empty listing from the server is refused, even with force, and nothing is touched', async (t) => {
  const config = { items: [], content: {} };
  const server = await createApi(config);
  t.after(() => server.close());
  const api = new NewzenApi({ token: 'test-token', apiUrl: server.origin, retries: 0 });
  const dir = makeClone(t, { base: { 'a.txt': 'a', 'b/c.txt': 'c' }, local: { 'a.txt': 'a', 'b/c.txt': 'c' } });
  const before = snapshot(dir);

  // Nothing at all, or only folders: either way not one file is left on the web.
  // The error has a code of its own, and its message names no flag: each front end adds how to allow it.
  for (const listing of [[], items('assets/', 'b/')]) {
    config.items = listing;
    await assert.rejects(pull({ api, dir, force: true }), (err) => {
      assert.equal(err.code, 'EMPTY_LISTING');
      assert.equal(err.tracked, 2);
      assert.equal(err.message, 'Web trả về danh sách file rỗng — dừng lại để không xoá nhầm file ở máy. Kiểm tra lại project trên web.');
      return true;
    });
  }
  assert.deepEqual(snapshot(dir), before, 'no file deleted, manifest untouched, no lock or temp folder left behind');
  assert.equal(server.requestsFor(READ).length, 0, 'stopped before downloading anything');
});

test('mass-delete guard: allowMassDelete lets an empty listing through; clean files go, your edits are still kept', async (t) => {
  const dir = makeClone(t, {
    base: { 'a.txt': 'a', 'sub/b.txt': 'b', 'mine.txt': 'm' },
    local: { 'a.txt': 'a', 'sub/b.txt': 'b', 'mine.txt': 'm edited' },
  });
  const r = await pull({ api: fakeContentApi({}), dir, allowMassDelete: true, items: [] });
  assert.deepEqual(sorted(r.deleted), ['a.txt', 'sub/b.txt']);
  assert.deepEqual(r.keptDeleted, ['mine.txt']);
  assert.equal(readText(dir, 'a.txt'), null);
  assert.equal(exists(abs(dir, 'sub')), false, 'the emptied folder is pruned');
  assert.equal(readText(dir, 'mine.txt'), 'm edited');
  const manifest = readManifest(dir);
  assert.deepEqual(manifest.files, {});
  assert.equal(manifest.complete, true);
});

/** A clone tracking `tracked` clean files whose web listing has lost the last `vanished` of them. */
async function massCase(t, { tracked, vanished, ...opts }) {
  const names = Array.from({ length: tracked }, (_, i) => `f${String(i).padStart(2, '0')}.txt`);
  const files = Object.fromEntries(names.map((name) => [name, `content of ${name}`]));
  const dir = makeClone(t, { base: files, local: files });
  const remaining = names.slice(0, tracked - vanished);
  const api = fakeContentApi({ content: Object.fromEntries(remaining.map((name) => [name, files[name]])) });
  const run = (more = {}) => pull({ api, dir, items: items(...remaining), ...opts, ...more });
  return { dir, gone: names.slice(tracked - vanished), run, r: await run() };
}

test('mass-delete guard: blocks only when more than 10 AND more than half of the tracked files vanish', async (t) => {
  const cases = [
    { tracked: 21, vanished: 11, blocked: true }, // 11 > 10 and 11 > 10.5
    { tracked: 22, vanished: 11, blocked: false }, // exactly half is not "more than half"
    { tracked: 12, vanished: 10, blocked: false }, // more than half, but not more than 10
  ];
  for (const { tracked, vanished, blocked } of cases) {
    const label = `${vanished}/${tracked}`;
    const { dir, gone, r } = await massCase(t, { tracked, vanished });
    const manifest = readManifest(dir).files;
    if (blocked) {
      assert.deepEqual(r.deleted, [], label);
      // A warning that names no flag, and the code that lets each front end add how to allow it.
      const warning = `${label} file đã biến mất khỏi web — không xoá ở máy cho an toàn.`;
      assert.deepEqual(r.warnings, [warning], label);
      assert.deepEqual(r.massDelete, { code: 'MASS_DELETE', vanished, tracked, warning }, label);
      assert.ok(gone.every((name) => readText(dir, name) !== null), `${label}: files stay on disk`);
      assert.ok(gone.every((name) => name in manifest), `${label}: files stay tracked`);
    } else {
      assert.deepEqual(sorted(r.deleted), gone, label);
      assert.deepEqual(r.warnings, [], label);
      assert.equal(r.massDelete, null, label);
      assert.ok(gone.every((name) => readText(dir, name) === null && !(name in manifest)), `${label}: files deleted and forgotten`);
    }
  }
});

test('mass-delete guard: force alone does not bypass it; allowMassDelete does and still keeps your edits', async (t) => {
  const { dir, gone, r, run } = await massCase(t, { tracked: 30, vanished: 20, force: true });
  assert.deepEqual(r.deleted, []);
  assert.deepEqual(r.backedUp, []);
  assert.ok(r.warnings.some((w) => w.includes('20/30')), r.warnings.join(' | '));
  assert.ok(gone.every((name) => readText(dir, name) !== null));
  assert.equal(exists(metaFiles(dir).backup), false);

  fs.writeFileSync(abs(dir, gone[0]), 'my edit');
  const r2 = await run({ force: false, allowMassDelete: true });
  assert.deepEqual(sorted(r2.deleted), gone.slice(1));
  assert.deepEqual(r2.keptDeleted, [gone[0]]);
  assert.equal(readText(dir, gone[0]), 'my edit');
  assert.deepEqual(r2.warnings, []);
  assert.equal(r2.massDelete, null);
});

test('mass-delete guard: "more than half" is counted against the tracked files in scope of the filter', async (t) => {
  const keep = Array.from({ length: 12 }, (_, i) => `keep/k${String(i).padStart(2, '0')}.txt`);
  const other = Array.from({ length: 30 }, (_, i) => `other/o${String(i).padStart(2, '0')}.txt`);
  const files = Object.fromEntries([...keep, ...other].map((name) => [name, `content of ${name}`]));
  const dir = makeClone(t, { base: files, local: files });
  const api = fakeContentApi({ content: { [keep[0]]: files[keep[0]] } });

  // 11 of the 12 files in scope vanish: only 11 of all 42 tracked files, yet the guard must hold.
  const r = await pull({ api, dir, filter: makeFilter(['keep/**'], []), items: items(keep[0], ...other) });
  assert.deepEqual(r.deleted, []);
  assert.ok(r.warnings.some((w) => w.includes('11/12')), r.warnings.join(' | '));
  assert.ok(keep.every((name) => readText(dir, name) === files[name]));
  const tracked = readManifest(dir).files;
  assert.ok([...keep, ...other].every((name) => name in tracked));
});

// ---- conflict memory ----

test('conflict memory: reported until you merge, quiet afterwards, re-opened by a new web change (HTTP API mock)', async (t) => {
  const config = { items: items('a.txt', 'b.txt'), content: { 'a.txt': 'web 1\n', 'b.txt': 'b\n' } };
  const server = await createApi(config);
  t.after(() => server.close());
  const api = new NewzenApi({ token: 'test-token', apiUrl: server.origin, retries: 0 });
  const dir = makeClone(t, { base: { 'a.txt': 'base\n', 'b.txt': 'b\n' }, local: { 'a.txt': 'mine\n', 'b.txt': 'b\n' } });
  const copy = path.join(metaFiles(dir).conflicts, 'a.txt');
  const run = () => pull({ api, dir }); // the listing comes from the mock as well

  // 1. Both sides changed: yours stays, the web copy is saved, the conflict is remembered.
  let r = await run();
  assert.deepEqual(r.conflicts, ['a.txt']);
  assert.equal(readText(dir, 'a.txt'), 'mine\n');
  assert.equal(fs.readFileSync(copy, 'utf8'), 'web 1\n');
  let entry = readManifest(dir).files['a.txt'];
  assert.equal(entry.sha256, hashOf('base\n'), 'the base stays the last synced version');
  assert.equal(entry.conflict.web.sha256, hashOf('web 1\n'));
  assert.equal(entry.conflict.local, hashOf('mine\n'));

  // 2. Nothing done about it yet: still a conflict.
  r = await run();
  assert.deepEqual(r.conflicts, ['a.txt']);
  assert.deepEqual(r.resolved, []);

  // 3. You merge by hand: resolved. The merge stays, the copy goes, the web version becomes the base.
  fs.writeFileSync(abs(dir, 'a.txt'), 'mine + web 1\n');
  r = await run();
  assert.deepEqual(r.resolved, ['a.txt']);
  assert.deepEqual(r.conflicts, []);
  assert.equal(readText(dir, 'a.txt'), 'mine + web 1\n');
  assert.equal(exists(copy), false);
  entry = readManifest(dir).files['a.txt'];
  assert.equal(entry.sha256, hashOf('web 1\n'));
  assert.equal('conflict' in entry, false);

  // 4. The web has not changed again: not reported any more.
  r = await run();
  assert.deepEqual(r.conflicts, []);
  assert.deepEqual(r.resolved, []);
  assert.deepEqual(r.keptLocal, ['a.txt']);

  // 5. A new web change re-opens it.
  config.content['a.txt'] = 'web 2\n';
  r = await run();
  assert.deepEqual(r.conflicts, ['a.txt']);
  assert.equal(fs.readFileSync(copy, 'utf8'), 'web 2\n');
  assert.equal(readText(dir, 'a.txt'), 'mine + web 1\n');
  entry = readManifest(dir).files['a.txt'];
  assert.equal(entry.sha256, hashOf('web 1\n'));
  assert.equal(entry.conflict.web.sha256, hashOf('web 2\n'));

  assert.ok(server.requests.every((req) => req.method === 'GET'), 'a pull never changes anything on the web');
});

test('conflict memory: deleting the web copy means "keep mine": resolved once, then quiet', async (t) => {
  const dir = makeClone(t, { base: { 'a.txt': 'base' }, local: { 'a.txt': 'mine' } });
  const api = fakeContentApi({ content: { 'a.txt': 'web' } });
  const copy = path.join(metaFiles(dir).conflicts, 'a.txt');
  assert.deepEqual((await pull({ api, dir, items: items('a.txt') })).conflicts, ['a.txt']);

  fs.rmSync(copy);
  let r = await pull({ api, dir, items: items('a.txt') });
  assert.deepEqual(r.resolved, ['a.txt']);
  assert.deepEqual(r.conflicts, []);
  assert.equal(readText(dir, 'a.txt'), 'mine');
  assert.equal(exists(copy), false, 'the copy is not written again');

  r = await pull({ api, dir, items: items('a.txt') });
  assert.deepEqual(r.conflicts, []);
  assert.deepEqual(r.resolved, []);
  assert.deepEqual(r.keptLocal, ['a.txt']);
});

test('conflict memory: a further web change before you resolve refreshes the copy and keeps the original base', async (t) => {
  const dir = makeClone(t, { base: { 'a.txt': 'base' }, local: { 'a.txt': 'mine' } });
  const content = { 'a.txt': 'web 1' };
  const api = fakeContentApi({ content });
  const copy = path.join(metaFiles(dir).conflicts, 'a.txt');
  assert.deepEqual((await pull({ api, dir, items: items('a.txt') })).conflicts, ['a.txt']);

  fs.rmSync(copy); // you decide to keep yours over "web 1"...
  content['a.txt'] = 'web 2'; // ...but the web moves on before the next pull
  const r = await pull({ api, dir, items: items('a.txt') });
  assert.deepEqual(r.conflicts, ['a.txt'], 'deleting the copy only settles the web version you saw');
  assert.deepEqual(r.resolved, []);
  assert.equal(fs.readFileSync(copy, 'utf8'), 'web 2');
  assert.equal(readText(dir, 'a.txt'), 'mine');
  const entry = readManifest(dir).files['a.txt'];
  assert.equal(entry.sha256, hashOf('base'));
  assert.equal(entry.conflict.web.sha256, hashOf('web 2'));
});

test('conflict memory: git rewriting the conflicted file with CRLF is not a resolution', async (t) => {
  const dir = makeClone(t, { base: { 'a.txt': 'base 1\nbase 2\n' }, local: { 'a.txt': 'mine 1\nmine 2\n' } });
  const api = fakeContentApi({ content: { 'a.txt': 'web 1\nweb 2\n' } });
  const copy = path.join(metaFiles(dir).conflicts, 'a.txt');
  assert.deepEqual((await pull({ api, dir, items: items('a.txt') })).conflicts, ['a.txt']);
  assert.equal(readManifest(dir).files['a.txt'].conflict.localLf, hashOf('mine 1\nmine 2\n'), 'the conflict records the LF hash of your version');

  fs.writeFileSync(abs(dir, 'a.txt'), 'mine 1\r\nmine 2\r\n'); // a core.autocrlf checkout: same text, nobody merged
  const r = await pull({ api, dir, items: items('a.txt') });
  assert.deepEqual(r.resolved, [], 'a line-ending rewrite is not a merge');
  assert.deepEqual(r.conflicts, ['a.txt']);
  assert.equal(readIfExists(copy)?.toString('utf8'), 'web 1\nweb 2\n', 'the web copy must survive');
  assert.equal(readText(dir, 'a.txt'), 'mine 1\r\nmine 2\r\n', 'your file is left as git wrote it');
  const entry = readManifest(dir).files['a.txt'];
  assert.equal(entry.sha256, hashOf('base 1\nbase 2\n'), 'the base does not move to the web version');
  assert.equal(entry.conflict.web.sha256, hashOf('web 1\nweb 2\n'));
});

test('conflict memory: reported while your file had CRLF endings, a rewrite with LF is no merge either; a real edit is', async (t) => {
  const dir = makeClone(t, { base: { 'a.txt': 'base\n' }, local: { 'a.txt': 'mine 1\r\nmine 2\r\n' } });
  const api = fakeContentApi({ content: { 'a.txt': 'web 1\nweb 2\n' } });
  const copy = path.join(metaFiles(dir).conflicts, 'a.txt');
  assert.deepEqual((await pull({ api, dir, items: items('a.txt') })).conflicts, ['a.txt']);

  fs.writeFileSync(abs(dir, 'a.txt'), 'mine 1\nmine 2\n'); // core.autocrlf switched off, or an editor saving LF
  let r = await pull({ api, dir, items: items('a.txt') });
  assert.deepEqual(r.resolved, []);
  assert.deepEqual(r.conflicts, ['a.txt']);
  assert.equal(readIfExists(copy)?.toString('utf8'), 'web 1\nweb 2\n');

  fs.writeFileSync(abs(dir, 'a.txt'), 'mine 1\r\nweb 2\r\n'); // merged, with CRLF endings again
  r = await pull({ api, dir, items: items('a.txt') });
  assert.deepEqual(r.resolved, ['a.txt'], 'a real edit still counts as a merge, whatever its line endings');
  assert.deepEqual(r.conflicts, []);
  assert.equal(exists(copy), false);
  assert.equal(readText(dir, 'a.txt'), 'mine 1\r\nweb 2\r\n');
});

test('conflict memory: an older manifest (raw hash of your version only) still ignores a CRLF rewrite and still sees a merge', async (t) => {
  const web = { 'crlf.txt': 'web 1\nweb 2\n', 'merged.txt': 'web 3\n' };
  const dir = tmpDir(t);
  setupClone(dir, {
    files: {
      'crlf.txt': 'mine 1\r\nmine 2\r\n', // reported with LF endings, checked out again by git with CRLF
      'merged.txt': 'mine 3 + web 3\n',
      '.newzen/conflicts/crlf.txt': web['crlf.txt'],
      '.newzen/conflicts/merged.txt': web['merged.txt'],
    },
    manifest: {
      version: 1,
      projectId: 1,
      complete: true,
      files: {
        // As earlier versions wrote it: `local` is the sha256 of your file, with no LF hash beside it.
        'crlf.txt': { ...fp('base 1\nbase 2\n'), conflict: { web: fp(web['crlf.txt']), local: hashOf('mine 1\nmine 2\n') } },
        'merged.txt': { ...fp('base 3\n'), conflict: { web: fp(web['merged.txt']), local: hashOf('mine 3\n') } },
      },
    },
  });
  const copies = metaFiles(dir).conflicts;
  const r = await pull({ api: fakeContentApi({ content: web }), dir, items: items('crlf.txt', 'merged.txt') });

  assert.deepEqual(r.conflicts, ['crlf.txt'], 'a line-ending rewrite is not a merge');
  assert.deepEqual(r.resolved, ['merged.txt']);
  assert.equal(readIfExists(path.join(copies, 'crlf.txt'))?.toString('utf8'), web['crlf.txt'], 'the web copy must survive');
  assert.equal(exists(path.join(copies, 'merged.txt')), false);
  assert.equal(readText(dir, 'crlf.txt'), 'mine 1\r\nmine 2\r\n');
  assert.equal(readText(dir, 'merged.txt'), 'mine 3 + web 3\n');

  const files = readManifest(dir).files;
  assert.equal(files['crlf.txt'].sha256, hashOf('base 1\nbase 2\n'), 'the base does not move to the web version');
  assert.equal(files['crlf.txt'].conflict.local, hashOf('mine 1\r\nmine 2\r\n'));
  assert.equal(files['crlf.txt'].conflict.localLf, hashOf('mine 1\nmine 2\n'), 'the record now carries the LF hash too');
  assert.equal(files['merged.txt'].sha256, hashOf(web['merged.txt']));
  assert.equal('conflict' in files['merged.txt'], false);
});

test('conflict: a local file the manifest never tracked is a conflict when the web adds other content, and adopted when identical', async (t) => {
  const dir = makeClone(t, { base: { 'a.txt': 'a' }, local: { 'a.txt': 'a', 'new.txt': 'my own', 'same.txt': 'identical' } });
  const api = fakeContentApi({ content: { 'a.txt': 'a', 'new.txt': 'from the web', 'same.txt': 'identical' } });
  const list = items('a.txt', 'new.txt', 'same.txt');

  const r = await pull({ api, dir, items: list });
  assert.deepEqual(r.conflicts, ['new.txt'], 'no record of the last sync: both sides count as changed');
  assert.deepEqual(r.added, []);
  assert.equal(readText(dir, 'new.txt'), 'my own');
  assert.equal(fs.readFileSync(path.join(metaFiles(dir).conflicts, 'new.txt'), 'utf8'), 'from the web');
  assert.deepEqual(sorted(r.unchanged), ['a.txt', 'same.txt']);
  const files = readManifest(dir).files;
  assert.equal(files['same.txt'].sha256, hashOf('identical'), 'an identical file is simply tracked from now on');
  assert.equal(files['new.txt'].conflict.web.sha256, hashOf('from the web'));

  const forced = await pull({ api, dir, force: true, items: list });
  assert.deepEqual(forced.backedUp, ['new.txt']);
  assert.deepEqual(forced.updated, ['new.txt']);
  assert.equal(readText(dir, 'new.txt'), 'from the web');
});

// ---- deletedLocally / keptDeleted ----

test('deletedLocally: a file you deleted stays deleted while the web leaves it alone, and stays tracked', async (t) => {
  const dir = makeClone(t, { base: { 'a.txt': 'a', 'old/page.html': 'p' }, local: { 'a.txt': 'a' } });
  const api = fakeContentApi({ content: { 'a.txt': 'a', 'old/page.html': 'p' } });
  for (let round = 1; round <= 2; round += 1) {
    const r = await pull({ api, dir, items: items('a.txt', 'old/page.html') });
    assert.deepEqual(r.deletedLocally, ['old/page.html'], `round ${round}`);
    assert.deepEqual(r.added, [], `round ${round}`);
    assert.equal(exists(abs(dir, 'old')), false, `round ${round}: neither the file nor its folder comes back`);
    assert.equal(readManifest(dir).files['old/page.html'].sha256, hashOf('p'), `round ${round}: still tracked at the synced version`);
  }
});

test('deletedLocally: --force, or a new version on the web, brings the file back', async (t) => {
  const dir = makeClone(t, { base: { 'a.txt': 'a1' }, local: {} });
  const content = { 'a.txt': 'a1' };
  const api = fakeContentApi({ content });

  let r = await pull({ api, dir, force: true, items: items('a.txt') });
  assert.deepEqual(r.added, ['a.txt']);
  assert.deepEqual(r.deletedLocally, []);
  assert.deepEqual(r.backedUp, [], 'nothing of yours to back up');
  assert.equal(readText(dir, 'a.txt'), 'a1');

  fs.rmSync(abs(dir, 'a.txt'));
  content['a.txt'] = 'a2';
  r = await pull({ api, dir, items: items('a.txt') });
  assert.deepEqual(r.added, ['a.txt'], 'the web changed what you deleted: the new version comes back');
  assert.deepEqual(r.deletedLocally, []);
  assert.equal(readText(dir, 'a.txt'), 'a2');
  assert.equal(readManifest(dir).files['a.txt'].sha256, hashOf('a2'));
});

test('keptDeleted: the web deleted a file you edited; it is kept, untracked, and left alone by later pulls', async (t) => {
  const dir = makeClone(t, { base: { 'a.txt': 'a', 'b.txt': 'b1' }, local: { 'a.txt': 'a', 'b.txt': 'b mine' } });
  const content = { 'a.txt': 'a' };
  const api = fakeContentApi({ content });

  let r = await pull({ api, dir, items: items('a.txt') });
  assert.deepEqual(r.keptDeleted, ['b.txt']);
  assert.deepEqual(r.deleted, []);
  assert.equal(readText(dir, 'b.txt'), 'b mine');
  assert.equal('b.txt' in readManifest(dir).files, false, 'no longer tracked');

  r = await pull({ api, dir, items: items('a.txt') });
  for (const list of ['added', 'updated', 'deleted', 'keptLocal', 'deletedLocally', 'keptDeleted', 'conflicts', 'resolved', 'backedUp']) {
    assert.ok(!r[list].includes('b.txt'), `the next pull must not mention b.txt (${list})`);
  }
  assert.equal(readText(dir, 'b.txt'), 'b mine');

  // If the web brings back a different b.txt, yours is not overwritten: with no record it is a conflict.
  content['b.txt'] = 'b from the web';
  r = await pull({ api, dir, items: items('a.txt', 'b.txt') });
  assert.deepEqual(r.conflicts, ['b.txt']);
  assert.equal(readText(dir, 'b.txt'), 'b mine');
});

// ---- CRLF tolerance ----

test('CRLF: text that differs from the last sync only by line endings counts as unchanged', async (t) => {
  const dir = tmpDir(t);
  const v1 = { 'same.txt': 'one\ntwo\n', 'web-changed.txt': 'old\nlines\n', 'web-deleted.txt': 'bye\nnow\n', 'web-crlf.txt': 'x\ny\n' };
  const content = { ...v1 };
  const api = fakeContentApi({ content });
  await syncProject({ api, projectId: 1, dir, mode: 'clone', platform: LINUX, showProgress: false, items: items(...Object.keys(v1)) });
  assert.equal(readManifest(dir).files['same.txt'].lf, hashOf('one\ntwo\n'), 'the manifest records the LF hash of text files');

  // git (core.autocrlf=true) writes the files again with CRLF; nobody edits them.
  for (const rel of ['same.txt', 'web-changed.txt', 'web-deleted.txt']) fs.writeFileSync(abs(dir, rel), v1[rel].replace(/\n/g, '\r\n'));
  content['web-changed.txt'] = 'new\nlines\n';
  delete content['web-deleted.txt'];
  content['web-crlf.txt'] = 'x\r\ny\r\n'; // the web now serves the same text with CRLF

  const r = await pull({ api, dir, items: items('same.txt', 'web-changed.txt', 'web-crlf.txt') });
  assert.deepEqual(sorted(r.unchanged), ['same.txt', 'web-crlf.txt']);
  assert.deepEqual(r.updated, ['web-changed.txt'], 'only the web really changed it: an update, not a conflict');
  assert.deepEqual(r.deleted, ['web-deleted.txt'], 'deleted like any unedited file, not kept as your edit');
  assert.deepEqual(r.conflicts, []);
  assert.deepEqual(r.keptLocal, []);
  assert.deepEqual(r.keptDeleted, []);
  assert.equal(readText(dir, 'same.txt'), 'one\r\ntwo\r\n', 'an unchanged file is not rewritten');
  assert.equal(readText(dir, 'web-crlf.txt'), 'x\ny\n');
  assert.equal(readText(dir, 'web-changed.txt'), 'new\nlines\n');
  assert.equal(readText(dir, 'web-deleted.txt'), null);
});

test('CRLF: binary files get no line-ending tolerance; a CRLF-mangled image counts as a local change', async (t) => {
  const dir = tmpDir(t);
  const png = Buffer.concat([makePng(), Buffer.from([0, 0, 0, 0x0d, 0x0a, 0x49, 0x44, 0x41, 0x54])]); // NUL bytes: binary
  const api = fakeContentApi({ asset: { 'img/logo.png': { bytes: png, contentType: 'image/png' } } });
  await syncProject({ api, projectId: 1, dir, mode: 'clone', platform: LINUX, showProgress: false, items: items('img/logo.png') });
  assert.equal('lf' in readManifest(dir).files['img/logo.png'], false, 'no LF hash for binary content');

  const mangled = Buffer.from(png.toString('latin1').replace(/\r\n/g, '\n'), 'latin1'); // what a text conversion does to it
  assert.notDeepEqual(mangled, png);
  fs.writeFileSync(abs(dir, 'img/logo.png'), mangled);
  const r = await pull({ api, dir, items: items('img/logo.png') });
  assert.deepEqual(r.unchanged, []);
  assert.deepEqual(r.keptLocal, ['img/logo.png']);
});

// ---- .newzen/lock ----

test('lock: a second sync is refused while a live one holds .newzen/lock; the holder finishes and releases it', async (t) => {
  const dir = makeClone(t, { base: { 'a.txt': 'a1' }, local: { 'a.txt': 'a1' } });
  const lock = metaFiles(dir).lock;
  const manifestBefore = fs.readFileSync(metaFiles(dir).manifest);
  let entered;
  const downloading = new Promise((resolve) => (entered = resolve));
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  t.after(() => release());
  const slowApi = fakeContentApi({
    readFile: async () => {
      entered();
      await gate;
      return { bytes: Buffer.from('a2'), contentType: 'text/plain' };
    },
  });

  const first = pull({ api: slowApi, dir, items: items('a.txt') });
  await downloading; // the first run is past acquireLock: its pid is in the lock file
  assert.equal(fs.readFileSync(lock, 'utf8'), String(process.pid));

  await assert.rejects(pull({ api: fakeContentApi({ content: { 'a.txt': 'a2' } }), dir, items: items('a.txt') }), (err) => {
    assert.match(err.message, /đang được đồng bộ/);
    assert.ok(err.message.includes(`pid ${process.pid}`), err.message);
    return true;
  });
  assert.equal(fs.readFileSync(lock, 'utf8'), String(process.pid), "the refused run leaves the holder's lock alone");
  assert.equal(readText(dir, 'a.txt'), 'a1', 'the refused run wrote nothing');
  assert.deepEqual(fs.readFileSync(metaFiles(dir).manifest), manifestBefore);

  release();
  const r = await first;
  assert.deepEqual(r.updated, ['a.txt']);
  assert.equal(readText(dir, 'a.txt'), 'a2');
  assert.equal(exists(lock), false, 'released when the run ends');
});

/** The pid of a process that has already exited. */
function deadPid() {
  const { pid } = spawnSync(process.execPath, ['-e', '']);
  try {
    process.kill(pid, 0);
  } catch (err) {
    if (err.code === 'ESRCH') return pid;
  }
  return 2147483646; // already reused: fall back to a pid no OS hands out (not a multiple of 4, above every pid_max)
}

test('lock: a stale lock (dead pid, or left empty by a crash) is taken over and removed at the end', async (t) => {
  for (const stale of [String(deadPid()), '']) {
    const dir = makeClone(t, { base: { 'a.txt': 'a1' }, local: { 'a.txt': 'a1' } });
    const lock = metaFiles(dir).lock;
    fs.writeFileSync(lock, stale);
    let during = null;
    const onEvent = (event) => {
      if (event.type === 'start') during = fs.readFileSync(lock, 'utf8');
    };
    const r = await pull({ api: fakeContentApi({ content: { 'a.txt': 'a2' } }), dir, items: items('a.txt'), onEvent });
    assert.deepEqual(r.updated, ['a.txt'], `lock "${stale}"`);
    assert.equal(during, String(process.pid), `lock "${stale}": held by this run while it works`);
    assert.equal(exists(lock), false, `lock "${stale}": released at the end`);
  }
});

// ---- case-only renames ----

function diskIgnoresCase(dir) {
  const probe = path.join(dir, 'CaseProbe.TXT');
  fs.writeFileSync(probe, '');
  try {
    return exists(path.join(dir, 'caseprobe.txt'));
  } finally {
    fs.rmSync(probe, { force: true });
  }
}

test(
  'case-only rename on a case-insensitive disk: the same file, so nothing is deleted, its base is kept and the manifest re-keyed',
  { skip: !['win32', 'darwin'].includes(process.platform) && 'needs a case-insensitive platform (Windows or macOS)' },
  async (t) => {
    const dir = tmpDir(t);
    if (!diskIgnoresCase(dir)) return t.skip('this disk is case-sensitive');
    const png = makePng();
    setupClone(dir, {
      files: { 'img/Logo.PNG': png, 'docs/Guide.TXT': 'my edit', 'css/Site.CSS': 'body{}' },
      manifest: { version: 1, files: { 'img/Logo.PNG': fp(png), 'docs/Guide.TXT': fp('guide v1'), 'css/Site.CSS': fp('body{}') } },
    });
    const api = fakeContentApi({
      asset: { 'img/logo.png': { bytes: png, contentType: 'image/png' } },
      content: { 'docs/guide.txt': 'guide v1', 'css/site.css': 'body{color:red}' },
    });
    const r = await syncProject({
      api,
      projectId: 1,
      dir,
      mode: 'pull',
      platform: process.platform,
      showProgress: false,
      items: items('img/logo.png', 'docs/guide.txt', 'css/site.css'),
    });

    assert.deepEqual(r.deleted, [], 'a case-only rename is not a deletion');
    assert.deepEqual(r.unchanged, ['img/logo.png']);
    assert.deepEqual(r.keptLocal, ['docs/guide.txt'], 'your edit is still compared with the old name\'s base, so no conflict');
    assert.deepEqual(r.updated, ['css/site.css']);
    assert.deepEqual(r.conflicts, []);
    for (const [from, to] of [['img/Logo.PNG', 'img/logo.png'], ['docs/Guide.TXT', 'docs/guide.txt'], ['css/Site.CSS', 'css/site.css']]) {
      assert.ok(r.warnings.some((w) => w.includes(`"${from}"`) && w.includes(`"${to}"`)), `a warning names ${from} -> ${to}`);
    }
    assert.deepEqual(fs.readFileSync(abs(dir, 'img/logo.png')), png);
    assert.equal(readText(dir, 'docs/guide.txt'), 'my edit');
    assert.equal(readText(dir, 'css/site.css'), 'body{color:red}');
    const files = readManifest(dir).files;
    assert.deepEqual(Object.keys(files).sort(), ['css/site.css', 'docs/guide.txt', 'img/logo.png']);
    assert.equal(files['docs/guide.txt'].sha256, hashOf('guide v1'), 'the base moves to the new key unchanged');
  },
);

test('case-only rename under case-sensitive rules: the old name is deleted before the new one is downloaded', async (t) => {
  // On Linux these are two files. On a disk that ignores case (Windows, macOS, WSL on /mnt/c) they
  // are one, and the deletion must come first or it would remove the file just downloaded.
  const png = makePng();
  const dir = tmpDir(t);
  setupClone(dir, { files: { 'img/Logo.PNG': png }, manifest: { version: 1, files: { 'img/Logo.PNG': fp(png) } } });
  const api = fakeContentApi({ asset: { 'img/logo.png': { bytes: png, contentType: 'image/png' } } });
  const r = await pull({ api, dir, items: items('img/logo.png') });
  assert.deepEqual(r.deleted, ['img/Logo.PNG']);
  assert.deepEqual(r.added, ['img/logo.png']);
  assert.deepEqual(fs.readdirSync(abs(dir, 'img')), ['logo.png']);
  assert.deepEqual(fs.readFileSync(abs(dir, 'img/logo.png')), png);
  assert.deepEqual(Object.keys(readManifest(dir).files), ['img/logo.png']);
});

// ---- dry run ----

test('dryRun: reports every kind of change yet writes nothing (files, folders, manifest, copies, backups, lock, temp)', async (t) => {
  const dir = tmpDir(t);
  setupClone(dir, {
    files: {
      'upd.txt': 'u1', // the web changed it -> updated
      'gone.txt': 'g', // gone from the web -> deleted
      'conf.txt': 'c mine', // both changed -> conflict (with force: backed up and replaced)
      'res.txt': 'r merged', // a reported conflict you have merged since -> resolved
      '.newzen/conflicts/res.txt': 'r web',
      '.newzen/tmp/4242-1.tmp': 'left by a crashed run',
    },
    manifest: {
      version: 1,
      files: {
        'upd.txt': fp('u1'),
        'gone.txt': fp('g'),
        'conf.txt': fp('c1'),
        'res.txt': { ...fp('r1'), conflict: { web: fp('r web'), local: hashOf('r mine') } },
        'deleted-here.txt': fp('d'), // you deleted it, the web did not change it -> deletedLocally
      },
    },
  });
  const api = fakeContentApi({ content: { 'upd.txt': 'u2', 'conf.txt': 'c web', 'res.txt': 'r web', 'new.txt': 'n', 'deleted-here.txt': 'd' } });
  const list = items('upd.txt', 'conf.txt', 'res.txt', 'new.txt', 'deleted-here.txt', 'assets/');
  const before = snapshot(dir);

  const r = await pull({ api, dir, dryRun: true, items: list });
  assert.equal(r.dryRun, true);
  assert.deepEqual(r.updated, ['upd.txt']);
  assert.deepEqual(r.added, ['new.txt']);
  assert.deepEqual(r.deleted, ['gone.txt']);
  assert.deepEqual(r.conflicts, ['conf.txt']);
  assert.deepEqual(r.resolved, ['res.txt']);
  assert.deepEqual(r.deletedLocally, ['deleted-here.txt']);
  assert.deepEqual(snapshot(dir), before, 'not one file or folder written, changed or removed');

  const forced = await pull({ api, dir, dryRun: true, force: true, items: list });
  assert.ok(forced.backedUp.includes('conf.txt'), 'reports the backup it would make');
  assert.ok(forced.updated.includes('conf.txt'));
  assert.deepEqual(forced.resolved, ['res.txt'], 'force would keep the conflict you merged, not back it up and replace it');
  assert.ok(forced.added.includes('deleted-here.txt'), 'force would download your deleted file again');
  assert.deepEqual(forced.conflicts, []);
  assert.deepEqual(snapshot(dir), before, 'a forced dry run makes no backup either');
});

// ---- order of work, temp files ----

test('order: deletions run before downloads, so a file that became a folder (and the reverse) is replaced cleanly', async (t) => {
  const files = { docs: 'docs was a file', 'site/index.html': '<p>old</p>', 'a.txt': 'a' };
  const dir = makeClone(t, { base: files, local: files });
  const api = fakeContentApi({ content: { 'docs/readme.md': '# docs', site: 'site is a file now', 'a.txt': 'a' } });
  const events = [];
  const r = await pull({ api, dir, items: items('docs/readme.md', 'site', 'a.txt'), onEvent: (event) => events.push(event.type) });

  assert.deepEqual(r.failed, []);
  assert.deepEqual(sorted(r.deleted), ['docs', 'site/index.html']);
  assert.deepEqual(sorted(r.added), ['docs/readme.md', 'site']);
  assert.equal(readText(dir, 'docs/readme.md'), '# docs');
  assert.equal(readText(dir, 'site'), 'site is a file now');

  const lastDeleted = events.lastIndexOf('deleted');
  const start = events.indexOf('start');
  const firstFile = events.indexOf('file');
  assert.equal(events.filter((type) => type === 'deleted').length, 2);
  assert.ok(lastDeleted < start && start < firstFile, `event order: ${events.join(' ')}`);
  assert.equal(events.at(-1), 'done');
});

test('temp files: leftovers of a crashed run are cleared first, and .newzen/tmp is gone after a run with a failed download', async (t) => {
  const dir = makeClone(t, { base: { 'a.txt': 'a1' }, local: { 'a.txt': 'a1' } });
  const tmp = metaFiles(dir).tmp;
  const stale = path.join(tmp, '4242-7.tmp');
  writeFileDeep(stale, 'half-written by a crashed run');
  const api = fakeContentApi({ content: { 'a.txt': 'a2', 'ok.txt': 'ok', 'bad.txt': { throw: new Error('HTTP 500') } } });
  let staleAtStart = null;
  const onEvent = (event) => {
    if (event.type === 'start') staleAtStart = exists(stale);
  };

  const r = await pull({ api, dir, items: items('a.txt', 'ok.txt', 'bad.txt'), onEvent });
  assert.equal(staleAtStart, false, 'cleared before any download starts');
  assert.deepEqual(r.failed.map((f) => f.path), ['bad.txt']);
  assert.deepEqual(r.updated, ['a.txt']);
  assert.deepEqual(r.added, ['ok.txt']);
  assert.equal(exists(tmp), false);
  assert.deepEqual(tempLeftovers(dir), []);
  assert.equal(readManifest(dir).complete, false);
});

test('temp files: a write that fails after its temp file was made leaves no temp file and keeps the old content', async (t) => {
  const dir = makeClone(t, { base: { 'a.txt': 'a1', 'b.txt': 'b1' }, local: { 'a.txt': 'a1', 'b.txt': 'b1' } });
  const tmp = metaFiles(dir).tmp;
  const target = path.resolve(abs(dir, 'a.txt'));
  const realRename = fsp.rename;
  t.after(() => {
    fsp.rename = realRename;
  });
  const staged = [];
  // sync.mjs calls the same node:fs/promises object: fail only the final move onto a.txt.
  fsp.rename = async (from, to) => {
    if (path.resolve(String(to)) === target) {
      staged.push({ from: path.resolve(String(from)), existed: exists(from) });
      throw Object.assign(new Error('simulated disk failure'), { code: 'EIO' });
    }
    return realRename(from, to);
  };
  const api = fakeContentApi({ content: { 'a.txt': 'a2', 'b.txt': 'b2' } });
  let r;
  try {
    r = await pull({ api, dir, items: items('a.txt', 'b.txt') });
  } finally {
    fsp.rename = realRename;
  }

  assert.equal(staged.length, 1);
  assert.ok(staged[0].existed && staged[0].from.startsWith(tmp + path.sep), `the new content was staged in .newzen/tmp/: ${staged[0].from}`);
  assert.deepEqual(r.failed.map((f) => f.path), ['a.txt']);
  assert.match(r.failed[0].error, /simulated disk failure/);
  assert.deepEqual(r.updated, ['b.txt']);
  assert.equal(readText(dir, 'a.txt'), 'a1', 'never half-written');
  assert.equal(readManifest(dir).files['a.txt'].sha256, hashOf('a1'), 'still recorded at the old version');
  assert.equal(exists(tmp), false);
  assert.deepEqual(tempLeftovers(dir), []);

  const retry = await pull({ api, dir, items: items('a.txt', 'b.txt') });
  assert.deepEqual(retry.updated, ['a.txt'], 'the next pull retries it');
  assert.equal(readText(dir, 'a.txt'), 'a2');
});
