import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  displayName,
  describeProject,
  fetchProject,
  connect,
  inspectFolder,
  summarizeListing,
  selectionToInclude,
  runClone,
  runPull,
  rememberRecent,
  listRecent,
  forgetRecent,
} from '../src/service.mjs';
import { makeFilter, planEntries } from '../src/paths.mjs';
import { UsageError } from '../src/errors.mjs';
import { VERSION } from '../src/config.mjs';
import { NewzenApi } from '../src/api.mjs';
import { saveAuth } from '../src/auth.mjs';
import { hasGit } from '../src/git.mjs';
import { findOnPath } from '../src/exec.mjs';
import { metaFiles } from '../src/sync.mjs';
import { createApi, jsonSpec, errorEnvelope, UNAUTHORIZED_ENVELOPE } from './helpers/mock-api.mjs';
import { tmpDir, rmrf, makeJwt, makePng, setupClone } from './helpers/util.mjs';

// ---- sandbox ----
// settings() reads these on every call. Until a test points them at its own mock server and its
// own temp home, they point at a throwaway home and a closed local port: nothing in this file may
// touch the real ~/.newzen-clone or reach a real host.

const ENV_KEYS = ['NEWZEN_HOME', 'NEWZEN_API_URL', 'NEWZEN_APP_URL', 'NEWZEN_TOKEN'];
const ORIGINAL_ENV = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'newzen-service-'));
const NO_SERVER = 'http://127.0.0.1:9';

function applyEnv(values) {
  for (const [key, value] of Object.entries(values)) {
    if (value == null) delete process.env[key];
    else process.env[key] = value;
  }
}

applyEnv({ NEWZEN_HOME: SANDBOX, NEWZEN_API_URL: NO_SERVER, NEWZEN_APP_URL: NO_SERVER, NEWZEN_TOKEN: null });
after(() => {
  applyEnv(ORIGINAL_ENV);
  rmrf(SANDBOX);
});

/** Sets environment variables for one test; the previous values come back when it ends. */
function setEnv(t, values) {
  const before = Object.fromEntries(Object.keys(values).map((key) => [key, process.env[key]]));
  applyEnv(values);
  t.after(() => applyEnv(before));
}

/** A fresh NEWZEN_HOME for one test, the API and app URLs of `server` (if any), and NEWZEN_TOKEN = `token` (else unset). */
function isolate(t, { server = null, token = null } = {}) {
  const home = tmpDir(t, 'newzen-service-home-');
  setEnv(t, {
    NEWZEN_HOME: home,
    NEWZEN_API_URL: server?.origin ?? NO_SERVER,
    NEWZEN_APP_URL: server?.origin ?? NO_SERVER,
    NEWZEN_TOKEN: token,
  });
  return home;
}

async function mockApi(t, config) {
  const server = await createApi(config);
  t.after(() => server.close());
  return server;
}

// ---- fixtures ----

const READ = '/api/v1/web_portal/project/project-path/read-file';
const ASSET = '/api/v1/web_portal/project/project-media/get-public-asset';
const VIEW = '/api/v1/web_portal/project/site/view';
const ME = '/api/v1/web_portal/user/site/me';
const SESSION = '/api/auth/session';

const TARGET = Object.freeze({ projectId: 5, orgId: null, url: null });
const SESSION_COOKIE = { name: '__Secure-next-auth.session-token', value: 'browser-cookie' };
const SITE_FILES = ['css/site.css', 'img/logo.png', 'index.html', 'pages/blog/post.html', 'pages/index.html'];

const items = (...paths) => paths.map((p) => ({ path: p }));
const nowSec = () => Math.floor(Date.now() / 1000);
const isIso = (value) => typeof value === 'string' && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString() === value;
const readJsonFile = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const readMeta = (dir) => readJsonFile(metaFiles(dir).project);
const readManifest = (dir) => readJsonFile(metaFiles(dir).manifest);
const readPrefs = (home) => readJsonFile(path.join(home, 'config.json'));
const writePrefs = (home, prefs) => fs.writeFileSync(path.join(home, 'config.json'), `${JSON.stringify(prefs, null, 2)}\n`);
const recentDirs = async () => (await listRecent()).map((entry) => entry.dir);

/** A small project: a root index.html and a pages/index.html of the same name, CSS, an image, an empty folder. */
function siteConfig() {
  return {
    items: items('index.html', 'pages/index.html', 'pages/blog/post.html', 'css/site.css', 'img/logo.png', 'empty/'),
    content: {
      'index.html': '<h1>Home</h1>',
      'pages/index.html': '<h1>Pages</h1>',
      'pages/blog/post.html': '<p>Post</p>',
      'css/site.css': 'body{color:red}',
    },
    asset: { 'img/logo.png': { body: makePng(), contentType: 'image/png' } },
    view: { name: 'Demo Site', slug: 'demo-site', domain_stable: 'demo.example.com', organization: { id: 12 } },
    me: { username: 'tester' },
  };
}

/** Stops `controller` as soon as the first file is done (run with concurrency 1 for a fixed outcome). */
const stopAfterFirstFile = (controller) => (event) => {
  if (event.type === 'file') controller.abort();
};

// ---- git ----

const GIT = findOnPath('git');
const gitRun = (dir, ...args) => spawnSync(GIT, ['-C', dir, ...args], { encoding: 'utf8', windowsHide: true });
const gitLines = (dir, ...args) => gitRun(dir, ...args).stdout.split('\n').filter(Boolean);
// The clone must not land inside some other repository (initRepo would rightly refuse to work there).
const GIT_SKIP =
  !GIT || !hasGit()
    ? 'git is not installed'
    : gitRun(os.tmpdir(), 'rev-parse', '--is-inside-work-tree').stdout.trim() === 'true'
      ? 'the temp folder is inside a git repository'
      : false;

/** git with a known identity and no global or system config (no signing, hooks or autocrlf from the machine). */
function isolateGit(t, home) {
  const globalConfig = path.join(home, 'gitconfig');
  fs.writeFileSync(globalConfig, '');
  setEnv(t, {
    GIT_AUTHOR_NAME: 'Test',
    GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'Test',
    GIT_COMMITTER_EMAIL: 'test@example.com',
    GIT_CONFIG_GLOBAL: globalConfig,
    GIT_CONFIG_NOSYSTEM: '1',
  });
}

// ---- displayName ----

test('displayName: full name with the handle in brackets; the handle is username, else name, else email', () => {
  const profile = { firstname: 'Minh', lastname: 'Nguyễn' };
  assert.equal(displayName({ username: 'minh', email: 'm@example.com', user_profile: profile }), 'Minh Nguyễn (minh)');
  assert.equal(displayName({ email: 'm@example.com', user_profile: profile }), 'Minh Nguyễn (m@example.com)');
  assert.equal(displayName({ user_profile: profile }), 'Minh Nguyễn');
  assert.equal(displayName({ user_profile: { lastname: 'Nguyễn' } }), 'Nguyễn');
  assert.equal(displayName({ username: 'u', name: 'n', email: 'e@example.com' }), 'u');
  assert.equal(displayName({ name: 'Test User', email: 't@example.com' }), 'Test User');
  assert.equal(displayName({ email: 'only@example.com' }), 'only@example.com');
});

test('displayName: blank or non-string name parts are skipped; nothing usable gives ""', () => {
  assert.equal(displayName({ username: 'minh', user_profile: { firstname: '   ', lastname: 'Nguyễn' } }), 'Nguyễn (minh)');
  assert.equal(displayName({ username: 'minh', user_profile: { firstname: 42, lastname: null } }), 'minh');
  assert.equal(displayName({ username: '', name: '', email: '' }), '');
  assert.equal(displayName({ user_profile: null }), '');
  assert.equal(displayName({}), '');
  assert.equal(displayName(null), '');
  assert.equal(displayName(undefined), '');
});

test('displayName: control and bidi characters from the server are escaped, never returned raw', () => {
  assert.equal(displayName({ username: 'evil\u001b[2J' }), 'evil\\u001b[2J');
  assert.equal(displayName({ user_profile: { firstname: 'A‮B' } }), 'A\\u202eB');
  const shown = displayName({ username: 'x\u0007', user_profile: { firstname: 'line\nbreak' } });
  assert.doesNotMatch(shown, /[\u0000-\u001f\u007f-\u009f‪-‮]/);
});

// ---- describeProject ----

test('describeProject: name, code, domain, label, folder name and organization of a full project', () => {
  const project = {
    name: '  Cửa hàng Hoa  ',
    code: 'SHOP-1',
    slug: 'cua-hang-hoa',
    domain_stable: 'hoa.example.com',
    domain: 'shop-1.newzensite.example',
    organization: { id: 7 },
    organization_id: 99,
  };
  assert.deepEqual(describeProject(project, { projectId: 42, orgId: null }), {
    name: 'Cửa hàng Hoa',
    code: 'SHOP-1',
    domain: 'hoa.example.com',
    label: 'Cửa hàng Hoa · hoa.example.com',
    dirName: 'cua-hang-hoa',
    orgId: 7,
  });
});

test('describeProject: orgId comes from the target URL first, then organization.id, then organization_id', () => {
  assert.equal(describeProject({ organization: { id: 7 }, organization_id: 9 }, { projectId: 1, orgId: 3 }).orgId, 3);
  assert.equal(describeProject({ organization: { id: 7 }, organization_id: 9 }, { projectId: 1 }).orgId, 7);
  assert.equal(describeProject({ organization_id: 9 }, { projectId: 1, orgId: null }).orgId, 9);
  assert.equal(describeProject({}, { projectId: 1, orgId: null }).orgId, null);
});

test('describeProject: without usable details (fetchProject gave null) everything falls back to the project id', () => {
  const fallback = { name: null, code: null, domain: null, label: 'project #42', dirName: 'project-42', orgId: null };
  const target = { projectId: 42, orgId: null };
  assert.deepEqual(describeProject(null, target), fallback);
  assert.deepEqual(describeProject({}, target), fallback);
  assert.deepEqual(describeProject({ name: '   ', code: {}, slug: [], domain_stable: '  ', domain: true }, target), fallback);
});

test('describeProject: the folder name falls back from slug to code to name, and the domain to `domain`', () => {
  const target = { projectId: 9, orgId: null };
  assert.equal(describeProject({ slug: 'CON', code: 'SHOP-1', name: 'x' }, target).dirName, 'SHOP-1'); // reserved on Windows
  assert.equal(describeProject({ slug: '..', code: '', name: 'My: Site?' }, target).dirName, 'My- Site-');
  assert.equal(describeProject({ slug: '..' }, target).dirName, 'project-9');

  const numeric = describeProject({ name: 2024, code: 0 }, target);
  assert.equal(numeric.name, '2024');
  assert.equal(numeric.code, '0');
  assert.equal(numeric.dirName, '0');
  assert.equal(numeric.label, '2024');

  const onlyDomain = describeProject({ name: 'A', domain_stable: ' ', domain: 'a.newzensite.example' }, target);
  assert.equal(onlyDomain.domain, 'a.newzensite.example');
  assert.equal(onlyDomain.label, 'A · a.newzensite.example');
  assert.equal(describeProject({ domain: 'only.example.com' }, target).label, 'only.example.com');
});

test('describeProject: server text cannot climb out of the clone root or print control characters', () => {
  const root = path.resolve(os.tmpdir(), 'clones');
  for (const slug of ['../../etc/passwd', '..\\..\\Windows', '/abs/path', 'a/../../b']) {
    const { dirName } = describeProject({ slug }, { projectId: 1, orgId: null });
    assert.doesNotMatch(dirName, /[\\/]/, slug);
    assert.notEqual(dirName, '..');
    assert.equal(path.dirname(path.join(root, dirName)), root, slug);
  }
  const shown = describeProject({ name: 'A\u001b[2JB', domain: 'x‮.example.com' }, { projectId: 1, orgId: null });
  assert.equal(shown.name, 'A\\u001b[2JB');
  assert.equal(shown.label, 'A\\u001b[2JB · x\\u202e.example.com');
});

// ---- fetchProject ----

test('fetchProject: the project details, null when the API will not say, but an expired login is an error', async (t) => {
  const view = { id: 5, name: 'Demo Site', slug: 'demo-site' };
  const server = await mockApi(t, { view });
  const api = new NewzenApi({ token: 'test-token', apiUrl: server.origin });

  assert.deepEqual(await fetchProject(api, 5), view);
  assert.equal(server.requestsFor(VIEW)[0].query.id, '5');

  server.enqueue(VIEW, jsonSpec(errorEnvelope(404, 'Không tìm thấy project'), 404));
  assert.equal(await fetchProject(api, 5), null);
  server.enqueue(VIEW, jsonSpec(errorEnvelope(403, 'Không có quyền'), 403));
  assert.equal(await fetchProject(api, 5), null);
  server.enqueue(VIEW, jsonSpec(UNAUTHORIZED_ENVELOPE, 401));
  await assert.rejects(fetchProject(api, 5), (err) => err.code === 'UNAUTHORIZED');

  // The same rule for any client: only UNAUTHORIZED escapes.
  assert.equal(await fetchProject({ viewProject: async () => Promise.reject(new Error('boom')) }, 5), null);
  await assert.rejects(
    fetchProject({ viewProject: async () => Promise.reject(Object.assign(new Error('401'), { code: 'UNAUTHORIZED' })) }, 5),
    /401/,
  );
});

// ---- connect ----

test('connect: null when there is no --token, no NEWZEN_TOKEN and no saved login', async (t) => {
  const home = isolate(t);
  assert.equal(await connect(), null);
  assert.equal(await connect({ flagToken: '   ' }), null); // a blank --token is no token
  await saveAuth({ token: '' }, path.join(home, 'auth.json'));
  assert.equal(await connect(), null);
});

test('connect: --token wins over NEWZEN_TOKEN and the saved login, and the client talks to NEWZEN_API_URL', async (t) => {
  const server = await mockApi(t, { me: { username: 'minh' } });
  const home = isolate(t, { server, token: 'env-token' });
  await saveAuth({ token: 'saved-token' }, path.join(home, 'auth.json'));

  const session = await connect({ flagToken: 'Bearer flag-token' });
  assert.deepEqual(session.auth, { token: 'flag-token', source: '--token', stored: false });
  assert.equal(session.api.token, 'flag-token');
  assert.equal(session.api.apiUrl, server.origin);
  assert.equal(session.api.onUnauthorized, null);
  assert.deepEqual(await session.api.me(), { username: 'minh' });
  assert.equal(server.requestsFor(ME)[0].authorization, 'Bearer flag-token');
});

test('connect: NEWZEN_TOKEN comes before the saved login; the saved login is stored and can renew itself', async (t) => {
  const home = isolate(t, { token: 'env-token' });
  const authFile = path.join(home, 'auth.json');
  await saveAuth({ token: 'saved-token' }, authFile);

  const fromEnv = await connect();
  assert.deepEqual(fromEnv.auth, { token: 'env-token', source: 'NEWZEN_TOKEN', stored: false });
  assert.equal(fromEnv.api.onUnauthorized, null);

  delete process.env.NEWZEN_TOKEN;
  const fromFile = await connect();
  assert.deepEqual(fromFile.auth, { token: 'saved-token', source: authFile, stored: true });
  assert.equal(fromFile.api.token, 'saved-token');
  assert.equal(fromFile.api.apiUrl, NO_SERVER);
  assert.equal(typeof fromFile.api.onUnauthorized, 'function');
});

test('connect: a rejected token says where it came from, and a --token or NEWZEN_TOKEN is never renewed', async (t) => {
  const server = await mockApi(t, { requireAuth: true, token: 'right-token' });
  const home = isolate(t, { server });
  const authFile = path.join(home, 'auth.json');
  await saveAuth({ token: 'saved-token', cookies: [SESSION_COOKIE] }, authFile);

  const viaFlag = await connect({ flagToken: 'wrong-token' });
  await assert.rejects(viaFlag.api.me(), (err) => err.code === 'UNAUTHORIZED' && /--token/.test(err.message));

  process.env.NEWZEN_TOKEN = 'wrong-token';
  const viaEnv = await connect();
  await assert.rejects(viaEnv.api.me(), (err) => err.code === 'UNAUTHORIZED' && /NEWZEN_TOKEN/.test(err.message));
  assert.equal(server.requestsFor(SESSION).length, 0, 'no renewal for a token given by flag or environment');

  delete process.env.NEWZEN_TOKEN;
  await saveAuth({ token: 'saved-token', cookies: [] }, authFile); // nothing to renew it from
  // The saved login names no way to log in again (the UI words its own); the command line passes one.
  const viaFile = await connect();
  await assert.rejects(viaFile.api.me(), (err) => err.code === 'UNAUTHORIZED' && err.message === 'Phiên đăng nhập đã hết hạn hoặc token sai (401).');
  const fromCli = await connect({ loginHint: 'Chạy lại: newzen login' });
  await assert.rejects(fromCli.api.me(), (err) => err.code === 'UNAUTHORIZED' && err.message === 'Phiên đăng nhập đã hết hạn hoặc token sai (401). Chạy lại: newzen login');
  // A token given by flag or environment keeps saying where it came from, whatever the login hint.
  const flagged = await connect({ flagToken: 'wrong-token', loginHint: 'Chạy lại: newzen login' });
  await assert.rejects(flagged.api.me(), (err) => err.code === 'UNAUTHORIZED' && /--token/.test(err.message) && !/newzen login/.test(err.message));
});

test('connect: an expired saved token is renewed from the saved browser session before use', async (t) => {
  const fresh = makeJwt({ sub: '1', exp: nowSec() + 3600 });
  const server = await mockApi(t, { sessionToken: fresh });
  const home = isolate(t, { server });
  const authFile = path.join(home, 'auth.json');
  await saveAuth({ method: 'browser', token: makeJwt({ sub: '1', exp: nowSec() - 3600 }), cookies: [SESSION_COOKIE] }, authFile);

  const session = await connect();
  assert.deepEqual(session.auth, { token: fresh, source: authFile, stored: true });
  assert.equal(session.api.token, fresh);
  assert.equal(readJsonFile(authFile).token, fresh, 'the renewed token is saved');
  const asked = server.requestsFor(SESSION);
  assert.equal(asked.length, 1);
  assert.match(asked[0].cookie, /session-token=browser-cookie/);

  await session.api.me();
  assert.equal(server.requestsFor(ME)[0].authorization, `Bearer ${fresh}`);
});

test('connect: an expired saved token that cannot be renewed gives null', async (t) => {
  const config = {};
  const server = await mockApi(t, config);
  const home = isolate(t, { server });
  const authFile = path.join(home, 'auth.json');
  const expired = makeJwt({ exp: nowSec() - 3600 });

  await saveAuth({ token: expired, cookies: [] }, authFile); // no browser session was saved
  assert.equal(await connect(), null);
  assert.equal(server.requestsFor(SESSION).length, 0);

  await saveAuth({ token: expired, cookies: [SESSION_COOKIE] }, authFile);
  config.session = { status: 200, body: {} }; // the browser session has ended
  assert.equal(await connect(), null);

  delete config.session;
  config.sessionToken = makeJwt({ exp: nowSec() - 60 }); // the session only has an expired token too
  assert.equal(await connect(), null);
  assert.equal(server.requestsFor(SESSION).length, 2);
});

test('connect: an expired --token or NEWZEN_TOKEN is used as given; only the saved login is renewed', async (t) => {
  const server = await mockApi(t, { sessionToken: makeJwt({ exp: nowSec() + 3600 }) });
  const home = isolate(t, { server });
  await saveAuth({ token: makeJwt({ exp: nowSec() - 3600 }), cookies: [SESSION_COOKIE] }, path.join(home, 'auth.json'));
  const expired = makeJwt({ sub: 'given', exp: nowSec() - 3600 });

  assert.deepEqual((await connect({ flagToken: expired })).auth, { token: expired, source: '--token', stored: false });
  process.env.NEWZEN_TOKEN = expired;
  assert.deepEqual((await connect()).auth, { token: expired, source: 'NEWZEN_TOKEN', stored: false });
  assert.equal(server.requestsFor(SESSION).length, 0);
});

test('connect: a saved login that the API answers with 401 renews itself from the browser session and retries', async (t) => {
  const server = await mockApi(t, { requireAuth: true, token: 'fresh-token', sessionToken: 'fresh-token', me: { username: 'minh' } });
  const home = isolate(t, { server });
  const authFile = path.join(home, 'auth.json');
  await saveAuth({ method: 'browser', token: 'stale-token', cookies: [SESSION_COOKIE] }, authFile);

  const session = await connect();
  assert.equal(session.auth.token, 'stale-token'); // not a JWT: nothing says it expired until the API does
  assert.deepEqual(await session.api.me(), { username: 'minh' });
  assert.deepEqual(
    server.requestsFor(ME).map((r) => r.authorization),
    ['Bearer stale-token', 'Bearer fresh-token'],
  );
  assert.equal(readJsonFile(authFile).token, 'fresh-token');
});

// ---- inspectFolder ----

test('inspectFolder: a missing folder is new, an empty one is empty, a file is file; the path comes back absolute', async (t) => {
  const root = tmpDir(t);
  const missing = path.join(root, 'nope');
  assert.deepEqual(await inspectFolder(missing, 1), { state: 'new', dir: missing });
  assert.deepEqual(await inspectFolder(path.relative(process.cwd(), missing), 1), { state: 'new', dir: missing });

  const empty = path.join(root, 'empty');
  fs.mkdirSync(empty);
  assert.deepEqual(await inspectFolder(empty, 1), { state: 'empty', dir: empty });

  const file = path.join(root, 'file.txt');
  fs.writeFileSync(file, 'x');
  assert.deepEqual(await inspectFolder(file, 1), { state: 'file', dir: file });
});

test('inspectFolder: a clone of this project is clone (ids compared as numbers), of another project other-clone', async (t) => {
  const dir = tmpDir(t);
  setupClone(dir, { files: { 'index.html': '<h1>x</h1>' }, project: { projectId: 42, name: 'Demo' } });
  const same = await inspectFolder(dir, 42);
  assert.equal(same.state, 'clone');
  assert.equal(same.dir, dir);
  assert.equal(same.meta.name, 'Demo');
  assert.equal((await inspectFolder(dir, '42')).state, 'clone');
  const other = await inspectFolder(dir, 7);
  assert.equal(other.state, 'other-clone');
  assert.equal(other.meta.projectId, 42);

  const stringId = tmpDir(t);
  setupClone(stringId, { project: { projectId: '42' } });
  assert.equal((await inspectFolder(stringId, 42)).state, 'clone');
});

test('inspectFolder: any other content is occupied, with the number of entries', async (t) => {
  const dir = tmpDir(t);
  fs.writeFileSync(path.join(dir, 'a.txt'), 'a');
  fs.writeFileSync(path.join(dir, '.hidden'), 'h');
  fs.mkdirSync(path.join(dir, 'sub'));
  assert.deepEqual(await inspectFolder(dir, 1), { state: 'occupied', dir, count: 3 });

  const broken = tmpDir(t);
  fs.writeFileSync(path.join(broken, 'x.txt'), 'x');
  fs.mkdirSync(path.join(broken, '.newzen'));
  fs.writeFileSync(path.join(broken, '.newzen', 'project.json'), '{ not json');
  assert.deepEqual(await inspectFolder(broken, 1), { state: 'occupied', dir: broken, count: 2 });

  const noId = tmpDir(t);
  setupClone(noId, { project: { name: 'no id' } });
  assert.deepEqual(await inspectFolder(noId, 1), { state: 'occupied', dir: noId, count: 1 });
});

test('inspectFolder: a path that cannot be looked at is error, with the reason', async (t) => {
  const bad = path.join(tmpDir(t), 'bad\u0000name');
  const where = await inspectFolder(bad, 1);
  assert.equal(where.state, 'error');
  assert.equal(where.dir, path.resolve(bad));
  assert.match(where.error, /null bytes/);
});

test('inspectFolder: a path below a file is error (ENOTDIR)', { skip: process.platform === 'win32' && 'Windows reports ENOENT there' }, async (t) => {
  const root = tmpDir(t);
  fs.writeFileSync(path.join(root, 'file.txt'), 'x');
  const where = await inspectFolder(path.join(root, 'file.txt', 'sub'), 1);
  assert.equal(where.state, 'error');
  assert.match(where.error, /ENOTDIR/);
});

test(
  'inspectFolder: a folder that cannot be listed is error',
  { skip: (process.platform === 'win32' || process.getuid?.() === 0) && 'needs POSIX permissions as a normal user' },
  async (t) => {
    const locked = path.join(tmpDir(t), 'locked');
    fs.mkdirSync(locked);
    fs.writeFileSync(path.join(locked, 'a.txt'), 'x');
    fs.chmodSync(locked, 0o000);
    try {
      const where = await inspectFolder(locked, 1);
      assert.equal(where.state, 'error');
      assert.match(where.error, /EACCES|EPERM/);
    } finally {
      fs.chmodSync(locked, 0o700);
    }
  },
);

// ---- summarizeListing ----

const LISTING = items(
  'index.html',
  'about.HTM',
  'pages/home.vue',
  'pages/blog/post.vue',
  'pages/drafts/',
  'css/site.css',
  'css/theme.scss',
  'js/app.js',
  'js/lib/util.ts',
  'img/Logo.PNG',
  'img/icons/star.svg',
  'fonts/inter.woff2',
  'media/intro.mp4',
  'data/config.json',
  'README.md',
  'robots.txt',
  'Makefile',
  'misc/archive.zip',
  'Empty/',
  '../escape.txt',
  '.git/config',
);

test('summarizeListing: counts per kind of file, top-level entries with file counts, folders and skipped paths', () => {
  const { paths, skipped, ...summary } = summarizeListing(LISTING);
  assert.deepEqual(summary, {
    fileCount: 17,
    folderCount: 13,
    categories: [
      { key: 'pages', label: 'Trang & component', count: 4 },
      { key: 'styles', label: 'CSS', count: 2 },
      { key: 'scripts', label: 'JavaScript', count: 2 },
      { key: 'images', label: 'Ảnh', count: 2 },
      { key: 'fonts', label: 'Font', count: 1 },
      { key: 'media', label: 'Video & âm thanh', count: 1 },
      { key: 'data', label: 'Dữ liệu & cấu hình', count: 3 },
      { key: 'other', label: 'Khác', count: 2 },
    ],
    top: [
      { name: 'css', type: 'dir', files: 2 },
      { name: 'data', type: 'dir', files: 1 },
      { name: 'Empty', type: 'dir', files: 0 },
      { name: 'fonts', type: 'dir', files: 1 },
      { name: 'img', type: 'dir', files: 2 },
      { name: 'js', type: 'dir', files: 2 },
      { name: 'media', type: 'dir', files: 1 },
      { name: 'misc', type: 'dir', files: 1 },
      { name: 'pages', type: 'dir', files: 2 },
      { name: 'about.HTM', type: 'file', files: 1 },
      { name: 'index.html', type: 'file', files: 1 },
      { name: 'Makefile', type: 'file', files: 1 },
      { name: 'README.md', type: 'file', files: 1 },
      { name: 'robots.txt', type: 'file', files: 1 },
    ],
    dirs: ['Empty', 'pages/drafts'],
  });
  assert.deepEqual(paths, [
    'index.html',
    'about.HTM',
    'pages/home.vue',
    'pages/blog/post.vue',
    'css/site.css',
    'css/theme.scss',
    'js/app.js',
    'js/lib/util.ts',
    'img/Logo.PNG',
    'img/icons/star.svg',
    'fonts/inter.woff2',
    'media/intro.mp4',
    'data/config.json',
    'README.md',
    'robots.txt',
    'Makefile',
    'misc/archive.zip',
  ]);
  assert.deepEqual(
    skipped.map((entry) => entry.path),
    ['../escape.txt', '.git/config'],
  );
  assert.match(skipped[0].reason, /\.\./);
  assert.match(skipped[1].reason, /\.git/);
});

test('summarizeListing: only kinds that occur are listed, "other" last; a name that is also a folder is one dir entry', () => {
  assert.deepEqual(summarizeListing(items('x.bin', 'b.css')).categories, [
    { key: 'styles', label: 'CSS', count: 1 },
    { key: 'other', label: 'Khác', count: 1 },
  ]);
  const clash = summarizeListing(items('docs', 'docs/guide.md'));
  assert.deepEqual(clash.top, [{ name: 'docs', type: 'dir', files: 1 }]);
  assert.deepEqual(
    clash.skipped.map((entry) => entry.path),
    ['docs'],
  );
});

test('summarizeListing: an empty or malformed listing gives an empty summary', () => {
  const empty = { fileCount: 0, folderCount: 0, categories: [], top: [], paths: [], dirs: [], skipped: [] };
  for (const listing of [[], null, undefined, 'not a list', { data: [] }]) {
    assert.deepEqual(summarizeListing(listing), empty, JSON.stringify(listing));
  }
  const unnamed = summarizeListing([{}, { path: 5 }]);
  assert.equal(unnamed.fileCount, 0);
  assert.equal(unnamed.skipped.length, 2);
});

test('summarizeListing: the path list stops at 20 000 entries, the counts do not', () => {
  const big = Array.from({ length: 20_005 }, (_, i) => ({ path: `bulk/f${i}.txt` }));
  const summary = summarizeListing(big);
  assert.equal(summary.fileCount, 20_005);
  assert.equal(summary.paths.length, 20_000);
  assert.equal(summary.paths[0], 'bulk/f0.txt');
  assert.equal(summary.paths.at(-1), 'bulk/f19999.txt');
  assert.equal(summary.folderCount, 1);
  assert.deepEqual(summary.top, [{ name: 'bulk', type: 'dir', files: 20_005 }]);
  assert.deepEqual(summary.categories, [{ key: 'data', label: 'Dữ liệu & cấu hình', count: 20_005 }]);
});

// ---- selectionToInclude ----

test('selectionToInclude: picking every entry gives [] (no filter at all), and so does an empty project', () => {
  const { top } = summarizeListing(LISTING);
  const all = top.map((entry) => entry.name);
  assert.deepEqual(selectionToInclude(top, all), []);
  assert.deepEqual(selectionToInclude(top, [...all].reverse().concat('not-in-the-listing')), []);
  assert.equal(makeFilter(selectionToInclude(top, all), []), null);
  assert.deepEqual(selectionToInclude([], []), []);
});

test('selectionToInclude: every pick is anchored with a leading "/" ("/name" is a folder and all in it), in listing order', () => {
  const top = [
    { name: 'css', type: 'dir', files: 2 },
    { name: 'pages', type: 'dir', files: 3 },
    { name: 'index.html', type: 'file', files: 1 },
    { name: 'robots.txt', type: 'file', files: 1 },
  ];
  assert.deepEqual(selectionToInclude(top, ['index.html', 'pages']), ['/pages', '/index.html']);
  assert.deepEqual(selectionToInclude(top, ['robots.txt']), ['/robots.txt']);
  assert.deepEqual(selectionToInclude(top, ['css', 'pages', 'index.html']), ['/css', '/pages', '/index.html']);
});

test('selectionToInclude + makeFilter: a picked root file selects only itself, not a same-named file in a folder', () => {
  const listing = items('index.html', 'pages/index.html', 'pages/blog/index.html', 'css/index.html', 'css/site.css', 'robots.txt');
  const { top, paths } = summarizeListing(listing);
  const include = selectionToInclude(top, ['index.html', 'robots.txt']);
  assert.deepEqual(include, ['/index.html', '/robots.txt']);
  const filter = makeFilter(include, []);
  assert.deepEqual(paths.filter(filter), ['index.html', 'robots.txt']);
  assert.deepEqual(
    planEntries(listing, { filter }).files.map((f) => f.rel),
    ['index.html', 'robots.txt'],
  );
  // What the leading "/" prevents: a bare name matches at any depth.
  assert.deepEqual(paths.filter(makeFilter(['index.html'], [])), ['index.html', 'pages/index.html', 'pages/blog/index.html', 'css/index.html']);
});

test('selectionToInclude + makeFilter: a picked folder selects everything under it, nothing that only shares its name', () => {
  const listing = items('pages/a.html', 'pages/deep/er/b.html', 'pages/drafts/', 'pagesold/c.html', 'pages.html', 'blog/pages/d.html', 'index.html');
  const { top, paths } = summarizeListing(listing);
  const include = selectionToInclude(top, ['pages']);
  assert.deepEqual(include, ['/pages']);
  const filter = makeFilter(include, []);
  assert.deepEqual(paths.filter(filter), ['pages/a.html', 'pages/deep/er/b.html']);
  assert.deepEqual(planEntries(listing, { filter }).dirs, ['pages/drafts'], 'folders inside the pick are created too');

  const mixed = makeFilter(selectionToInclude(top, ['index.html', 'pages']), []);
  assert.deepEqual(paths.filter(mixed), ['pages/a.html', 'pages/deep/er/b.html', 'index.html']);
});

test('selectionToInclude: a pick that names no current entry does not turn into "everything"', () => {
  // e.g. the folder was renamed on the web after the preview, and the listing was fetched again
  const { top, paths } = summarizeListing(items('index.html', 'css/site.css', 'pages/a.html'));
  const gone = (err) => err instanceof UsageError && err.message === 'Các mục bạn chọn không còn trên web. Bấm “Xem project” để tải lại danh sách.';
  assert.throws(() => selectionToInclude(top, ['renamed-folder']), gone, '[] would mean no filter at all');
  assert.throws(() => selectionToInclude(top, ['renamed-folder', 'old.html']), gone);
  assert.throws(() => selectionToInclude([], ['css']), gone, 'the project has nothing left');
  // A pick that still names an entry keeps just the entries that are there.
  const include = selectionToInclude(top, ['renamed-folder', 'css']);
  assert.deepEqual(include, ['/css']);
  assert.deepEqual(paths.filter(makeFilter(include, [])), ['css/site.css']);
});

test(
  'selectionToInclude: a picked name is matched literally, not as a case-insensitive glob',
  {
    todo: 'known limitation (Linux/macOS only): picked names go through the case-insensitive glob matcher, so "v*" also picks v1/ and "Docs" also picks docs/',
  },
  () => {
    // Such names are valid on Linux and macOS (Windows refuses * and ?, and folds case anyway).
    const top = [
      { name: 'v*', type: 'dir', files: 1 },
      { name: 'v1', type: 'dir', files: 1 },
      { name: 'Docs', type: 'dir', files: 1 },
      { name: 'docs', type: 'dir', files: 1 },
      { name: 'a?.txt', type: 'file', files: 1 },
      { name: 'ab.txt', type: 'file', files: 1 },
    ];
    const pick = (name) => makeFilter(selectionToInclude(top, [name]), []);
    assert.equal(pick('v*')('v*/a.txt'), true);
    assert.equal(pick('v*')('v1/a.txt'), false);
    assert.equal(pick('a?.txt')('ab.txt'), false);
    assert.equal(pick('Docs')('docs/readme.md'), false);
  },
);

test('selectionToInclude: picking an empty top-level folder still creates that folder', () => {
  const listing = items('index.html', 'uploads/', 'drafts/', 'css/site.css');
  const { top } = summarizeListing(listing);
  assert.deepEqual(top.find((entry) => entry.name === 'uploads'), { name: 'uploads', type: 'dir', files: 0 });
  const include = selectionToInclude(top, ['uploads', 'index.html']);
  assert.deepEqual(include, ['/uploads', '/index.html']);
  const plan = planEntries(listing, { filter: makeFilter(include, []) });
  assert.deepEqual(
    plan.files.map((f) => f.rel),
    ['index.html'],
  );
  assert.deepEqual(plan.dirs, ['uploads'], 'the picked empty folder, not the other one');
});

test('selectionToInclude: a picked folder whose name ends in a space picks that folder, not the one without the space', () => {
  // globToRegExp trims a pattern, so "/docs " would turn into "/docs". A no-break space at the end
  // of a name is valid on every platform (Windows refuses only a plain space or a dot there).
  const listing = items('docs /a.html', 'docs/b.html', 'index.html');
  const { top, paths } = summarizeListing(listing);
  const include = selectionToInclude(top, ['docs ', 'index.html']);
  assert.deepEqual(include, ['/docs /**', '/index.html']);
  assert.deepEqual(paths.filter(makeFilter(include, [])), ['docs /a.html', 'index.html']);
  // A plain space at the end (a valid name on Linux and macOS) is kept the same way.
  const spaced = selectionToInclude(
    [
      { name: 'docs ', type: 'dir', files: 1 },
      { name: 'docs', type: 'dir', files: 1 },
    ],
    ['docs '],
  );
  assert.deepEqual(spaced, ['/docs /**']);
  assert.deepEqual(['docs /a.html', 'docs/b.html'].filter(makeFilter(spaced, [])), ['docs /a.html']);
});

// ---- recent clones ----

test('rememberRecent: newest first, one entry per folder, and the parent folder becomes the clone root', async (t) => {
  const home = isolate(t);
  const root = tmpDir(t);
  const [a, b, c] = ['a', 'b', 'c'].map((name) => path.join(root, name));
  await rememberRecent({ projectId: 1, name: 'A', domain: 'a.example.com', dir: a });
  await rememberRecent({ projectId: 2, name: 'B', domain: null, dir: b });
  await rememberRecent({ projectId: 3, dir: c });
  assert.deepEqual(await recentDirs(), [c, b, a]);

  await rememberRecent({ projectId: 1, name: 'A again', domain: 'a.example.com', dir: path.relative(process.cwd(), a) });
  assert.deepEqual(await recentDirs(), [a, c, b]);

  const prefs = readPrefs(home);
  assert.equal(prefs.cloneRoot, root);
  assert.equal(prefs.recent.length, 3);
  const [first, , last] = prefs.recent;
  assert.deepEqual({ ...first, at: isIso(first.at) }, { projectId: 1, name: 'A again', domain: 'a.example.com', dir: a, at: true });
  assert.deepEqual({ ...last, at: isIso(last.at) }, { projectId: 2, name: 'B', domain: null, dir: b, at: true });
  assert.equal(prefs.recent[1].name, null); // name and domain default to null
  assert.equal(prefs.recent[1].domain, null);
});

test('rememberRecent: keeps at most 12 folders, dropping the oldest', async (t) => {
  isolate(t);
  const root = tmpDir(t);
  const dirs = Array.from({ length: 14 }, (_, i) => path.join(root, `site-${i}`));
  for (const [i, dir] of dirs.entries()) await rememberRecent({ projectId: i + 1, name: `Site ${i}`, domain: null, dir });
  assert.deepEqual(await recentDirs(), dirs.slice(2).reverse());
});

test('rememberRecent/forgetRecent: on Windows the same folder in another letter case is one entry', { skip: process.platform !== 'win32' && 'Windows only' }, async (t) => {
  isolate(t);
  const root = tmpDir(t);
  const lower = path.join(root, 'my-site');
  const upper = path.join(root.toUpperCase(), 'MY-SITE');
  await rememberRecent({ projectId: 1, name: 'A', domain: null, dir: lower });
  await rememberRecent({ projectId: 1, name: 'A', domain: null, dir: upper });
  assert.deepEqual(await recentDirs(), [upper]);
  await forgetRecent(lower);
  assert.deepEqual(await listRecent(), []);
});

test('rememberRecent: on Linux, folders that differ only in case are different entries', { skip: process.platform !== 'linux' && 'case-sensitive file systems only' }, async (t) => {
  isolate(t);
  const root = tmpDir(t);
  await rememberRecent({ projectId: 1, name: 'A', domain: null, dir: path.join(root, 'site') });
  await rememberRecent({ projectId: 2, name: 'B', domain: null, dir: path.join(root, 'SITE') });
  assert.deepEqual(await recentDirs(), [path.join(root, 'SITE'), path.join(root, 'site')]);
});

test('rememberRecent: never throws; a broken config.json is replaced', async (t) => {
  const home = isolate(t);
  const root = tmpDir(t);
  fs.writeFileSync(path.join(home, 'config.json'), '{ not json');
  await rememberRecent({ projectId: 3, name: 'A', domain: null, dir: path.join(root, 'a') });
  assert.deepEqual(
    (await listRecent()).map((entry) => entry.projectId),
    [3],
  );

  const blocker = path.join(root, 'not-a-folder');
  fs.writeFileSync(blocker, 'x');
  process.env.NEWZEN_HOME = blocker; // the settings folder cannot be created
  await assert.doesNotReject(rememberRecent({ projectId: 4, name: null, domain: null, dir: path.join(root, 'b') }));
  assert.deepEqual(await listRecent(), []);
});

test('listRecent: exists tells whether the folder still holds the clone; its project.json wins over the saved details', async (t) => {
  const home = isolate(t);
  const root = tmpDir(t);
  const live = path.join(root, 'live');
  const gone = path.join(root, 'gone');
  const plain = path.join(root, 'plain');
  setupClone(live, { project: { projectId: 5, name: 'Fresh Name', domain: 'fresh.example.com', lastSyncAt: '2026-01-02T03:04:05.000Z' } });
  fs.mkdirSync(plain);
  writePrefs(home, {
    recent: [
      { projectId: 5, name: 'Old Name', domain: 'old.example.com', dir: live, at: '2025-01-01T00:00:00.000Z' },
      { projectId: 6, name: 'Gone', domain: null, dir: gone, at: '2025-02-02T00:00:00.000Z' },
      { projectId: 7, name: 'Plain', dir: plain },
    ],
  });
  assert.deepEqual(await listRecent(), [
    { projectId: 5, name: 'Fresh Name', domain: 'fresh.example.com', dir: live, at: '2026-01-02T03:04:05.000Z', exists: true },
    { projectId: 6, name: 'Gone', domain: null, dir: gone, at: '2025-02-02T00:00:00.000Z', exists: false },
    { projectId: 7, name: 'Plain', domain: null, dir: plain, at: null, exists: false },
  ]);
});

test('listRecent: malformed entries are skipped and names are made safe to show', async (t) => {
  const home = isolate(t);
  const dir = path.join(tmpDir(t), 'site');
  writePrefs(home, {
    recent: [null, 'just a string', { projectId: 1 }, { projectId: 2, dir: 42 }, { projectId: 3, dir, name: '   ', domain: 'evil\u001b[2J.example.com' }],
  });
  assert.deepEqual(await listRecent(), [{ projectId: 3, name: null, domain: 'evil\\u001b[2J.example.com', dir, at: null, exists: false }]);

  writePrefs(home, { recent: { not: 'a list' } });
  assert.deepEqual(await listRecent(), []);
  fs.rmSync(path.join(home, 'config.json'));
  assert.deepEqual(await listRecent(), []);
});

test('forgetRecent: drops only that folder and keeps the other settings', async (t) => {
  const home = isolate(t);
  const root = tmpDir(t);
  const [a, b] = ['a', 'b'].map((name) => path.join(root, name));
  await rememberRecent({ projectId: 1, name: 'A', domain: null, dir: a });
  await rememberRecent({ projectId: 2, name: 'B', domain: null, dir: b });
  writePrefs(home, { ...readPrefs(home), theme: 'dark' });

  await forgetRecent(path.relative(process.cwd(), a)); // any spelling that resolves to the folder
  assert.deepEqual(await recentDirs(), [b]);
  const prefs = readPrefs(home);
  assert.equal(prefs.theme, 'dark');
  assert.equal(prefs.cloneRoot, root);

  await forgetRecent(path.join(root, 'never-remembered'));
  assert.deepEqual(await recentDirs(), [b]);
});

test('rememberRecent/forgetRecent: a recent entry whose dir is not a string does not break them', async (t) => {
  const home = isolate(t);
  const root = tmpDir(t);
  const [dir, other] = ['site', 'other'].map((name) => path.join(root, name));
  // e.g. a hand-edited config.json
  const broken = [5, true, ['site'], { path: dir }].map((value, i) => ({ projectId: 10 + i, dir: value }));
  writePrefs(home, { recent: [...broken, { projectId: 1, name: 'Other', domain: null, dir: other }] });

  await rememberRecent({ projectId: 2, name: 'New', domain: null, dir });
  assert.deepEqual(await recentDirs(), [dir, other]);
  assert.deepEqual(
    readPrefs(home).recent.map((entry) => entry.dir),
    [dir, other],
    'the broken entries are dropped',
  );

  writePrefs(home, { ...readPrefs(home), recent: [...broken, ...readPrefs(home).recent] });
  await forgetRecent(dir);
  assert.deepEqual(await recentDirs(), [other]);
  assert.deepEqual(
    readPrefs(home).recent.map((entry) => entry.dir),
    [other],
  );
});

// ---- runClone / runPull against the mock API ----

test('runClone (git: false): downloads every file through the API and records the clone', async (t) => {
  const config = siteConfig();
  const server = await mockApi(t, config);
  const home = isolate(t, { server, token: 'test-token' });
  const work = tmpDir(t);
  const dir = path.join(work, 'site');
  const { api } = await connect();
  const project = await fetchProject(api, TARGET.projectId);
  const events = [];
  const outcome = await runClone({ api, target: TARGET, project, dir, git: false, showProgress: false, onEvent: (event) => events.push(event) });
  const { result } = outcome;

  assert.deepEqual([...result.added].sort(), SITE_FILES);
  assert.deepEqual(result.failed, []);
  assert.equal(result.aborted, false);
  assert.equal(result.unauthorized, null);
  assert.equal(outcome.git, null);
  assert.deepEqual(outcome.info, describeProject(project, TARGET));

  assert.equal(fs.readFileSync(path.join(dir, 'index.html'), 'utf8'), '<h1>Home</h1>');
  assert.equal(fs.readFileSync(path.join(dir, 'pages', 'index.html'), 'utf8'), '<h1>Pages</h1>');
  assert.equal(fs.readFileSync(path.join(dir, 'pages', 'blog', 'post.html'), 'utf8'), '<p>Post</p>');
  assert.deepEqual(fs.readFileSync(path.join(dir, 'img', 'logo.png')), makePng());
  assert.ok(fs.statSync(path.join(dir, 'empty')).isDirectory());
  assert.equal(fs.existsSync(path.join(dir, '.git')), false);

  const { lastSyncAt, ...saved } = readMeta(dir);
  assert.deepEqual(saved, outcome.meta);
  assert.deepEqual(outcome.meta, {
    projectId: 5,
    orgId: 12,
    name: 'Demo Site',
    code: null,
    domain: 'demo.example.com',
    sourceUrl: `${server.origin}/organization-12/projects/5/files`,
    appUrl: server.origin,
    apiUrl: server.origin,
    filters: { include: [], exclude: [] },
    git: false,
    clonedAt: outcome.meta.clonedAt,
    tool: `newzen-clone@${VERSION}`,
  });
  assert.ok(isIso(outcome.meta.clonedAt));
  assert.ok(isIso(lastSyncAt));
  assert.equal(readManifest(dir).complete, true);
  assert.ok(server.requests.every((r) => r.authorization === 'Bearer test-token'));

  assert.deepEqual(events[0], { type: 'start', total: 5, mode: 'clone', dryRun: false });
  const fileEvents = events.filter((event) => event.type === 'file');
  assert.deepEqual(fileEvents.map((event) => event.path).sort(), SITE_FILES);
  assert.ok(fileEvents.every((event) => event.status === 'added'));
  assert.equal(events.at(-1).type, 'done');

  assert.deepEqual(await listRecent(), [{ projectId: 5, name: 'Demo Site', domain: 'demo.example.com', dir, at: lastSyncAt, exists: true }]);
  assert.equal(readPrefs(home).cloneRoot, work);
  assert.equal((await inspectFolder(dir, 5)).state, 'clone');
});

test('runClone: sourceUrl is the dashboard URL given, else one built from the organization, else null', async (t) => {
  const config = { items: items('a.txt'), content: { 'a.txt': 'A' } };
  const server = await mockApi(t, config);
  isolate(t, { server, token: 'test-token' });
  const { api } = await connect();
  const root = tmpDir(t);
  const clone = (name, target, project) =>
    runClone({ api, target, project, dir: path.join(root, name), git: false, items: config.items, showProgress: false });

  const given = `${server.origin}/organization-3/projects/5/files`;
  assert.equal((await clone('a', { projectId: 5, orgId: 3, url: given }, null)).meta.sourceUrl, given);
  const fromOrg = await clone('b', TARGET, { organization_id: 8 });
  assert.equal(fromOrg.meta.sourceUrl, `${server.origin}/organization-8/projects/5/files`);
  assert.equal(fromOrg.meta.orgId, 8);
  const bare = await clone('c', TARGET, null);
  assert.equal(bare.meta.sourceUrl, null);
  assert.equal(bare.meta.orgId, null);
  assert.equal(bare.meta.name, null);
  assert.equal(bare.info.label, 'project #5');
  assert.equal(fs.readFileSync(path.join(root, 'c', 'a.txt'), 'utf8'), 'A');
});

test('runClone + runPull: a selection from the preview downloads only the picked entries and stays the default filter', async (t) => {
  const config = siteConfig();
  const server = await mockApi(t, config);
  isolate(t, { server, token: 'test-token' });
  const dir = path.join(tmpDir(t), 'site');
  const { api } = await connect();
  const listed = await api.listFiles(TARGET.projectId);
  const include = selectionToInclude(summarizeListing(listed).top, ['index.html', 'css']);
  assert.deepEqual(include, ['/css', '/index.html']);

  const clone = await runClone({ api, target: TARGET, project: config.view, dir, include, git: false, items: listed, showProgress: false });
  assert.deepEqual([...clone.result.added].sort(), ['css/site.css', 'index.html']);
  assert.equal(fs.existsSync(path.join(dir, 'pages')), false, 'pages/index.html is not the picked index.html');
  assert.equal(fs.existsSync(path.join(dir, 'img')), false);
  assert.equal(fs.existsSync(path.join(dir, 'empty')), false);
  assert.deepEqual(readMeta(dir).filters, { include: ['/css', '/index.html'], exclude: [] });
  assert.deepEqual(
    server.requestsFor(READ).map((r) => r.query.path_file).sort(),
    ['css/site.css', 'index.html'],
  );
  assert.equal(server.requestsFor(ASSET).length, 0);

  // The web changes; pulls keep to the saved selection.
  config.items.push({ path: 'css/print.css' });
  config.content['css/print.css'] = '@media print{}';
  config.content['pages/index.html'] = '<h1>Pages v2</h1>';
  const pull = await runPull({ api, dir, meta: readMeta(dir), showProgress: false });
  assert.deepEqual(pull.filters, { include: ['/css', '/index.html'], exclude: [] });
  assert.deepEqual(pull.result.added, ['css/print.css']);
  assert.deepEqual([...pull.result.unchanged].sort(), ['css/site.css', 'index.html']);
  assert.equal(fs.existsSync(path.join(dir, 'pages')), false);

  // Filters given to one pull apply to that pull only.
  const once = await runPull({ api, dir, meta: readMeta(dir), include: ['/pages/**'], showProgress: false });
  assert.deepEqual(once.filters, { include: ['/pages/**'], exclude: [] });
  assert.deepEqual([...once.result.added].sort(), ['pages/blog/post.html', 'pages/index.html']);
  assert.deepEqual(once.result.deleted, [], 'files outside this pull stay');
  assert.equal(fs.readFileSync(path.join(dir, 'css', 'print.css'), 'utf8'), '@media print{}');
  assert.deepEqual(readMeta(dir).filters, { include: ['/css', '/index.html'], exclude: [] });
});

test('runClone: a selection with an empty folder in it creates that folder', async (t) => {
  const config = siteConfig();
  const server = await mockApi(t, config);
  isolate(t, { server, token: 'test-token' });
  const dir = path.join(tmpDir(t), 'site');
  const { api } = await connect();
  const include = selectionToInclude(summarizeListing(config.items).top, ['empty', 'index.html']);
  assert.deepEqual(include, ['/empty', '/index.html']);

  const clone = await runClone({ api, target: TARGET, project: config.view, dir, include, git: false, items: config.items, showProgress: false });
  assert.deepEqual(clone.result.added, ['index.html']);
  assert.ok(fs.statSync(path.join(dir, 'empty')).isDirectory());
  assert.equal(fs.existsSync(path.join(dir, 'pages')), false);
  assert.equal(readManifest(dir).complete, true);
});

test('runPull (git: false): applies web edits, additions and deletions, keeps local edits, stamps lastSyncAt', async (t) => {
  const config = siteConfig();
  const server = await mockApi(t, config);
  isolate(t, { server, token: 'test-token' });
  const dir = path.join(tmpDir(t), 'site');
  const { api } = await connect();
  await runClone({ api, target: TARGET, project: config.view, dir, git: false, showProgress: false });
  await forgetRecent(dir);

  config.content['index.html'] = '<h1>Home v2</h1>';
  config.items = config.items.filter((item) => item.path !== 'css/site.css');
  config.items.push({ path: 'js/app.js' });
  config.content['js/app.js'] = 'console.log(1)';
  fs.writeFileSync(path.join(dir, 'pages', 'index.html'), '<h1>My edit</h1>');

  const meta = { ...readMeta(dir), lastSyncAt: '2000-01-01T00:00:00.000Z' };
  const { result, git, filters } = await runPull({ api, dir, meta, showProgress: false });
  assert.deepEqual(result.updated, ['index.html']);
  assert.deepEqual(result.added, ['js/app.js']);
  assert.deepEqual(result.deleted, ['css/site.css']);
  assert.deepEqual(result.keptLocal, ['pages/index.html']);
  assert.deepEqual(result.failed, []);
  assert.equal(git, null);
  assert.deepEqual(filters, { include: [], exclude: [] });

  assert.equal(fs.readFileSync(path.join(dir, 'index.html'), 'utf8'), '<h1>Home v2</h1>');
  assert.equal(fs.readFileSync(path.join(dir, 'js', 'app.js'), 'utf8'), 'console.log(1)');
  assert.equal(fs.existsSync(path.join(dir, 'css', 'site.css')), false);
  assert.equal(fs.readFileSync(path.join(dir, 'pages', 'index.html'), 'utf8'), '<h1>My edit</h1>');

  const { lastSyncAt, ...rest } = readMeta(dir);
  const { lastSyncAt: _old, ...expected } = meta;
  assert.deepEqual(rest, expected);
  assert.ok(isIso(lastSyncAt) && Date.parse(lastSyncAt) > Date.parse('2001-01-01'), lastSyncAt);
  assert.deepEqual(await recentDirs(), [dir]);
});

test('runPull: a dry run reports what would change and writes nothing, not even lastSyncAt or the recent list', async (t) => {
  const config = siteConfig();
  const server = await mockApi(t, config);
  isolate(t, { server, token: 'test-token' });
  const dir = path.join(tmpDir(t), 'site');
  const { api } = await connect();
  await runClone({ api, target: TARGET, project: config.view, dir, git: false, showProgress: false });
  await forgetRecent(dir);
  const projectJson = fs.readFileSync(metaFiles(dir).project, 'utf8');
  const manifestJson = fs.readFileSync(metaFiles(dir).manifest, 'utf8');

  config.content['index.html'] = '<h1>Home v2</h1>';
  const { result, git } = await runPull({ api, dir, meta: readMeta(dir), dryRun: true, commit: true, showProgress: false });
  assert.equal(result.dryRun, true);
  assert.deepEqual(result.updated, ['index.html']);
  assert.equal(git, null);
  assert.equal(fs.readFileSync(path.join(dir, 'index.html'), 'utf8'), '<h1>Home</h1>');
  assert.equal(fs.readFileSync(metaFiles(dir).project, 'utf8'), projectJson);
  assert.equal(fs.readFileSync(metaFiles(dir).manifest, 'utf8'), manifestJson);
  assert.deepEqual(await listRecent(), []);
});

test('runClone + runPull: a stopped clone is remembered, and the next pull finishes it', async (t) => {
  const config = siteConfig();
  const server = await mockApi(t, config);
  isolate(t, { server, token: 'test-token' });
  const dir = path.join(tmpDir(t), 'site');
  const { api } = await connect();
  const controller = new AbortController();
  const clone = await runClone({
    api,
    target: TARGET,
    project: config.view,
    dir,
    git: false,
    concurrency: 1,
    items: config.items,
    signal: controller.signal,
    onEvent: stopAfterFirstFile(controller),
    showProgress: false,
  });
  assert.equal(clone.result.aborted, true);
  assert.deepEqual(clone.result.added, ['index.html']);
  assert.equal(readManifest(dir).complete, false);
  assert.equal(fs.existsSync(path.join(dir, 'empty')), false);
  assert.deepEqual(
    (await listRecent()).map((entry) => [entry.dir, entry.exists]),
    [[dir, true]],
  );
  assert.equal((await inspectFolder(dir, 5)).state, 'clone', 'the folder is offered for a pull now');

  const pull = await runPull({ api, dir, meta: readMeta(dir), showProgress: false });
  assert.deepEqual(pull.result.unchanged, ['index.html']);
  assert.deepEqual(
    [...pull.result.added].sort(),
    SITE_FILES.filter((rel) => rel !== 'index.html'),
  );
  assert.equal(readManifest(dir).complete, true);
  assert.ok(fs.statSync(path.join(dir, 'empty')).isDirectory());
});

test('runClone + runPull: a login that expires mid-run is reported in the result, and the folder is not remembered', async (t) => {
  const config = { ...siteConfig(), requireAuth: true, token: 'right-token' };
  const server = await mockApi(t, config);
  isolate(t, { server, token: 'expired-token' });
  const dir = path.join(tmpDir(t), 'site');
  const { api } = await connect();

  const clone = await runClone({ api, target: TARGET, project: config.view, dir, git: false, items: config.items, showProgress: false });
  assert.equal(clone.result.unauthorized?.code, 'UNAUTHORIZED');
  assert.deepEqual(clone.result.added, []);
  assert.equal(clone.git, null);
  assert.deepEqual(await listRecent(), []);

  const pull = await runPull({ api, dir, meta: readMeta(dir), items: config.items, showProgress: false });
  assert.equal(pull.result.unauthorized?.code, 'UNAUTHORIZED');
  assert.equal(pull.git, null);
  assert.deepEqual(await listRecent(), []);
  assert.equal(server.requestsFor(SESSION).length, 0);
});

// ---- with git ----

test('runClone with git: the clone is committed without .newzen; runPull commits only what it changed, when asked', { skip: GIT_SKIP }, async (t) => {
  const config = siteConfig();
  const server = await mockApi(t, config);
  const home = isolate(t, { server, token: 'test-token' });
  isolateGit(t, home);
  const dir = path.join(tmpDir(t), 'site');
  const { api } = await connect();

  const clone = await runClone({ api, target: TARGET, project: config.view, dir, showProgress: false }); // git is on by default
  assert.equal(clone.git.ok, true, clone.git.reason);
  assert.equal(clone.git.committed, true);
  assert.match(clone.git.hash, /^[0-9a-f]{4,}$/);
  assert.equal(readMeta(dir).git, true);
  // Every downloaded file is committed; the tool's own folder is ignored, not committed.
  assert.deepEqual(gitLines(dir, 'status', '--porcelain', '--ignored'), ['!! .newzen/']);

  fs.writeFileSync(path.join(dir, 'mine.txt'), 'my own notes');
  config.content['index.html'] = '<h1>Home v2</h1>';
  const pull = await runPull({ api, dir, meta: readMeta(dir), commit: true, showProgress: false });
  assert.deepEqual(pull.result.updated, ['index.html']);
  assert.equal(pull.git?.committed, true, pull.git?.reason);
  assert.deepEqual(gitLines(dir, 'log', '--format=%s'), [
    'chore: pull NewZenSite project 5 (+0 ~1 -0)',
    'chore: clone NewZenSite project 5 (Demo Site)',
  ]);
  assert.deepEqual(gitLines(dir, 'status', '--porcelain'), ['?? mine.txt'], 'your own files are never committed');

  config.content['css/site.css'] = 'body{color:blue}';
  const quiet = await runPull({ api, dir, meta: readMeta(dir), showProgress: false });
  assert.deepEqual(quiet.result.updated, ['css/site.css']);
  assert.equal(quiet.git, null, 'without commit: true a pull leaves git alone');
});

test('runClone with git: inside another repository the git step is skipped and saved as git: false', { skip: GIT_SKIP }, async (t) => {
  const config = siteConfig();
  const server = await mockApi(t, config);
  const home = isolate(t, { server, token: 'test-token' });
  isolateGit(t, home);
  const work = tmpDir(t);
  assert.equal(gitRun(work, 'init', '-q').status, 0);
  const dir = path.join(work, 'site');
  const { api } = await connect();

  const clone = await runClone({ api, target: TARGET, project: config.view, dir, items: config.items, showProgress: false });
  assert.equal(clone.git.ok, false);
  assert.match(clone.git.reason, /repo khác/);
  assert.equal(clone.meta.git, false);
  assert.equal(readMeta(dir).git, false);
  assert.deepEqual([...clone.result.added].sort(), SITE_FILES);
  assert.equal(fs.existsSync(path.join(dir, '.git')), false);
  assert.notEqual(gitRun(work, 'rev-parse', '--verify', '-q', 'HEAD').status, 0, 'nothing was committed to the outer repository');
});

/** A clone with git that stops after its first file: the repository is there, its first commit is not. */
async function interruptedGitClone(api, config, dir) {
  const controller = new AbortController();
  const clone = await runClone({
    api,
    target: TARGET,
    project: config.view,
    dir,
    concurrency: 1,
    items: config.items,
    signal: controller.signal,
    onEvent: stopAfterFirstFile(controller),
    showProgress: false,
  });
  assert.equal(clone.result.aborted, true);
  assert.deepEqual(clone.result.added, ['index.html']);
  assert.deepEqual(clone.git, { ok: true, created: true }); // the repository exists, the first commit does not
  assert.notEqual(gitRun(dir, 'rev-parse', '--verify', '-q', 'HEAD').status, 0);
}

test('runPull with git: after an interrupted clone, the next pull makes the clone commit', { skip: GIT_SKIP }, async (t) => {
  const config = siteConfig();
  const server = await mockApi(t, config);
  const home = isolate(t, { server, token: 'test-token' });
  isolateGit(t, home);
  const work = tmpDir(t);
  const { api } = await connect();

  // The same with commit: true ("Tải tiếp" in the UI) and without it (newzen pull without --commit).
  for (const commit of [false, true]) {
    const dir = path.join(work, `site-commit-${commit}`);
    await interruptedGitClone(api, config, dir);

    // "The clone stopped before its first commit: finish what it started." (service.mjs, runPull)
    const pull = await runPull({ api, dir, meta: readMeta(dir), commit, showProgress: false });
    assert.deepEqual(pull.result.failed, []);
    assert.deepEqual(pull.result.unchanged, ['index.html']);
    assert.equal(pull.git?.committed, true, `the pull should make the clone commit (commit: ${commit})`);
    assert.equal(pull.git.hash, gitLines(dir, 'rev-parse', '--short', 'HEAD')[0]);
    assert.deepEqual(gitLines(dir, 'log', '--format=%s'), ['chore: clone NewZenSite project 5 (Demo Site)'], 'the clone commit, not a pull commit');
    assert.deepEqual(gitLines(dir, 'ls-files').sort(), SITE_FILES, 'with the file the clone got before it stopped');
    assert.deepEqual(gitLines(dir, 'status', '--porcelain'), [], 'every downloaded file is committed');
  }
});

test('runPull with git: after an interrupted clone, a pull with failed files still makes the clone commit, as runClone does', { skip: GIT_SKIP }, async (t) => {
  const config = siteConfig();
  const server = await mockApi(t, config);
  const home = isolate(t, { server, token: 'test-token' });
  isolateGit(t, home);
  const work = tmpDir(t);
  const { api } = await connect();
  const css = config.content['css/site.css'];
  delete config.content['css/site.css']; // the web cannot send this file for now
  const withoutCss = SITE_FILES.filter((rel) => rel !== 'css/site.css');

  // runClone commits what it got when its download ends, failed files or not.
  const cloneDir = path.join(work, 'cloned');
  const clone = await runClone({ api, target: TARGET, project: config.view, dir: cloneDir, items: config.items, showProgress: false });
  assert.deepEqual(clone.result.failed.map((f) => f.path), ['css/site.css']);
  assert.equal(clone.git?.committed, true, clone.git?.reason);
  assert.deepEqual(gitLines(cloneDir, 'ls-files').sort(), withoutCss);

  // A clone that stopped and is finished by a pull gets the same commit.
  const dir = path.join(work, 'resumed');
  await interruptedGitClone(api, config, dir);
  const partial = await runPull({ api, dir, meta: readMeta(dir), commit: true, showProgress: false });
  assert.deepEqual(
    partial.result.failed.map((f) => f.path),
    ['css/site.css'],
  );
  assert.equal(readManifest(dir).complete, false);
  assert.equal(partial.git?.committed, true, partial.git?.reason);
  assert.deepEqual(gitLines(dir, 'log', '--format=%s'), ['chore: clone NewZenSite project 5 (Demo Site)'], 'the clone commit, not a pull commit');
  assert.deepEqual(gitLines(dir, 'ls-files').sort(), withoutCss);
  assert.deepEqual(gitLines(dir, 'status', '--porcelain'), [], 'every downloaded file is committed');

  // From then on a pull commits only what it changed: here the file that failed before.
  config.content['css/site.css'] = css;
  const rest = await runPull({ api, dir, meta: readMeta(dir), commit: true, showProgress: false });
  assert.deepEqual(rest.result.added, ['css/site.css']);
  assert.equal(rest.git?.committed, true, rest.git?.reason);
  assert.deepEqual(gitLines(dir, 'log', '--format=%s'), ['chore: pull NewZenSite project 5 (+1 ~0 -0)', 'chore: clone NewZenSite project 5 (Demo Site)']);
  assert.deepEqual(gitLines(dir, 'ls-files').sort(), SITE_FILES);
  assert.deepEqual(gitLines(dir, 'status', '--porcelain'), []);
});

test('runPull with git: after an interrupted clone, a dry run or a stopped pull does not make the clone commit', { skip: GIT_SKIP }, async (t) => {
  const config = siteConfig();
  const server = await mockApi(t, config);
  const home = isolate(t, { server, token: 'test-token' });
  isolateGit(t, home);
  const dir = path.join(tmpDir(t), 'site');
  const { api } = await connect();
  await interruptedGitClone(api, config, dir);
  const noCommit = () => gitRun(dir, 'rev-parse', '--verify', '-q', 'HEAD').status !== 0;

  const dry = await runPull({ api, dir, meta: readMeta(dir), dryRun: true, commit: true, showProgress: false });
  assert.equal(dry.git, null);
  assert.ok(noCommit(), 'a dry run commits nothing');

  const controller = new AbortController();
  controller.abort();
  const stopped = await runPull({ api, dir, meta: readMeta(dir), items: config.items, signal: controller.signal, commit: true, showProgress: false });
  assert.equal(stopped.result.aborted, true);
  assert.equal(stopped.git, null);
  assert.ok(noCommit(), 'a stopped pull commits nothing');
});
