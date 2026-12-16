// The web UI server (src/server.mjs) over real HTTP on 127.0.0.1: its request guards, the static
// files it serves and its JSON API (state, preview, folders, login, jobs, SSE), against the mock
// NewZenSite API. NEWZEN_HOME is always a temp folder and nothing here opens a window or a browser.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { createUiServer } from '../src/server.mjs';
import { browserCandidates } from '../src/browser-login.mjs';
import { VERSION } from '../src/config.mjs';
import { log } from '../src/ui.mjs';
import { saveAuth } from '../src/auth.mjs';
import { hasGit } from '../src/git.mjs';
import { fingerprint } from '../src/sync.mjs';
import { selectionToInclude, summarizeListing } from '../src/service.mjs';
import { createApi, jsonSpec, errorEnvelope } from './helpers/mock-api.mjs';
import { browserlessEnv, setEnvFor } from './helpers/browsers.mjs';
import { PROJECT_ROOT, makeJwt, makePng, rmrf, setupClone } from './helpers/util.mjs';

const ME = '/api/v1/web_portal/user/site/me';
const VIEW = '/api/v1/web_portal/project/site/view';
const LIST = '/api/v1/web_portal/project/project-path';
const READ = '/api/v1/web_portal/project/project-path/read-file';
const SESSION = '/api/auth/session';

const FAR_EXP = Date.UTC(2099, 0, 1) / 1000;
const PAST_EXP = Date.UTC(2020, 0, 1) / 1000;
const FAR_ISO = '2099-01-01T00:00:00.000Z';
/** The saved browser session an expired saved login is renewed from (the mock answers any session-token cookie). */
const BROWSER_COOKIES = [{ name: '__Secure-next-auth.session-token', value: 'browser-cookie' }];
/** The page's own wording (src/server.mjs), where the core's messages name no command. */
const BUSY = 'Đang có một lượt tải chạy. Chờ xong hoặc huỷ nó trước.';
const LOGIN_EXPIRED = 'Phiên đăng nhập đã hết hạn. Kết nối lại tài khoản rồi bấm “Tải tiếp”.';
/** The same for a preview (dry run), which the page offers again under “Xem trước lại”. */
const LOGIN_EXPIRED_DRY_RUN = 'Phiên đăng nhập đã hết hạn. Kết nối lại tài khoản rồi bấm “Xem trước lại”.';
const MASS_DELETE_ADVICE = 'Nếu đúng là web đã xoá chúng: bấm “Xem project”, mở “Tuỳ chọn nâng cao”, đánh dấu “Cho phép xoá hàng loạt…”, rồi bấm “Cập nhật”.';
/** What displayName() makes of the mock's /me answer below. */
const ACCOUNT = 'Minh Nguyen (minh)';
const GIT = hasGit();

const ENV_KEYS = ['NEWZEN_HOME', 'NEWZEN_API_URL', 'NEWZEN_APP_URL', 'NEWZEN_TOKEN'];
const originalEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
let fallbackHome = null;

function applyEnv(vars) {
  for (const [key, value] of Object.entries(vars)) {
    if (value == null) delete process.env[key];
    else process.env[key] = value;
  }
}

before(() => {
  // Between tests the tool sees a throwaway home and an API address nothing listens on,
  // never the real ~/.newzen-clone or api.newzensite.com.
  fallbackHome = fs.mkdtempSync(path.join(os.tmpdir(), 'newzen-ui-fallback-'));
  applyEnv({ NEWZEN_HOME: fallbackHome, NEWZEN_API_URL: 'http://127.0.0.1:9', NEWZEN_APP_URL: 'http://127.0.0.1:9', NEWZEN_TOKEN: null });
});

after(() => {
  applyEnv(originalEnv);
  rmrf(fallbackHome);
});

function projectConfig(extra = {}) {
  return {
    items: [{ path: 'index.html' }, { path: 'css/site.css' }, { path: 'img/logo.png' }, { path: 'empty/' }],
    content: { 'index.html': '<h1>Home</h1>', 'css/site.css': 'body{color:red}' },
    asset: { 'img/logo.png': { body: makePng(), contentType: 'image/png' } },
    view: { name: 'Demo Site', slug: 'demo-site', code: 'DS', domain: 'demo.example', organization: { id: 12 } },
    me: { username: 'minh', email: 'minh@example.com', user_profile: { firstname: 'Minh', lastname: 'Nguyen' } },
    ...extra,
  };
}

/** The text of the dashboard's /api/auth/session page, as a user copies it. */
const sessionText = (token) => JSON.stringify({ user: { name: 'Clip User', email: 'clip@example.com', token }, expires: FAR_ISO }, null, 2);

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const sorted = (list) => [...list].sort();

/** fetch() against one UI server, with its session key. Every POST carries a JSON body. */
function clientFor(port, key) {
  const send = async (method, pathname, body) => {
    const init = { method, headers: { 'x-newzen-key': key } };
    if (method === 'POST') {
      init.headers['content-type'] = 'application/json';
      init.body = JSON.stringify(body ?? {});
    }
    const res = await fetch(`http://127.0.0.1:${port}${pathname}`, init);
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {}
    return { status: res.status, headers: res.headers, json, text };
  };
  return {
    get: (pathname) => send('GET', pathname),
    post: (pathname, body) => send('POST', pathname, body),
    async state() {
      const res = await send('GET', '/api/state');
      assert.equal(res.status, 200, res.text);
      return res.json;
    },
  };
}

/** One request with full control over method, path and headers (fetch sets its own Host). */
function raw(port, { method = 'GET', path: target = '/', headers = {}, body } = {}) {
  const head = { ...headers };
  if (body != null) head['content-length'] = Buffer.byteLength(body);
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: target, headers: head, agent: false }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('error', reject);
      res.on('end', () => {
        const bytes = Buffer.concat(chunks);
        let json = null;
        try {
          json = JSON.parse(bytes.toString('utf8'));
        } catch {}
        resolve({ status: res.statusCode, headers: res.headers, body: bytes, text: bytes.toString('utf8'), json });
      });
    });
    req.on('error', reject);
    req.end(body);
  });
}

async function within(promise, ms, what) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${ms} ms waiting for ${what}`)), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Polls `check` until it returns something truthy. The deadline only ends a test that would hang:
 * a passing run never reaches it, so it is generous, for CI runners that are slow and run the test
 * files side by side (a clone that commits to git took more than 5 s there).
 */
async function waitFor(check, { timeoutMs = 20_000, what = 'a condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await delay(15);
  }
}

/** Polls GET /api/state until the job (the one with `id`, when given) is no longer running. */
function waitForJob(ctx, id = null) {
  return waitFor(
    async () => {
      const { job } = await ctx.state();
      return job && (!id || job.id === id) && job.status !== 'running' ? job : null;
    },
    { what: 'the job to finish' },
  );
}

async function runJob(ctx, body) {
  const started = await ctx.post('/api/jobs', body);
  assert.equal(started.status, 200, started.text);
  assert.equal(started.json.status, 'running');
  return waitForJob(ctx, started.json.id);
}

/**
 * Holds the mock's answers to `pathname` (the requests `match` picks) until release(), so a request
 * stays open for as long as a test needs it to. Requests still held when the mock closes go away with it.
 */
function holdRequests(mock, pathname, match = () => true) {
  const held = [];
  let open = false;
  const [answer] = mock.server.listeners('request');
  mock.server.removeAllListeners('request');
  mock.server.on('request', (req, res) => {
    if (!open && new URL(req.url, mock.origin).pathname === pathname && match(req)) held.push(() => answer(req, res));
    else answer(req, res);
  });
  return {
    get count() {
      return held.length;
    },
    release() {
      open = true;
      for (const run of held.splice(0)) run();
    },
  };
}

/** Holds the mock's read-file answers until release(), so a download stays running for as long as a test needs it to. */
function holdReads(mock) {
  return holdRequests(mock, READ);
}

/** The unhandled promise rejections that happen while the test runs: each one would end `newzen ui`. */
function trackUnhandledRejections(t) {
  const seen = [];
  const onRejection = (reason) => seen.push(reason);
  process.on('unhandledRejection', onRejection);
  t.after(() => process.off('unhandledRejection', onRejection));
  return seen;
}

/** Makes the saved login unreadable: from then on no state can be built (GET /api/state answers 500). */
const damageAuthFile = (file) => fs.writeFileSync(file, '{ "token": ');

/** Counts, for the rest of the test, the state pushes that fail: the server logs each one at debug level. */
function countFailedPushes(t) {
  const failed = { count: 0 };
  const { debug } = log;
  log.debug = (...args) => {
    if (args[0] === 'state push:') failed.count += 1;
    debug(...args);
  };
  t.after(() => {
    log.debug = debug;
  });
  return failed;
}

/**
 * Two POST /api/jobs with `first` held by `gate` (on its way to creating the job) when `second` is
 * sent. Resolves with both answers once the second is answered or is held as well, and the gate opens.
 */
async function startTwice(ctx, gate, first, second) {
  const one = ctx.post('/api/jobs', first);
  await waitFor(() => gate.count >= 1, { what: 'the first start to be held' });
  let answered = false;
  const two = ctx.post('/api/jobs', second).finally(() => (answered = true));
  // Refused at once; a start that got past the check would be held on the same request.
  await waitFor(() => answered || gate.count >= 2, { what: 'the second start to be answered' });
  gate.release();
  return Promise.all([one, two]);
}

/**
 * Opens /api/events. next() resolves with the next named event as { event, data }; like waitFor's,
 * its deadline only ends a test that would hang.
 */
async function openEvents(port, key) {
  const controller = new AbortController();
  const res = await fetch(`http://127.0.0.1:${port}/api/events`, { headers: { 'x-newzen-key': key }, signal: controller.signal });
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const stream = {
    res,
    retry: null,
    close: () => controller.abort(),
    async next(timeoutMs = 15_000) {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        const end = buffer.indexOf('\n\n');
        if (end >= 0) {
          const block = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          let event = null;
          let data = '';
          for (const line of block.split('\n')) {
            if (line.startsWith('event: ')) event = line.slice(7);
            else if (line.startsWith('data: ')) data += line.slice(6);
            else if (line.startsWith('retry: ')) stream.retry = Number(line.slice(7));
          }
          if (event) return { event, data: data ? JSON.parse(data) : undefined };
          continue;
        }
        const { done, value } = await within(reader.read(), Math.max(1, deadline - Date.now()), 'a server-sent event');
        if (done) return null;
        buffer += decoder.decode(value, { stream: true });
      }
    },
  };
  return stream;
}

/**
 * Runs `attempt(limitMs)` with each time limit of the server under test in turn, until it returns
 * true. It returns false when a step it had to take before the limit ran out came later than that:
 * that proves nothing either way, and a busy machine can be that slow. The first limit keeps a
 * passing run fast; the longer ones keep a slow machine from failing the test.
 */
async function withLimits(limits, attempt) {
  for (const limitMs of limits) {
    if (await attempt(limitMs)) return;
  }
  assert.fail(`every try came too late to tell, the last one with ${limits[limits.length - 1]} ms`);
}

/**
 * Opens a window (the event stream) and reads its first event, for a test that needs the window
 * open before `limitMs` has passed since `since`. Resolves with { events, first }, or with null when
 * that came too late to tell (the window is closed again then).
 */
async function connectBefore(port, key, since, limitMs) {
  const late = () => Date.now() - since >= limitMs;
  let events = null;
  try {
    events = await openEvents(port, key);
    const first = await events.next();
    if (!late()) return { events, first };
  } catch (err) {
    if (!late()) throw err;
  }
  events?.close();
  return null;
}

/**
 * A mock API, a temp NEWZEN_HOME (whose prefs send new clones to `root`) and a UI server on
 * 127.0.0.1:0. `start()` adds more UI servers on the same setup. One cleanup closes the servers
 * (close() waits for a cancelled job), then the mock, restores the environment and removes the files.
 */
async function setup(t, { config = projectConfig(), token = 'test-token', options = {} } = {}) {
  const dirs = [];
  const servers = [];
  const savedEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
  const scratch = (prefix = 'newzen-ui-') => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    dirs.push(dir);
    return dir;
  };
  const mock = await createApi(config);
  t.after(async () => {
    for (const ui of servers) await ui.close('test finished');
    await mock.close();
    applyEnv(savedEnv);
    for (const dir of dirs) rmrf(dir);
  });
  const home = scratch('newzen-ui-home-');
  const root = scratch('newzen-ui-root-');
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ cloneRoot: root }));
  applyEnv({ NEWZEN_HOME: home, NEWZEN_API_URL: mock.origin, NEWZEN_APP_URL: mock.origin, NEWZEN_TOKEN: token });

  const start = async (opts = {}) => {
    const ui = createUiServer({ idleShutdownMs: 0, ...opts });
    servers.push(ui);
    const port = await ui.listen(0, '127.0.0.1');
    return { ui, port, ...clientFor(port, ui.key) };
  };
  return { ...(await start(options)), start, mock, config, home, root, scratch };
}

// ---------- request guards ----------

test('security: a Host other than 127.0.0.1 or localhost on this port gets 421', async (t) => {
  const { port, ui } = await setup(t, { token: null });
  for (const host of ['evil.example', `evil.example:${port}`, `127.0.0.1:${port + 1}`, '127.0.0.1', `localhost.evil.example:${port}`]) {
    for (const target of ['/', '/api/ping']) {
      const res = await raw(port, { path: target, headers: { host, 'x-newzen-key': ui.key } });
      assert.equal(res.status, 421, `${host} ${target}`);
      assert.equal(res.text, 'Misdirected request');
    }
  }
  for (const host of [`127.0.0.1:${port}`, `localhost:${port}`, `LOCALHOST:${port}`]) {
    const res = await raw(port, { path: '/api/ping', headers: { host, 'x-newzen-key': ui.key } });
    assert.equal(res.status, 200, host);
    assert.deepEqual(res.json, { ok: true, version: VERSION });
  }
});

test('security: API calls need the session key (403 KEY); the page itself does not', async (t) => {
  const { port, ui, home } = await setup(t, { token: null });
  const authFile = path.join(home, 'auth.json');
  await saveAuth({ method: 'paste', token: 'saved-token', cookies: [] }, authFile);
  const sameLength = ui.key.replace(/^./, (ch) => (ch === 'A' ? 'B' : 'A'));
  const keys = [undefined, '', 'nope', sameLength, `${ui.key}x`];
  for (const key of keys) {
    for (const [method, target] of [['GET', '/api/state'], ['GET', '/api/events'], ['POST', '/api/logout']]) {
      const headers = { 'content-type': 'application/json' };
      if (key !== undefined) headers['x-newzen-key'] = key;
      const res = await raw(port, { method, path: target, headers, body: method === 'POST' ? '{}' : undefined });
      assert.equal(res.status, 403, `${method} ${target} with key ${JSON.stringify(key)}`);
      assert.equal(res.json.code, 'KEY');
      assert.equal(res.headers['x-content-type-options'], 'nosniff');
      assert.equal(res.headers['cache-control'], 'no-store');
    }
  }
  assert.ok(fs.existsSync(authFile), 'a refused logout leaves the saved login alone');
  // The key in the page address (?k=) is not accepted in place of the header.
  assert.equal((await raw(port, { path: `/api/ping?k=${ui.key}` })).status, 403);
  assert.equal((await raw(port, { path: '/' })).status, 200);
  const ok = await raw(port, { path: '/api/ping', headers: { 'x-newzen-key': ui.key } });
  assert.equal(ok.status, 200);
});

test('security: a foreign Origin or a cross-site fetch is refused even with the right key', async (t) => {
  const { port, ui } = await setup(t, { token: null });
  const ping = (headers) => raw(port, { path: '/api/ping', headers: { 'x-newzen-key': ui.key, ...headers } });
  for (const origin of ['http://evil.example', 'null', `http://127.0.0.1:${port + 1}`, `https://127.0.0.1:${port}`, `http://localhost.evil.example:${port}`]) {
    const res = await ping({ origin });
    assert.equal(res.status, 403, origin);
    assert.equal(res.json.code, 'KEY');
  }
  for (const site of ['cross-site', 'same-site']) {
    const res = await ping({ 'sec-fetch-site': site });
    assert.equal(res.status, 403, site);
    assert.equal(res.json.code, 'KEY');
  }
  for (const headers of [
    { origin: `http://127.0.0.1:${port}` },
    { origin: `http://localhost:${port}` },
    { 'sec-fetch-site': 'same-origin' },
    { 'sec-fetch-site': 'none' },
    { origin: `http://127.0.0.1:${port}`, 'sec-fetch-site': 'same-origin' },
  ]) {
    assert.equal((await ping(headers)).status, 200, JSON.stringify(headers));
  }
});

test('security: POST bodies must be JSON (415), at most 1 MB (413) and well-formed (400)', async (t) => {
  const { port, ui } = await setup(t, { token: null });
  const check = (body, contentType) =>
    raw(port, {
      method: 'POST',
      path: '/api/folder/check',
      headers: { 'x-newzen-key': ui.key, ...(contentType ? { 'content-type': contentType } : {}) },
      body,
    });
  for (const type of [null, 'text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x', 'application/jsonp']) {
    const res = await check('{"dir":"x"}', type);
    assert.equal(res.status, 415, String(type));
    assert.match(res.json.error, /Content-Type: application\/json/);
  }
  for (const type of ['application/json', 'application/json; charset=utf-8', 'Application/JSON']) {
    const res = await check('{"dir":"relative/dir"}', type);
    assert.equal(res.status, 200, type);
    assert.deepEqual(res.json, { state: 'invalid', dir: 'relative/dir' });
  }

  const LIMIT = 1024 * 1024;
  const sized = (size) => {
    const head = '{"dir":"","pad":"';
    const tail = '"}';
    return `${head}${'x'.repeat(size - head.length - tail.length)}${tail}`;
  };
  const atLimit = await check(sized(LIMIT), 'application/json');
  assert.equal(atLimit.status, 200, 'exactly 1 MB is still accepted');
  assert.deepEqual(atLimit.json, { state: 'invalid', dir: '' });
  const over = await check(sized(LIMIT + 1), 'application/json');
  assert.equal(over.status, 413);
  assert.match(over.json.error, /quá lớn/);

  const broken = await check('{"dir":', 'application/json');
  assert.equal(broken.status, 400);
  assert.match(broken.json.error, /JSON không hợp lệ/);
  // An empty body, or JSON that is not an object, reads as {}.
  for (const body of ['', '[1,2]', 'null', '"text"', '42']) {
    const res = await check(body, 'application/json');
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.deepEqual(res.json, { state: 'invalid', dir: '' });
  }
});

test('security: unknown API routes and wrong methods get 404', async (t) => {
  const { port, ui } = await setup(t, { token: null });
  for (const [method, target] of [
    ['GET', '/api/nope'],
    ['GET', '/api/'],
    ['GET', '/api/ping/'],
    ['GET', '/api/jobs'],
    ['PUT', '/api/jobs'],
    ['POST', '/api/state'],
    ['POST', '/api/events'],
    ['DELETE', '/api/ping'],
  ]) {
    const hasBody = method !== 'GET';
    const res = await raw(port, {
      method,
      path: target,
      headers: { 'x-newzen-key': ui.key, ...(hasBody ? { 'content-type': 'application/json' } : {}) },
      body: hasBody ? '{}' : undefined,
    });
    assert.equal(res.status, 404, `${method} ${target}`);
    assert.match(res.json.error, /Không có API này/);
  }
});

test('static: serves only the whitelisted UI files, with nosniff everywhere and a CSP on the HTML', async (t) => {
  const { port } = await setup(t, { token: null });
  const uiFile = (name) => fs.readFileSync(path.join(PROJECT_ROOT, 'ui', name));
  for (const [target, file, type] of [
    ['/', 'index.html', 'text/html; charset=utf-8'],
    ['/index.html', 'index.html', 'text/html; charset=utf-8'],
    ['/app.js', 'app.js', 'text/javascript; charset=utf-8'],
    ['/app.css', 'app.css', 'text/css; charset=utf-8'],
    ['/favicon.svg', 'favicon.svg', 'image/svg+xml'],
  ]) {
    const res = await raw(port, { path: target });
    assert.equal(res.status, 200, target);
    assert.equal(res.headers['content-type'], type, target);
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
    assert.equal(res.headers['x-frame-options'], 'DENY');
    assert.equal(res.headers['referrer-policy'], 'no-referrer');
    assert.ok(res.body.equals(uiFile(file)), `${target} serves ui/${file}`);
    const csp = res.headers['content-security-policy'];
    if (type.startsWith('text/html')) {
      for (const rule of ["default-src 'none'", "script-src 'self'", "connect-src 'self'", "frame-ancestors 'none'", "form-action 'none'"]) {
        assert.ok(csp.split('; ').includes(rule), `CSP has ${rule}`);
      }
    } else {
      assert.equal(csp, undefined, `${target} needs no CSP`);
    }
  }
  assert.equal((await raw(port, { path: '/app.js?v=2' })).status, 200, 'a query string does not matter');

  const head = await raw(port, { method: 'HEAD', path: '/' });
  assert.equal(head.status, 200);
  assert.equal(head.headers['content-type'], 'text/html; charset=utf-8');
  assert.equal(head.body.length, 0);

  for (const target of [
    '/../package.json',
    '/%2e%2e/package.json',
    '/..%2fpackage.json',
    '/package.json',
    '/README.md',
    '/src/server.mjs',
    '/bin/newzen.mjs',
    '/ui/index.html',
    '/.git/config',
    '/app.js/',
    '/APP.JS',
    '/index.htm',
    '/favicon.ico',
    '/api',
  ]) {
    const res = await raw(port, { path: target });
    assert.equal(res.status, 404, target);
    assert.equal(res.text, 'Not found');
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
  }
  const posted = await raw(port, { method: 'POST', path: '/', headers: { 'content-type': 'application/json' }, body: '{}' });
  assert.equal(posted.status, 404, 'only GET and HEAD reach the static files');
  assert.equal((await raw(port, { path: '//' })).status, 400, 'a target that is not a URL path');
});

// ---------- state ----------

test('state: logged out, with the defaults the page needs', async (t) => {
  const ctx = await setup(t, { token: null });
  const state = await ctx.state();
  assert.deepEqual(state.auth, { loggedIn: false });
  assert.deepEqual(state.login, { mode: null, message: null, error: null, startedAt: null });
  assert.equal(state.job, null);
  assert.deepEqual(state.recent, []);
  assert.equal(state.version, VERSION);
  assert.equal(state.desktop, false);
  assert.equal(state.platform, process.platform);
  assert.equal(state.sep, path.sep);
  assert.equal(state.appUrl, ctx.mock.origin);
  assert.equal(state.cloneRoot, ctx.root);
  assert.equal(typeof state.git, 'boolean');
  assert.equal(ctx.mock.requestsFor(ME).length, 0, 'without a token the API is not asked');
});

test('state: a saved login shows the account, its expiry and source "saved"; desktop mirrors the option', async (t) => {
  const ctx = await setup(t, { token: null, options: { desktop: true } });
  const token = makeJwt({ sub: '7', exp: FAR_EXP });
  await saveAuth({ method: 'paste', token, cookies: [] }, path.join(ctx.home, 'auth.json'));
  const state = await ctx.state();
  assert.equal(state.desktop, true);
  assert.deepEqual(state.auth, { loggedIn: true, name: ACCOUNT, initials: 'MN', expiresAt: FAR_ISO, source: 'saved' });
  const asked = ctx.mock.requestsFor(ME);
  assert.equal(asked.length, 1);
  assert.equal(asked[0].authorization, `Bearer ${token}`);
  await ctx.state();
  assert.equal(ctx.mock.requestsFor(ME).length, 1, 'the account check is cached between calls');
});

test('state: NEWZEN_TOKEN and the flagToken option are reported as the login source', async (t) => {
  const ctx = await setup(t, { token: 'env-token' });
  const fromEnv = await ctx.state();
  assert.equal(fromEnv.auth.loggedIn, true);
  assert.equal(fromEnv.auth.name, ACCOUNT);
  assert.equal(fromEnv.auth.source, 'NEWZEN_TOKEN');
  assert.equal(fromEnv.auth.expiresAt, null, 'an opaque token has no known expiry');
  const flagged = await ctx.start({ flagToken: 'flag-token' });
  const fromFlag = await flagged.state();
  assert.equal(fromFlag.auth.loggedIn, true);
  assert.equal(fromFlag.auth.source, '--token');
  assert.deepEqual(
    ctx.mock.requestsFor(ME).map((req) => req.authorization),
    ['Bearer env-token', 'Bearer flag-token'],
  );
});

test('state: a token the API rejects reads as expired; an unreadable account check still counts as logged in', async (t) => {
  const ctx = await setup(t, { token: 'old-token', config: projectConfig({ requireAuth: true, token: 'new-token' }) });
  const rejected = await ctx.state();
  assert.deepEqual(rejected.auth, { loggedIn: false, expired: true, source: 'NEWZEN_TOKEN' });

  ctx.config.token = 'old-token'; // accepted again, but /me now answers with a web page
  ctx.mock.enqueue(ME, { body: '<html>maintenance</html>', contentType: 'text/html' });
  const other = await ctx.start();
  const { auth } = await other.state();
  assert.equal(auth.loggedIn, true);
  assert.equal(auth.name, null);
  assert.equal(auth.initials, '?');
  assert.equal(auth.source, 'NEWZEN_TOKEN');
  assert.match(auth.warning, /Chưa kiểm tra được tài khoản/);
});

test('state: a logout while the account check waits on the API is not undone when that check ends', async (t) => {
  const ctx = await setup(t, { token: null });
  const authFile = path.join(ctx.home, 'auth.json');
  await saveAuth({ method: 'paste', token: makeJwt({ sub: '7', exp: FAR_EXP }), cookies: [] }, authFile);
  const gate = holdRequests(ctx.mock, ME);
  const during = ctx.state(); // its account check now waits on /me
  await waitFor(() => gate.count >= 1, { what: 'the account check to wait on /me' });

  assert.deepEqual((await ctx.post('/api/logout')).json, { ok: true });
  assert.equal(fs.existsSync(authFile), false);
  gate.release(); // /me answers only now, for the login that is gone
  assert.deepEqual((await during).auth, { loggedIn: false }, 'the check that ran into the logout checks again');
  assert.deepEqual((await ctx.state()).auth, { loggedIn: false }, 'the old answer was not cached');
  assert.equal(ctx.mock.requestsFor(ME).length, 1, 'with no login left, the API is not asked again');
});

test('state: a new login while the account check waits on the API shows the new account, not the old one', async (t) => {
  const ctx = await setup(t, { token: null });
  const oldToken = makeJwt({ sub: 'old', exp: FAR_EXP });
  const newToken = makeJwt({ sub: 'new', exp: FAR_EXP });
  await saveAuth({ method: 'paste', token: oldToken, cookies: [] }, path.join(ctx.home, 'auth.json'));
  // /me tells the two accounts apart by the token it is asked with.
  ctx.mock.route(ME, ({ req }) => jsonSpec({ status: true, data: { username: req.headers.authorization === `Bearer ${newToken}` ? 'new' : 'old' } }));
  const gate = holdRequests(ctx.mock, ME, (req) => req.headers.authorization === `Bearer ${oldToken}`);
  const during = ctx.state(); // its account check now waits on /me with the old token
  await waitFor(() => gate.count >= 1, { what: 'the account check to wait on /me' });

  const pasted = await ctx.post('/api/login/paste', { text: sessionText(newToken) });
  assert.equal(pasted.status, 200, pasted.text);
  gate.release(); // /me answers only now, for the old login
  assert.equal((await during).auth.name, 'new', 'the check that ran into the new login checks again');
  assert.equal((await ctx.state()).auth.name, 'new', 'the old answer was not cached');
});

// ---------- preview & folders ----------

test('preview: a dashboard URL resolves to project details, a listing summary and a suggested folder', async (t) => {
  const ctx = await setup(t);
  const url = 'https://apps.example.test/organization-12/projects/5/files';
  const res = await ctx.post('/api/preview', { ref: `"${url}"` });
  assert.equal(res.status, 200, res.text);
  const { project, summary, dir, folder } = res.json;
  assert.deepEqual(project, {
    id: 5,
    orgId: 12,
    name: 'Demo Site',
    code: 'DS',
    domain: 'demo.example',
    label: 'Demo Site · demo.example',
    dirName: 'demo-site',
    dashboardUrl: `${ctx.mock.origin}/organization-12/projects/5/files`,
  });
  assert.equal(summary.fileCount, 3);
  assert.equal(summary.folderCount, 3);
  assert.deepEqual(
    summary.categories.map((category) => [category.key, category.count]),
    [['pages', 1], ['styles', 1], ['images', 1]],
  );
  assert.deepEqual(
    summary.top.map((entry) => [entry.name, entry.type, entry.files]),
    [['css', 'dir', 1], ['empty', 'dir', 0], ['img', 'dir', 1], ['index.html', 'file', 1]],
  );
  assert.deepEqual(summary.paths, ['index.html', 'css/site.css', 'img/logo.png']);
  assert.equal(dir, path.join(ctx.root, 'demo-site'));
  assert.deepEqual(folder, { state: 'new', dir });
  assert.deepEqual(ctx.mock.requestsFor(VIEW).map((req) => req.query.id), ['5']);
  assert.deepEqual(ctx.mock.requestsFor(LIST).map((req) => req.query), [{ id: '10', project_id: '5' }]);
});

test('preview: still works when the project details cannot be read', async (t) => {
  const ctx = await setup(t);
  ctx.mock.enqueue(VIEW, jsonSpec(errorEnvelope(404, 'no such project'), 404));
  const res = await ctx.post('/api/preview', { ref: ' 5 ' });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.project.id, 5);
  assert.equal(res.json.project.label, 'project #5');
  assert.equal(res.json.project.dirName, 'project-5');
  assert.equal(res.json.project.orgId, null);
  assert.equal(res.json.project.dashboardUrl, ctx.mock.origin);
  assert.equal(res.json.dir, path.join(ctx.root, 'project-5'));
  assert.equal(res.json.summary.fileCount, 3);
});

test('preview: needs a login, rejects a reference without a project, and maps API errors', async (t) => {
  const ctx = await setup(t, { token: null });
  let res = await ctx.post('/api/preview', { ref: '5' });
  assert.equal(res.status, 401);
  assert.equal(res.json.code, 'LOGIN');
  res = await ctx.post('/api/preview', { ref: '' });
  assert.equal(res.status, 400);
  assert.match(res.json.error, /Thiếu project/);
  res = await ctx.post('/api/preview', { ref: 'https://apps.example.test/organization-12/settings' });
  assert.equal(res.status, 400);
  assert.match(res.json.error, /không chứa ID project/);

  process.env.NEWZEN_TOKEN = 'test-token';
  ctx.config.listing = () => jsonSpec(errorEnvelope(403, 'Bạn không có quyền'), 403);
  res = await ctx.post('/api/preview', { ref: '5' });
  assert.equal(res.status, 403);
  assert.equal(res.json.code, 'FORBIDDEN');
  ctx.config.listing = () => jsonSpec(errorEnvelope(404, 'Không tìm thấy'), 404);
  res = await ctx.post('/api/preview', { ref: '5' });
  assert.equal(res.status, 404);
  assert.equal(res.json.code, 'NOT_FOUND');
  // A listing in a shape the tool does not know: the page shows the message, which names no option.
  ctx.config.listing = () => jsonSpec({ status: true, data: { files: 'somewhere else' } });
  res = await ctx.post('/api/preview', { ref: '5' });
  assert.equal(res.status, 502);
  assert.deepEqual(res.json, { error: 'Không đọc được danh sách file (phản hồi có định dạng lạ).', code: 'BAD_RESPONSE' });
  delete ctx.config.listing;
  Object.assign(ctx.config, { requireAuth: true, token: 'someone-else' });
  res = await ctx.post('/api/preview', { ref: '5' });
  assert.equal(res.status, 401);
  assert.equal(res.json.code, 'LOGIN');
  assert.match(res.json.error, /hết hạn/);
});

test('folder/check: tells invalid, new, empty, occupied, file, clone and other-clone apart', async (t) => {
  const ctx = await setup(t, { token: null });
  const base = ctx.scratch();
  const check = async (dir, projectId = 5) => {
    const res = await ctx.post('/api/folder/check', { dir, projectId });
    assert.equal(res.status, 200, res.text);
    return res.json;
  };
  assert.deepEqual(await check(''), { state: 'invalid', dir: '' });
  assert.deepEqual(await check('relative/folder'), { state: 'invalid', dir: 'relative/folder' });
  const fresh = path.join(base, 'fresh');
  assert.deepEqual(await check(fresh), { state: 'new', dir: fresh });
  const empty = path.join(base, 'empty');
  fs.mkdirSync(empty);
  assert.deepEqual(await check(empty), { state: 'empty', dir: empty });
  const used = path.join(base, 'used');
  fs.mkdirSync(path.join(used, 'sub'), { recursive: true });
  fs.writeFileSync(path.join(used, 'notes.txt'), 'mine');
  assert.deepEqual(await check(used), { state: 'occupied', dir: used, count: 2 });
  const file = path.join(base, 'file.txt');
  fs.writeFileSync(file, 'x');
  assert.deepEqual(await check(file), { state: 'file', dir: file });
  const clone = path.join(base, 'clone');
  const meta = { projectId: 5, name: 'Demo Site', lastSyncAt: '2026-01-02T03:04:05.000Z', git: false };
  setupClone(clone, { files: { 'index.html': '<h1>x</h1>' }, project: meta });
  assert.deepEqual(await check(clone, 5), { state: 'clone', dir: clone, meta, repo: false });
  assert.deepEqual(await check(clone, '6'), { state: 'other-clone', dir: clone, meta });
});

test('folders: GET /api/folders lists sub-folders (hidden ones left out) with the parent and quick places', async (t) => {
  const ctx = await setup(t, { token: null });
  const base = ctx.scratch();
  for (const name of ['b', 'A', 'c10', 'c9', '.hidden', '$recycle.bin', 'node_modules']) fs.mkdirSync(path.join(base, name));
  fs.writeFileSync(path.join(base, 'file.txt'), 'not a folder');
  const res = await ctx.get(`/api/folders?path=${encodeURIComponent(base)}`);
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.path, base);
  assert.equal(res.json.parent, path.dirname(base));
  assert.deepEqual(
    res.json.entries,
    ['A', 'b', 'c9', 'c10'].map((name) => ({ name, path: path.join(base, name) })),
  );
  assert.ok(Array.isArray(res.json.roots) && res.json.roots.length > 0);
  for (const place of res.json.roots) {
    assert.equal(typeof place.label, 'string');
    assert.equal(typeof place.path, 'string');
    assert.ok(['place', 'drive'].includes(place.kind), place.kind);
  }

  const start = await ctx.get('/api/folders');
  assert.equal(start.status, 200);
  assert.equal(start.json.path, null);
  assert.equal(start.json.parent, null);
  assert.deepEqual(start.json.entries, []);
  const missing = await ctx.get(`/api/folders?path=${encodeURIComponent(path.join(base, 'nope'))}`);
  assert.equal(missing.status, 400);
  assert.match(missing.json.error, /không tồn tại/);
});

test('folders/create: makes one new folder with a safe name and refuses everything else', async (t) => {
  const ctx = await setup(t, { token: null });
  const parent = ctx.scratch();
  const create = (body) => ctx.post('/api/folders/create', body);
  const name = 'Dự án mới'.normalize('NFC');

  const made = await create({ parent, name });
  assert.equal(made.status, 200, made.text);
  assert.deepEqual(made.json, { path: path.join(parent, name) });
  assert.ok(fs.statSync(path.join(parent, name)).isDirectory());
  const padded = await create({ parent, name: '  padded  ' });
  assert.equal(padded.status, 200, padded.text);
  assert.equal(padded.json.path, path.join(parent, 'padded'), 'surrounding spaces are trimmed');

  for (const bad of ['', '   ', 'a/b', 'a\\b', 'bad:name', 'what?', '..', '.hidden', 'dot.', 'CON', 'nul.txt', 'x'.repeat(81)]) {
    const res = await create({ parent, name: bad });
    assert.equal(res.status, 400, JSON.stringify(bad));
    assert.match(res.json.error, /Tên thư mục không hợp lệ/);
  }
  for (const body of [{ parent: 'relative', name: 'ok' }, { name: 'ok' }, { parent }]) {
    const res = await create(body);
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.match(res.json.error, /Tên thư mục không hợp lệ/);
  }
  const again = await create({ parent, name });
  assert.equal(again.status, 400);
  assert.match(again.json.error, /đã có/);
  const orphan = await create({ parent: path.join(parent, 'missing', 'deeper'), name: 'x' });
  assert.equal(orphan.status, 400);
  assert.match(orphan.json.error, /Không tạo được thư mục/);
  assert.equal(fs.readdirSync(parent).length, 2, 'only the two valid folders were made');
});

// ---------- jobs ----------

test('jobs: a clone downloads the project into the chosen folder and reports what it did', async (t) => {
  const ctx = await setup(t);
  const parent = ctx.scratch();
  const dir = path.join(parent, 'site');
  const started = await ctx.post('/api/jobs', { action: 'clone', projectId: 5, orgId: 12, dir, git: false });
  assert.equal(started.status, 200, started.text);
  assert.match(started.json.id, /^[0-9a-f]{12}$/);
  assert.equal(started.json.status, 'running');
  assert.equal(started.json.action, 'clone');
  assert.equal(started.json.projectId, 5);
  assert.equal(started.json.label, 'Demo Site · demo.example');
  assert.equal(started.json.dir, dir);
  assert.equal(started.json.dryRun, false);
  assert.equal(started.json.result, null);

  const job = await waitForJob(ctx, started.json.id);
  assert.equal(job.status, 'done', job.error);
  assert.equal(job.error, null);
  assert.equal(job.git, null);
  assert.ok(job.endedAt >= job.startedAt);
  assert.equal(job.total, 3);
  assert.equal(job.done, 3);
  const png = makePng();
  assert.equal(job.bytes, '<h1>Home</h1>'.length + 'body{color:red}'.length + png.length);
  assert.deepEqual(job.counts, { added: 3 });
  assert.deepEqual(sorted(job.feed.map((entry) => entry.path)), ['css/site.css', 'img/logo.png', 'index.html']);
  assert.ok(job.feed.every((entry) => entry.status === 'added' && entry.error === null));
  assert.equal(job.result.mode, 'clone');
  assert.equal(job.result.aborted, false);
  assert.equal(job.result.total, 3);
  assert.equal(job.result.counts.added, 3);
  assert.equal(job.result.counts.failed, 0);
  assert.deepEqual(sorted(job.result.lists.added), ['css/site.css', 'img/logo.png', 'index.html']);
  assert.equal(ctx.ui.busy, false);

  assert.equal(fs.readFileSync(path.join(dir, 'index.html'), 'utf8'), '<h1>Home</h1>');
  assert.equal(fs.readFileSync(path.join(dir, 'css', 'site.css'), 'utf8'), 'body{color:red}');
  assert.ok(fs.readFileSync(path.join(dir, 'img', 'logo.png')).equals(png));
  assert.ok(fs.statSync(path.join(dir, 'empty')).isDirectory());
  assert.equal(fs.existsSync(path.join(dir, '.git')), false);
  const meta = readJson(path.join(dir, '.newzen', 'project.json'));
  assert.equal(meta.projectId, 5);
  assert.equal(meta.orgId, 12);
  assert.equal(meta.name, 'Demo Site');
  assert.equal(meta.git, false);
  assert.equal(meta.apiUrl, ctx.mock.origin);
  assert.deepEqual(meta.filters, { include: [], exclude: [] });
  const manifest = readJson(path.join(dir, '.newzen', 'manifest.json'));
  assert.equal(manifest.complete, true);
  assert.deepEqual(Object.keys(manifest.files), ['css/site.css', 'img/logo.png', 'index.html']);

  // Remembered as a recent clone, and its parent becomes the place for the next one.
  const state = await ctx.state();
  assert.equal(state.recent.length, 1);
  assert.equal(state.recent[0].projectId, 5);
  assert.equal(state.recent[0].name, 'Demo Site');
  assert.equal(state.recent[0].dir, dir);
  assert.equal(state.recent[0].exists, true);
  assert.equal(state.cloneRoot, parent);
  // Previewing the project again points at the clone.
  const again = await ctx.post('/api/preview', { ref: '5' });
  assert.equal(again.status, 200, again.text);
  assert.equal(again.json.dir, dir);
  assert.equal(again.json.folder.state, 'clone');
  assert.equal(again.json.folder.meta.projectId, 5);
});

test('jobs: a pull brings a web change into the clone; dryRun only reports it', async (t) => {
  const ctx = await setup(t);
  const dir = path.join(ctx.scratch(), 'site');
  const cloned = await runJob(ctx, { action: 'clone', projectId: 5, dir, git: false });
  assert.equal(cloned.status, 'done', cloned.error);
  ctx.config.content['index.html'] = '<h1>Changed on the web</h1>';

  const preview = await runJob(ctx, { action: 'pull', dir, dryRun: true, commit: false });
  assert.equal(preview.status, 'done', preview.error);
  assert.equal(preview.action, 'pull');
  assert.equal(preview.label, 'Demo Site');
  assert.equal(preview.dryRun, true);
  assert.equal(preview.result.dryRun, true);
  assert.deepEqual(preview.result.lists.updated, ['index.html']);
  assert.equal(fs.readFileSync(path.join(dir, 'index.html'), 'utf8'), '<h1>Home</h1>', 'a dry run writes nothing');

  const pulled = await runJob(ctx, { action: 'pull', dir, projectId: 5, commit: false });
  assert.equal(pulled.status, 'done', pulled.error);
  assert.equal(pulled.dryRun, false);
  assert.equal(pulled.result.mode, 'pull');
  assert.deepEqual(pulled.result.lists.updated, ['index.html']);
  assert.equal(pulled.result.counts.unchanged, 2);
  assert.equal(pulled.result.counts.failed, 0);
  assert.equal(fs.readFileSync(path.join(dir, 'index.html'), 'utf8'), '<h1>Changed on the web</h1>');
});

test('jobs: a pull right after a clone also picks up a file added on the web', async (t) => {
  const ctx = await setup(t);
  const dir = path.join(ctx.scratch(), 'site');
  const cloned = await runJob(ctx, { action: 'clone', projectId: 5, dir, git: false });
  assert.equal(cloned.status, 'done', cloned.error);
  ctx.config.items.push({ path: 'about.html' });
  ctx.config.content['about.html'] = '<h1>About</h1>';

  const pulled = await runJob(ctx, { action: 'pull', dir, commit: false });
  assert.equal(pulled.status, 'done', pulled.error);
  assert.deepEqual(pulled.result.lists.added, ['about.html']);
  assert.equal(pulled.result.counts.unchanged, 3);
  assert.equal(fs.readFileSync(path.join(dir, 'about.html'), 'utf8'), '<h1>About</h1>');
});

test('jobs: after a preview, both the dry run and the pull that follows it list the project again', async (t) => {
  const ctx = await setup(t);
  const dir = path.join(ctx.scratch(), 'site');
  assert.equal((await runJob(ctx, { action: 'clone', projectId: 5, dir, git: false })).status, 'done');
  const preview = await ctx.post('/api/preview', { ref: '5' });
  assert.equal(preview.status, 200, preview.text);
  assert.equal(preview.json.folder.state, 'clone');
  // Changed on the web after the preview: a page added, the stylesheet deleted.
  ctx.config.items = ctx.config.items.filter((item) => item.path !== 'css/site.css').concat({ path: 'about.html' });
  ctx.config.content['about.html'] = '<h1>About</h1>';
  const listings = () => ctx.mock.requestsFor(LIST).length;
  const before = listings();

  const dry = await runJob(ctx, { action: 'pull', dir, projectId: 5, dryRun: true, commit: false });
  assert.equal(dry.status, 'done', dry.error);
  assert.deepEqual(dry.result.lists.added, ['about.html']);
  assert.deepEqual(dry.result.lists.deleted, ['css/site.css']);
  assert.ok(listings() > before, 'the dry run asked for the listing');
  assert.equal(fs.existsSync(path.join(dir, 'about.html')), false, 'a dry run writes nothing');
  assert.equal(fs.existsSync(path.join(dir, 'css', 'site.css')), true, 'a dry run deletes nothing');

  const afterDry = listings();
  const pulled = await runJob(ctx, { action: 'pull', dir, projectId: 5, commit: false });
  assert.equal(pulled.status, 'done', pulled.error);
  assert.deepEqual(pulled.result.lists.added, ['about.html']);
  assert.deepEqual(pulled.result.lists.deleted, ['css/site.css']);
  assert.ok(listings() > afterDry, 'the pull asked for the listing too');
  assert.equal(fs.readFileSync(path.join(dir, 'about.html'), 'utf8'), '<h1>About</h1>');
  assert.equal(fs.existsSync(path.join(dir, 'css', 'site.css')), false);
});

test('jobs: a clone with a selection downloads only the chosen top-level entries', async (t) => {
  const ctx = await setup(t);
  const dir = path.join(ctx.scratch(), 'site');
  const none = await ctx.post('/api/jobs', { action: 'clone', projectId: 5, dir, git: false, selection: [] });
  assert.equal(none.status, 400);
  assert.match(none.json.error, /Chưa chọn/);
  assert.equal(fs.existsSync(dir), false);

  const job = await runJob(ctx, { action: 'clone', projectId: 5, dir, git: false, selection: ['index.html', 'css'] });
  assert.equal(job.status, 'done', job.error);
  assert.deepEqual(sorted(job.result.lists.added), ['css/site.css', 'index.html']);
  assert.equal(fs.existsSync(path.join(dir, 'img')), false);
  assert.equal(fs.existsSync(path.join(dir, 'empty')), false);
  // Saved for later pulls: one pattern per chosen entry, in the form selectionToInclude() gives them.
  const { filters } = readJson(path.join(dir, '.newzen', 'project.json'));
  assert.deepEqual(filters, { include: selectionToInclude(summarizeListing(ctx.config.items).top, ['index.html', 'css']), exclude: [] });
  assert.equal(filters.include.length, 2);
});

test('jobs: a clone whose chosen entries are all gone from the web is refused (409), not widened to the whole project', async (t) => {
  const ctx = await setup(t);
  const dir = path.join(ctx.scratch(), 'site');
  const preview = await ctx.post('/api/preview', { ref: '5' });
  assert.equal(preview.status, 200, preview.text);
  assert.deepEqual(preview.json.summary.top.map((entry) => entry.name), ['css', 'empty', 'img', 'index.html']);
  const gone = await ctx.post('/api/jobs', { action: 'clone', projectId: 5, dir, git: false, selection: ['nowhere'] });
  assert.equal(gone.status, 409, gone.text);
  assert.equal(gone.json.error, 'Các mục bạn chọn không còn trên web. Bấm “Xem project” để tải lại danh sách.');

  // The web renames css/ to styles/ after the preview, and the listing is fetched again: here by a
  // server with no preview kept, as when the kept one is older than 10 minutes.
  ctx.config.items = ctx.config.items.map((item) => (item.path === 'css/site.css' ? { path: 'styles/site.css' } : item));
  ctx.config.content['styles/site.css'] = 'body{color:red}';
  const later = await ctx.start();
  const renamed = await later.post('/api/jobs', { action: 'clone', projectId: 5, dir, git: false, selection: ['css'] });
  assert.equal(renamed.status, 409, renamed.text);
  assert.match(renamed.json.error, /không còn trên web/);
  assert.equal(fs.existsSync(dir), false, 'nothing was written');
  assert.equal(ctx.mock.requestsFor(READ).length, 0, 'nothing was downloaded');
  assert.equal((await ctx.state()).job, null);
  assert.equal((await later.state()).job, null);

  // The chosen names still on the web are used and the missing ones ignored.
  const job = await runJob(later, { action: 'clone', projectId: 5, dir, git: false, selection: ['css', 'index.html'] });
  assert.equal(job.status, 'done', job.error);
  assert.deepEqual(job.result.lists.added, ['index.html']);
  assert.equal(fs.existsSync(path.join(dir, 'styles')), false);
  assert.deepEqual(readJson(path.join(dir, '.newzen', 'project.json')).filters, { include: ['/index.html'], exclude: [] });
});

test('jobs: invalid requests are refused before anything is started or written', async (t) => {
  const ctx = await setup(t);
  const base = ctx.scratch();
  const refuse = async (body, status, pattern) => {
    const res = await ctx.post('/api/jobs', body);
    assert.equal(res.status, status, `${JSON.stringify(body)} → ${res.text}`);
    assert.match(res.json.error, pattern);
    return res;
  };
  await refuse({}, 400, /Thiếu thao tác/);
  await refuse({ action: 'delete', dir: base }, 400, /Thiếu thao tác/);
  await refuse({ action: 'clone', projectId: 5 }, 400, /thư mục lưu/);
  await refuse({ action: 'clone', projectId: 5, dir: 'relative/site' }, 400, /thư mục lưu/);
  await refuse({ action: 'clone', projectId: 5, dir: 42 }, 400, /thư mục lưu/);
  for (const projectId of [undefined, 0, -3, 1.5, 'abc']) {
    await refuse({ action: 'clone', projectId, dir: path.join(base, 'x') }, 400, /ID project không hợp lệ/);
  }
  const used = path.join(base, 'used');
  fs.mkdirSync(used);
  fs.writeFileSync(path.join(used, 'mine.txt'), 'keep');
  await refuse({ action: 'clone', projectId: 5, dir: used }, 409, /đã có dữ liệu/);
  const clone = path.join(base, 'clone');
  setupClone(clone, { files: { 'index.html': 'x' }, project: { projectId: 5, name: 'Demo Site' } });
  await refuse({ action: 'clone', projectId: 5, dir: clone }, 409, /Cập nhật/);
  await refuse({ action: 'clone', projectId: 6, dir: clone }, 409, /đã có dữ liệu/);
  await refuse({ action: 'pull', dir: used }, 400, /không phải bản clone/);
  await refuse({ action: 'pull', dir: clone, projectId: 6 }, 409, /project khác/);

  delete process.env.NEWZEN_TOKEN;
  const loggedOut = await refuse({ action: 'clone', projectId: 5, dir: path.join(base, 'y') }, 401, /Chưa đăng nhập/);
  assert.equal(loggedOut.json.code, 'LOGIN');

  assert.equal((await ctx.state()).job, null);
  assert.equal(fs.readFileSync(path.join(used, 'mine.txt'), 'utf8'), 'keep');
  assert.equal(fs.existsSync(path.join(base, 'x')), false);
  assert.equal(fs.existsSync(path.join(base, 'y')), false);
  assert.equal(ctx.mock.requestsFor(READ).length, 0);
});

test('jobs: one job at a time (409); clear keeps a running job; cancel stops it and a pull finishes it', async (t) => {
  const ctx = await setup(t);
  const gate = holdReads(ctx.mock);
  const dir = path.join(ctx.scratch(), 'site');
  const started = await ctx.post('/api/jobs', { action: 'clone', projectId: 5, dir, git: false });
  assert.equal(started.status, 200, started.text);
  // index.html and css/site.css wait on read-file; img/logo.png (get-public-asset) gets through.
  await waitFor(async () => gate.count >= 2 && (await ctx.state()).job.done === 1, { what: 'the clone to block on read-file' });
  assert.equal(ctx.ui.busy, true);

  const second = await ctx.post('/api/jobs', { action: 'clone', projectId: 5, dir: path.join(ctx.root, 'other'), git: false });
  assert.equal(second.status, 409);
  assert.match(second.json.error, /Đang có một lượt tải/);
  assert.equal((await ctx.post('/api/jobs/clear')).status, 200);
  const kept = (await ctx.state()).job;
  assert.equal(kept.id, started.json.id, 'clear does not drop a running job');
  assert.equal(kept.status, 'running');

  assert.deepEqual((await ctx.post('/api/jobs/cancel')).json, { ok: true });
  const cancelled = await waitForJob(ctx, started.json.id);
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.error, null);
  assert.equal(cancelled.result.aborted, true);
  assert.equal(cancelled.result.counts.failed, 0, 'a cancel is not a failure');
  assert.deepEqual(cancelled.result.lists.added, ['img/logo.png']);
  assert.equal(ctx.ui.busy, false);
  assert.ok(fs.existsSync(path.join(dir, 'img', 'logo.png')));
  assert.equal(fs.existsSync(path.join(dir, 'index.html')), false);
  const manifestFile = path.join(dir, '.newzen', 'manifest.json');
  assert.equal(readJson(manifestFile).complete, false);
  assert.deepEqual(Object.keys(readJson(manifestFile).files), ['img/logo.png']);

  // "Cập nhật" picks up where the cancelled clone stopped.
  gate.release();
  const resumed = await runJob(ctx, { action: 'pull', dir, commit: false });
  assert.equal(resumed.status, 'done', resumed.error);
  assert.deepEqual(sorted(resumed.result.lists.added), ['css/site.css', 'index.html']);
  assert.equal(resumed.result.counts.unchanged, 1);
  assert.equal(fs.readFileSync(path.join(dir, 'index.html'), 'utf8'), '<h1>Home</h1>');
  assert.equal(readJson(manifestFile).complete, true);

  assert.equal((await ctx.post('/api/jobs/clear')).status, 200);
  assert.equal((await ctx.state()).job, null, 'clear forgets a finished job');
});

test('jobs: a second start while the first still renews the login is refused (409); the folder is synced once', async (t) => {
  const ctx = await setup(t, { token: null });
  const dir = path.join(ctx.scratch(), 'site');
  const files = { 'index.html': '<h1>Home</h1>', 'css/site.css': 'body{color:red}', 'img/logo.png': makePng() };
  setupClone(dir, {
    files,
    manifest: { version: 1, projectId: 5, complete: true, files: Object.fromEntries(Object.entries(files).map(([rel, bytes]) => [rel, fingerprint(Buffer.from(bytes))])) },
    project: { projectId: 5, name: 'Demo Site', git: false, filters: { include: [], exclude: [] } },
  });
  // The saved token has expired: a start renews it from the saved browser session, over the network.
  const cookies = [{ name: '__Secure-next-auth.session-token', value: 'browser-cookie' }];
  await saveAuth({ method: 'browser', token: makeJwt({ sub: '7', exp: PAST_EXP }), cookies }, path.join(ctx.home, 'auth.json'));
  ctx.config.content['index.html'] = '<h1>Changed on the web</h1>';

  const pull = { action: 'pull', dir, commit: false };
  const [started, refused] = await startTwice(ctx, holdRequests(ctx.mock, SESSION), pull, pull);
  assert.equal(refused.status, 409, refused.text);
  assert.equal(refused.json.error, BUSY);
  assert.equal(started.status, 200, started.text);
  const job = await waitForJob(ctx, started.json.id);
  assert.equal(job.status, 'done', job.error);
  assert.deepEqual(job.result.lists.updated, ['index.html']);
  assert.equal(ctx.mock.requestsFor(SESSION).length, 1, 'only the first start renewed the login');
  assert.equal(ctx.mock.requestsFor(LIST).length, 1, 'one sync of the folder, not two');
  assert.equal(fs.readFileSync(path.join(dir, 'index.html'), 'utf8'), '<h1>Changed on the web</h1>');
  assert.equal(fs.existsSync(path.join(dir, '.newzen', 'lock')), false);
});

test('jobs: a second start while the first still lists the project is refused (409); a start that fails frees the slot', async (t) => {
  const ctx = await setup(t);
  const base = ctx.scratch();
  const clone = (name, projectId = 5) => ({ action: 'clone', projectId, dir: path.join(base, name), git: false });
  const [started, refused] = await startTwice(ctx, holdRequests(ctx.mock, LIST), clone('first'), clone('second'));
  assert.equal(refused.status, 409, refused.text);
  assert.equal(refused.json.error, BUSY);
  assert.equal(started.status, 200, started.text);
  const job = await waitForJob(ctx, started.json.id);
  assert.equal(job.status, 'done', job.error);
  assert.equal(job.dir, path.join(base, 'first'));
  assert.equal((await ctx.state()).job.id, started.json.id, 'the job that runs is the one shown');
  assert.equal(fs.existsSync(path.join(base, 'second')), false, 'the refused start wrote nothing');
  assert.equal(ctx.mock.requestsFor(LIST).length, 1);
  assert.equal(ctx.mock.requestsFor(READ).length, 2, 'one clone downloaded its two text files');

  // A start that fails after taking the slot (here the web refuses the listing) gives it back at once.
  ctx.config.listing = () => jsonSpec(errorEnvelope(403, 'Bạn không có quyền'), 403);
  const forbidden = await ctx.post('/api/jobs', clone('third', 6));
  assert.equal(forbidden.status, 403, forbidden.text);
  delete ctx.config.listing;
  const next = await runJob(ctx, clone('third', 6));
  assert.equal(next.status, 'done', next.error);
});

test('jobs: a start counts as busy while it still lists the project, before its job exists', async (t) => {
  const ctx = await setup(t);
  const dir = path.join(ctx.scratch(), 'site');
  const gate = holdRequests(ctx.mock, LIST);
  const start = ctx.post('/api/jobs', { action: 'clone', projectId: 5, dir, git: false });
  await waitFor(() => gate.count >= 1, { what: 'the start to wait on the listing' });
  assert.equal((await ctx.state()).job, null, 'no job yet');
  assert.equal(ctx.ui.busy, true, 'closing the window now would stop the start: the app asks first');
  gate.release();
  const started = await start;
  assert.equal(started.status, 200, started.text);
  assert.equal((await waitForJob(ctx, started.json.id)).status, 'done');
  assert.equal(ctx.ui.busy, false);
});

test('jobs: a cancel while a start still lists the project stops it (409 CANCELLED): no job, nothing written', async (t) => {
  const ctx = await setup(t);
  const dir = path.join(ctx.scratch(), 'site');
  const gate = holdRequests(ctx.mock, LIST);
  const start = ctx.post('/api/jobs', { action: 'clone', projectId: 5, dir, git: false });
  await waitFor(() => gate.count >= 1, { what: 'the start to wait on the listing' });
  assert.deepEqual((await ctx.post('/api/jobs/cancel')).json, { ok: true });
  // The start gave up the listing it waited on: whatever answers it now comes too late.
  gate.release();
  const stopped = await start;
  assert.equal(stopped.status, 409, stopped.text);
  assert.deepEqual(stopped.json, { error: 'Đã huỷ trước khi bắt đầu tải.', code: 'CANCELLED' });
  assert.equal(ctx.ui.busy, false);
  assert.equal((await ctx.state()).job, null, 'no job was made');
  assert.equal(fs.existsSync(dir), false, 'nothing was written');
  assert.equal(ctx.mock.requestsFor(READ).length, 0, 'nothing was downloaded');

  // The slot is free again.
  const job = await runJob(ctx, { action: 'clone', projectId: 5, dir, git: false });
  assert.equal(job.status, 'done', job.error);
});

test('jobs: a cancel while a start still renews the login stops it as soon as the login is back', async (t) => {
  const ctx = await setup(t, { token: null });
  const dir = path.join(ctx.scratch(), 'site');
  // The saved token has expired: a start renews it from the saved browser session, over the network.
  await saveAuth({ method: 'browser', token: makeJwt({ sub: '7', exp: PAST_EXP }), cookies: BROWSER_COOKIES }, path.join(ctx.home, 'auth.json'));
  const gate = holdRequests(ctx.mock, SESSION);
  const start = ctx.post('/api/jobs', { action: 'clone', projectId: 5, dir, git: false });
  await waitFor(() => gate.count >= 1, { what: 'the start to wait on the login renewal' });
  assert.equal(ctx.ui.busy, true);
  assert.deepEqual((await ctx.post('/api/jobs/cancel')).json, { ok: true });
  gate.release(); // the renewal cannot be called off: it answers, and the start goes no further
  const stopped = await start;
  assert.equal(stopped.status, 409, stopped.text);
  assert.deepEqual(stopped.json, { error: 'Đã huỷ trước khi bắt đầu tải.', code: 'CANCELLED' });
  assert.equal(ctx.ui.busy, false);
  assert.equal(ctx.mock.requestsFor(VIEW).length + ctx.mock.requestsFor(LIST).length, 0, 'the project was never asked for');
  assert.equal(fs.existsSync(dir), false, 'nothing was written');
});

test('jobs: a job that ends while the state cannot be built leaves no unhandled rejection', async (t) => {
  const unhandled = trackUnhandledRejections(t);
  const ctx = await setup(t, { token: null });
  const authFile = path.join(ctx.home, 'auth.json');
  await saveAuth({ method: 'paste', token: 'saved-token', cookies: [] }, authFile);
  const gate = holdReads(ctx.mock);
  const started = await ctx.post('/api/jobs', { action: 'clone', projectId: 5, dir: path.join(ctx.scratch(), 'site'), git: false });
  assert.equal(started.status, 200, started.text);
  await waitFor(() => gate.count >= 1, { what: 'the clone to block on read-file' });

  damageAuthFile(authFile);
  const events = await openEvents(ctx.port, ctx.ui.key); // an open window: the end of the job pushes the state to it
  try {
    gate.release();
    let ended = null;
    while (!ended) {
      const next = await events.next();
      assert.ok(next, 'the stream stays open');
      if (next.event === 'job' && next.data?.status !== 'running') ended = next.data;
    }
    assert.equal(ended.status, 'done', ended.error);
    await delay(300); // the state push that follows the job event, which fails
    assert.deepEqual(unhandled, []);
  } finally {
    events.close();
  }
  fs.rmSync(authFile);
  assert.equal((await ctx.state()).job.status, 'done');
  assert.deepEqual(unhandled, []);
});

test('jobs: a login that expires during a download fails the job and shows the UI as logged out', async (t) => {
  const ctx = await setup(t, { token: 'tok-1', config: projectConfig({ requireAuth: true, token: 'tok-1' }) });
  const preview = await ctx.post('/api/preview', { ref: '5' });
  assert.equal(preview.status, 200, preview.text);
  ctx.config.token = 'tok-2'; // from now on the API refuses the token the UI holds

  const job = await runJob(ctx, { action: 'clone', projectId: 5, dir: path.join(ctx.scratch(), 'site'), git: false });
  assert.equal(job.status, 'failed');
  assert.equal(job.error, LOGIN_EXPIRED);
  assert.equal(job.result.counts.added, 0);
  const state = await ctx.state();
  assert.deepEqual(state.auth, { loggedIn: false, expired: true, source: 'NEWZEN_TOKEN' });
  assert.deepEqual(state.recent, [], 'a clone cut short by the login is not remembered');
});

test('jobs: a login refused when the pull lists the project fails the job with advice for the page, not a command', async (t) => {
  const ctx = await setup(t, { token: 'tok-1', config: projectConfig({ requireAuth: true, token: 'tok-1' }) });
  const dir = path.join(ctx.scratch(), 'site');
  assert.equal((await runJob(ctx, { action: 'clone', projectId: 5, dir, git: false })).status, 'done');
  ctx.config.token = 'tok-2'; // from now on the API refuses the token the UI holds

  const job = await runJob(ctx, { action: 'pull', dir, commit: false });
  assert.equal(job.status, 'failed');
  assert.equal(job.error, LOGIN_EXPIRED);
  assert.equal(job.result, null, 'nothing was synced');
  assert.deepEqual((await ctx.state()).auth, { loggedIn: false, expired: true, source: 'NEWZEN_TOKEN' });

  // A preview (dry run) has no “Tải tiếp” button: the page offers it again under “Xem trước lại”.
  const dry = await runJob(ctx, { action: 'pull', dir, dryRun: true, commit: false });
  assert.equal(dry.status, 'failed');
  assert.equal(dry.error, LOGIN_EXPIRED_DRY_RUN);
  assert.equal(dry.result, null);
  // The same when the login is refused while the preview downloads, after the listing.
  ctx.config.token = 'tok-1';
  ctx.mock.enqueue(READ, jsonSpec(errorEnvelope(401, 'Unauthorized'), 401));
  const cut = await runJob(ctx, { action: 'pull', dir, dryRun: true, commit: false });
  assert.equal(cut.status, 'failed');
  assert.ok(cut.result, 'the listing was read');
  assert.equal(cut.error, LOGIN_EXPIRED_DRY_RUN);
});

test('jobs: an empty listing stops the pull, with the way to allow it in the page instead of a command-line flag', async (t) => {
  const ctx = await setup(t);
  const dir = path.join(ctx.scratch(), 'site');
  assert.equal((await runJob(ctx, { action: 'clone', projectId: 5, dir, git: false })).status, 'done');
  ctx.config.items = [];

  const stopped = await runJob(ctx, { action: 'pull', dir, commit: false });
  assert.equal(stopped.status, 'failed');
  assert.equal(stopped.error, `Web trả về danh sách file rỗng — dừng lại để không xoá nhầm file ở máy. Kiểm tra lại project trên web. ${MASS_DELETE_ADVICE}`);
  assert.doesNotMatch(stopped.error, /--allow-mass-delete/);
  assert.equal(fs.readFileSync(path.join(dir, 'index.html'), 'utf8'), '<h1>Home</h1>', 'nothing was deleted');

  const allowed = await runJob(ctx, { action: 'pull', dir, commit: false, allowMassDelete: true });
  assert.equal(allowed.status, 'done', allowed.error);
  assert.deepEqual(sorted(allowed.result.lists.deleted), ['css/site.css', 'img/logo.png', 'index.html']);
});

test('jobs: a pull that would delete most files keeps them; its warning says how to allow it in the page', async (t) => {
  const pages = Array.from({ length: 12 }, (_, i) => `p${String(i).padStart(2, '0')}.html`);
  const ctx = await setup(t, { config: projectConfig({ items: pages.map((page) => ({ path: page })), content: Object.fromEntries(pages.map((page) => [page, `<h1>${page}</h1>`])) }) });
  const dir = path.join(ctx.scratch(), 'site');
  assert.equal((await runJob(ctx, { action: 'clone', projectId: 5, dir, git: false })).status, 'done');
  ctx.config.items = [{ path: pages[0] }]; // 11 of the 12 files are gone from the web

  const held = await runJob(ctx, { action: 'pull', dir, commit: false });
  assert.equal(held.status, 'done', held.error);
  assert.equal(held.error, null);
  assert.equal(held.result.counts.deleted, 0);
  assert.equal(held.result.counts.warnings, 1);
  assert.deepEqual(held.result.lists.warnings, [`11/12 file đã biến mất khỏi web — không xoá ở máy cho an toàn. ${MASS_DELETE_ADVICE}`]);
  assert.ok(pages.every((page) => fs.existsSync(path.join(dir, page))), 'every file is kept');

  const allowed = await runJob(ctx, { action: 'pull', dir, commit: false, allowMassDelete: true });
  assert.equal(allowed.status, 'done', allowed.error);
  assert.deepEqual(sorted(allowed.result.lists.deleted), pages.slice(1));
  assert.deepEqual(allowed.result.lists.warnings, []);
});

/** A git identity (CI machines may have none) and no commit signing, for this test only. */
function useGitEnv(t) {
  const vars = {
    GIT_AUTHOR_NAME: 'Test',
    GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'Test',
    GIT_COMMITTER_EMAIL: 'test@example.com',
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'commit.gpgsign',
    GIT_CONFIG_VALUE_0: 'false',
  };
  const saved = Object.fromEntries(Object.keys(vars).map((key) => [key, process.env[key]]));
  applyEnv(vars);
  t.after(() => applyEnv(saved));
}

function gitIn(dir, ...args) {
  const res = spawnSync('git', ['-c', 'core.autocrlf=false', '-C', dir, ...args], { encoding: 'utf8', windowsHide: true });
  assert.equal(res.status, 0, `git ${args.join(' ')}: ${res.stderr}`);
  return res.stdout.trim();
}

const NO_GIT = !GIT && 'git is not installed';

test('jobs: a git clone commits what it downloaded, without the .newzen folder', { skip: NO_GIT }, async (t) => {
  useGitEnv(t);
  const ctx = await setup(t);
  const dir = path.join(ctx.scratch(), 'site');
  const cloned = await runJob(ctx, { action: 'clone', projectId: 5, dir, git: true });
  assert.equal(cloned.status, 'done', cloned.error);
  assert.equal(cloned.git.ok, true, cloned.git.reason);
  assert.equal(cloned.git.committed, true);
  assert.match(cloned.git.hash, /^[0-9a-f]{4,}$/);
  assert.deepEqual(gitIn(dir, 'log', '--format=%s', '--name-only').split('\n').filter(Boolean), [
    'chore: clone NewZenSite project 5 (Demo Site)',
    'css/site.css',
    'img/logo.png',
    'index.html',
  ]);
  const check = await ctx.post('/api/folder/check', { dir, projectId: 5 });
  assert.equal(check.json.state, 'clone');
  assert.equal(check.json.repo, true);
  assert.equal(check.json.meta.git, true);
});

test('jobs: a pull into a git clone commits only the files it changed (commit is on by default)', { skip: NO_GIT }, async (t) => {
  useGitEnv(t);
  const ctx = await setup(t);
  const dir = path.join(ctx.scratch(), 'site');
  const files = { 'index.html': '<h1>Home</h1>', 'css/site.css': 'body{color:red}', 'img/logo.png': makePng() };
  setupClone(dir, {
    files,
    manifest: { version: 1, projectId: 5, complete: true, files: Object.fromEntries(Object.entries(files).map(([rel, bytes]) => [rel, fingerprint(Buffer.from(bytes))])) },
    project: { projectId: 5, name: 'Demo Site', git: true, filters: { include: [], exclude: [] } },
  });
  gitIn(dir, 'init', '-q');
  gitIn(dir, 'add', '--', ...Object.keys(files));
  gitIn(dir, 'commit', '-q', '-m', 'clone');
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'my own notes'); // the user's file: never committed by a pull

  ctx.config.content['css/site.css'] = 'body{color:blue}';
  const pulled = await runJob(ctx, { action: 'pull', dir });
  assert.equal(pulled.status, 'done', pulled.error);
  assert.deepEqual(pulled.result.lists.updated, ['css/site.css']);
  assert.equal(pulled.git.ok, true, pulled.git.reason);
  assert.equal(pulled.git.committed, true);
  assert.deepEqual(gitIn(dir, 'log', '-1', '--format=%s', '--name-only').split('\n').filter(Boolean), [
    'chore: pull NewZenSite project 5 (+0 ~1 -0)',
    'css/site.css',
  ]);
});

test('recent: a clone stays listed after its folder is gone, until it is forgotten', async (t) => {
  const ctx = await setup(t);
  const dir = path.join(ctx.scratch(), 'site');
  assert.equal((await runJob(ctx, { action: 'clone', projectId: 5, dir, git: false })).status, 'done');
  assert.equal((await ctx.state()).recent[0].exists, true);
  fs.rmSync(dir, { recursive: true, force: true });
  const [gone] = (await ctx.state()).recent;
  assert.equal(gone.dir, dir);
  assert.equal(gone.exists, false);
  assert.equal(gone.name, 'Demo Site');
  assert.deepEqual((await ctx.post('/api/recent/forget', { dir })).json, { ok: true });
  assert.deepEqual((await ctx.state()).recent, []);
});

// ---------- closing ----------

test('close(): returns the closed promise, resolves with the reason, and can be called again', async (t) => {
  const ctx = await setup(t, { token: null });
  const closing = ctx.ui.close('bye');
  assert.equal(closing, ctx.ui.closed);
  assert.equal(ctx.ui.close('ignored'), ctx.ui.closed);
  assert.equal(await within(closing, 15_000, 'close()'), 'bye');
  await assert.rejects(fetch(`http://127.0.0.1:${ctx.port}/api/ping`, { headers: { 'x-newzen-key': ctx.ui.key } }));
  const neverListened = createUiServer({ idleShutdownMs: 0 });
  assert.equal(await within(neverListened.close('never started'), 15_000, 'close()'), 'never started');
});

test('close(): stops a running download, lets it record what it wrote, then resolves', async (t) => {
  const ctx = await setup(t);
  const gate = holdReads(ctx.mock); // never released: the download can only end by being cancelled
  const dir = path.join(ctx.scratch(), 'site');
  const started = await ctx.post('/api/jobs', { action: 'clone', projectId: 5, dir, git: false });
  assert.equal(started.status, 200, started.text);
  await waitFor(() => gate.count >= 1, { what: 'the clone to block on read-file' });
  assert.equal(ctx.ui.busy, true);

  const began = Date.now();
  assert.equal(await within(ctx.ui.close('app quits'), 15_000, 'close()'), 'app quits');
  assert.ok(Date.now() - began < 4000, 'close() waits for the cancelled download, not for its full grace period');
  assert.equal(ctx.ui.busy, false);
  const manifest = readJson(path.join(dir, '.newzen', 'manifest.json'));
  assert.equal(manifest.complete, false);
  const project = readJson(path.join(dir, '.newzen', 'project.json'));
  assert.equal(project.projectId, 5);
  assert.ok(project.lastSyncAt, 'the clone recorded when it stopped');
  await assert.rejects(fetch(`http://127.0.0.1:${ctx.port}/api/ping`, { headers: { 'x-newzen-key': ctx.ui.key } }));
});

test('close(): a start still renewing the login is stopped too: closed resolves, and no job is made or written afterwards', async (t) => {
  const ctx = await setup(t, { token: null });
  const dir = path.join(ctx.scratch(), 'site');
  // The saved token has expired: a start renews it from the saved browser session, over the network.
  await saveAuth({ method: 'browser', token: makeJwt({ sub: '7', exp: PAST_EXP }), cookies: BROWSER_COOKIES }, path.join(ctx.home, 'auth.json'));
  const gate = holdRequests(ctx.mock, SESSION);
  // Its connection closes with the server, so the start may get no answer at all.
  const start = ctx.post('/api/jobs', { action: 'clone', projectId: 5, dir, git: false }).catch((err) => err);
  await waitFor(() => gate.count >= 1, { what: 'the start to wait on the login renewal' });
  assert.equal(ctx.ui.busy, true, 'the app asks before it quits');

  assert.equal(await within(ctx.ui.close('app quits'), 15_000, 'close()'), 'app quits');
  // The renewal answers only now, after the server closed: the start goes no further.
  gate.release();
  await waitFor(() => !ctx.ui.busy, { what: 'the stopped start to end' });
  await start;
  assert.equal(ctx.mock.requestsFor(VIEW).length + ctx.mock.requestsFor(LIST).length, 0, 'the project was never asked for');
  assert.equal(ctx.mock.requestsFor(READ).length, 0, 'nothing was downloaded');
  assert.equal(fs.existsSync(dir), false, 'nothing was written into the folder');
});

test('firstConnectMs: a server that no window connects to closes itself', async (t) => {
  const ctx = await setup(t, { token: null });
  await withLimits([300, 1200, 4800], async (firstConnectMs) => {
    const began = Date.now();
    const { ui, get } = await ctx.start({ firstConnectMs });
    const ping = await get('/api/ping').catch(() => null);
    // A ping answered after the limit cannot show that an API call is not a window.
    if (Date.now() - began >= firstConnectMs) return false;
    assert.equal(ping?.status, 200, 'an API call is not a window');
    const reason = await within(ui.closed, 15_000, 'the first-connect timeout');
    assert.equal(reason, 'không có cửa sổ giao diện nào kết nối');
    assert.ok(Date.now() - began >= firstConnectMs - 10, 'not before firstConnectMs');
    return true;
  });
});

test('firstConnectMs: a window that connects in time keeps the server open', async (t) => {
  const ctx = await setup(t, { token: null });
  await withLimits([500, 2000, 8000], async (firstConnectMs) => {
    const began = Date.now();
    const { ui, port, get } = await ctx.start({ firstConnectMs });
    const window = await connectBefore(port, ui.key, began, firstConnectMs);
    if (!window) return false;
    try {
      assert.equal(window.first?.event, 'state');
      await delay(firstConnectMs + 200);
      assert.equal((await get('/api/ping')).status, 200);
    } finally {
      window.events.close();
    }
    return true;
  });
});

test('idleShutdownMs: closes after the last window disconnects, but a reload in between keeps it open', async (t) => {
  const ctx = await setup(t, { token: null });
  await withLimits([400, 1600, 6400], async (idleShutdownMs) => {
    const { ui, port, get } = await ctx.start({ idleShutdownMs });
    const first = await openEvents(port, ui.key);
    assert.equal((await first.next()).event, 'state');
    const left = Date.now();
    first.close();
    // The reload: only a window back before the limit shows that it keeps the server open.
    const second = await connectBefore(port, ui.key, left, idleShutdownMs);
    if (!second) return false;
    try {
      assert.equal(second.first?.event, 'state');
      await delay(idleShutdownMs + 200);
      assert.equal((await get('/api/ping')).status, 200, 'a window is still connected');
    } finally {
      second.events.close();
    }
    assert.equal(await within(ui.closed, 15_000, 'the idle shutdown'), 'không còn cửa sổ giao diện nào mở');
    return true;
  });
});

test('idleShutdownMs: never closes during a download, only once it has ended', async (t) => {
  const ctx = await setup(t, { options: { idleShutdownMs: 100 } });
  const gate = holdReads(ctx.mock);
  const events = await openEvents(ctx.port, ctx.ui.key);
  const dir = path.join(ctx.scratch(), 'site');
  try {
    assert.equal((await events.next()).event, 'state');
    const started = await ctx.post('/api/jobs', { action: 'clone', projectId: 5, dir, git: false });
    assert.equal(started.status, 200, started.text);
    await waitFor(() => gate.count >= 1, { what: 'the clone to block on read-file' });
  } finally {
    events.close();
  }
  await delay(350);
  assert.equal(ctx.ui.busy, true);
  assert.equal((await ctx.get('/api/ping')).status, 200, 'still open while the download runs');
  gate.release();
  assert.equal(await within(ctx.ui.closed, 15_000, 'the idle shutdown'), 'không còn cửa sổ giao diện nào mở');
  assert.equal(readJson(path.join(dir, '.newzen', 'manifest.json')).complete, true, 'the download finished first');
});

/**
 * Starts a clone held on its listing by `gate` while one window is open, then closes that window:
 * the last one, which arms the idle shutdown. Resolves with { start }: the start's answer, a promise
 * (returned in an object, as an async function would wait for a promise it returns).
 */
async function startThenLeave(ctx, gate, dir) {
  const events = await openEvents(ctx.port, ctx.ui.key);
  try {
    assert.equal((await events.next()).event, 'state');
    const start = ctx.post('/api/jobs', { action: 'clone', projectId: 5, dir, git: false });
    await waitFor(() => gate.count >= 1, { what: 'the start to wait on the listing' });
    return { start };
  } finally {
    events.close();
  }
}

test('idleShutdownMs: never closes while a start is on its way to its job, only once the job has ended', async (t) => {
  const ctx = await setup(t, { options: { idleShutdownMs: 100 } });
  const gate = holdRequests(ctx.mock, LIST);
  const dir = path.join(ctx.scratch(), 'site');
  const { start } = await startThenLeave(ctx, gate, dir);
  await delay(350); // past the idle limit
  assert.equal(ctx.ui.busy, true);
  assert.equal((await ctx.get('/api/ping')).status, 200, 'still open while the start waits');
  gate.release();
  const started = await start;
  assert.equal(started.status, 200, started.text);
  assert.equal(await within(ctx.ui.closed, 15_000, 'the idle shutdown'), 'không còn cửa sổ giao diện nào mở');
  assert.equal(readJson(path.join(dir, '.newzen', 'manifest.json')).complete, true, 'the download ran first');
});

test('idleShutdownMs: a start that fails after the last window closed still lets the server close', async (t) => {
  const ctx = await setup(t, { options: { idleShutdownMs: 100 } });
  const gate = holdRequests(ctx.mock, LIST);
  ctx.config.listing = () => jsonSpec(errorEnvelope(403, 'Bạn không có quyền'), 403);
  const dir = path.join(ctx.scratch(), 'site');
  const { start } = await startThenLeave(ctx, gate, dir);
  await delay(350); // past the idle limit
  assert.equal(ctx.ui.busy, true);
  assert.equal((await ctx.get('/api/ping')).status, 200, 'still open while the start waits');
  gate.release();
  const refused = await start;
  assert.equal(refused.status, 403, refused.text);
  assert.equal(await within(ctx.ui.closed, 15_000, 'the idle shutdown'), 'không còn cửa sổ giao diện nào mở');
  assert.equal(fs.existsSync(dir), false);
});

test('shutdown: POST /api/shutdown answers, then closes the server', async (t) => {
  const ctx = await setup(t, { token: null });
  const res = await ctx.post('/api/shutdown');
  assert.equal(res.status, 200);
  assert.deepEqual(res.json, { ok: true });
  assert.equal(await within(ctx.ui.closed, 15_000, 'the shutdown'), 'đóng từ giao diện');
});

// ---------- events ----------

test('events: the stream starts with the state, then carries job and state updates', async (t) => {
  const ctx = await setup(t);
  const events = await openEvents(ctx.port, ctx.ui.key);
  try {
    assert.equal(events.res.status, 200);
    assert.match(events.res.headers.get('content-type'), /^text\/event-stream/);
    assert.equal(events.res.headers.get('cache-control'), 'no-store');
    const first = await events.next();
    assert.equal(first.event, 'state');
    assert.equal(events.retry, 2000);
    assert.equal(first.data.version, VERSION);
    assert.equal(first.data.auth.loggedIn, true);
    assert.equal(first.data.job, null);

    await ctx.post('/api/jobs/clear');
    assert.deepEqual(await events.next(), { event: 'job', data: null });
    await ctx.post('/api/login/cancel');
    assert.equal((await events.next()).event, 'state');

    const started = await ctx.post('/api/jobs', { action: 'clone', projectId: 5, dir: path.join(ctx.scratch(), 'site'), git: false });
    assert.equal(started.status, 200, started.text);
    const seen = [];
    while (!seen.some((e) => e.event === 'state' && e.data.job?.status === 'done')) {
      const next = await events.next();
      assert.ok(next, 'the stream stays open');
      seen.push(next);
    }
    assert.ok(seen.some((e) => e.event === 'job' && e.data.id === started.json.id && e.data.status === 'running'));
    const finished = seen.find((e) => e.event === 'job' && e.data.status === 'done');
    assert.ok(finished, 'a final job event precedes the state');
    assert.equal(finished.data.result.counts.added, 3);
  } finally {
    events.close();
  }
});

// ---------- login ----------

test('clipboard login: picks up the copied session, saves the login, and logout forgets it', async (t) => {
  const token = makeJwt({ sub: 'clip', exp: FAR_EXP });
  let reads = 0;
  const ctx = await setup(t, {
    token: null,
    config: projectConfig({ requireAuth: true, token }),
    options: {
      readClipboard: async () => {
        reads += 1;
        return `Pretty-print ☐\n${sessionText(token)}`;
      },
    },
  });
  assert.equal((await ctx.state()).auth.loggedIn, false);
  const authFile = path.join(ctx.home, 'auth.json');

  const res = await ctx.post('/api/login/clipboard', { open: false });
  assert.deepEqual(res.json, { ok: true });
  await waitFor(() => fs.existsSync(authFile), { what: 'the login to be saved' });
  const state = await waitFor(
    async () => {
      const current = await ctx.state();
      return current.auth.loggedIn && current.login.mode === null ? current : null;
    },
    { what: 'the UI to show the login' },
  );
  assert.ok(reads >= 1);
  assert.deepEqual(state.auth, { loggedIn: true, name: ACCOUNT, initials: 'MN', expiresAt: FAR_ISO, source: 'saved' });
  assert.deepEqual(state.login, { mode: null, message: null, error: null, startedAt: null });
  const saved = readJson(authFile);
  assert.equal(saved.token, token);
  assert.equal(saved.method, 'clipboard');
  assert.deepEqual(saved.user, { name: ACCOUNT });
  assert.ok(ctx.mock.requestsFor(ME).every((req) => req.authorization === `Bearer ${token}`));

  assert.deepEqual((await ctx.post('/api/login/cancel')).json, { ok: true });
  assert.deepEqual((await ctx.post('/api/logout')).json, { ok: true });
  assert.equal(fs.existsSync(authFile), false);
  assert.deepEqual((await ctx.state()).auth, { loggedIn: false });
});

test('clipboard login: ignores unrelated clipboard text, reports a rejected session, and can be cancelled', async (t) => {
  // Text shaped like another service's token, built at run time so that secret scanners skip it.
  let clipboard = `ghp_${'0'.repeat(36)}`;
  let reads = 0;
  const ctx = await setup(t, {
    token: null,
    config: projectConfig({ requireAuth: true, token: 'the-real-token' }),
    options: {
      readClipboard: async () => {
        reads += 1;
        return clipboard;
      },
    },
  });

  assert.equal((await ctx.post('/api/login/clipboard', { open: false })).status, 200);
  await waitFor(() => reads >= 1, { what: 'the clipboard to be read' });
  await delay(20);
  let state = await ctx.state();
  assert.equal(state.login.mode, 'clipboard');
  assert.match(state.login.message, /Đang chờ/);
  assert.equal(typeof state.login.startedAt, 'number');
  assert.equal(state.login.error, null);
  assert.equal(ctx.mock.requestsFor(ME).length, 0, 'text that is not a session is never sent to the API');

  clipboard = sessionText('a-token-the-api-rejects');
  assert.equal((await ctx.post('/api/login/clipboard', { open: false })).status, 200);
  state = await waitFor(
    async () => {
      const current = await ctx.state();
      return current.login.error ? current : null;
    },
    { what: 'the rejected session to be reported' },
  );
  assert.match(state.login.error, /không dùng được/);
  assert.match(state.login.error, /Token không hợp lệ/);
  assert.equal(state.login.mode, 'clipboard', 'the watch goes on after a rejected session');
  assert.deepEqual(ctx.mock.requestsFor(ME).map((req) => req.authorization), ['Bearer a-token-the-api-rejects']);
  assert.equal(fs.existsSync(path.join(ctx.home, 'auth.json')), false);

  assert.deepEqual((await ctx.post('/api/login/cancel')).json, { ok: true });
  state = await ctx.state();
  assert.deepEqual(state.login, { mode: null, message: null, error: null, startedAt: null });
  assert.equal(state.auth.loggedIn, false);
});

test('clipboard login: a clipboard that cannot be read counts as empty and the watch goes on', async (t) => {
  const token = makeJwt({ sub: 'clip', exp: FAR_EXP });
  let reads = 0;
  // When the watch asked for the clipboard. A later read waits until the test has seen the state
  // after the failed one: on a slow machine the next tick (1.5 s) could otherwise come first.
  const asked = [];
  let copy;
  const copied = new Promise((resolve) => (copy = resolve));
  const ctx = await setup(t, {
    token: null,
    config: projectConfig({ requireAuth: true, token }),
    options: {
      // Fails the first time (as the desktop app's reader can), then holds a copied session.
      readClipboard: async () => {
        asked.push(Date.now());
        if (asked.length > 1) await copied;
        reads += 1;
        if (reads === 1) throw new Error('clipboard is busy');
        return sessionText(token);
      },
    },
  });
  const authFile = path.join(ctx.home, 'auth.json');
  try {
    assert.equal((await ctx.post('/api/login/clipboard', { open: false })).status, 200);
    await delay(100);
    assert.equal(reads, 1);
    const waiting = await ctx.state();
    assert.equal(waiting.login.mode, 'clipboard', 'still waiting for a session');
    assert.equal(waiting.login.error, null, 'a failed read is not shown as an error');
    copy();
    // The next tick, 1.5 s later, reads the clipboard again and finds the session.
    const state = await waitFor(
      async () => {
        const current = await ctx.state();
        return current.auth.loggedIn && current.login.mode === null ? current : null;
      },
      { what: 'the login from the second read' },
    );
    assert.equal(reads, 2);
    assert.ok(asked[1] - asked[0] >= 1400, `read again ${asked[1] - asked[0]} ms after the failed read: at the next tick, not at once`);
    assert.equal(state.auth.name, ACCOUNT);
    assert.equal(readJson(authFile).token, token);
  } finally {
    // Stop the watch inside the test, so no later tick runs after it has ended.
    await ctx.post('/api/login/cancel');
  }
});

test('clipboard login: a rejected session reported while the state cannot be built leaves no unhandled rejection', async (t) => {
  const unhandled = trackUnhandledRejections(t);
  const ctx = await setup(t, {
    token: null,
    config: projectConfig({ requireAuth: true, token: 'the-real-token' }),
    options: { readClipboard: async () => sessionText('a-token-the-api-rejects') },
  });
  const authFile = path.join(ctx.home, 'auth.json');
  damageAuthFile(authFile);
  const failedPushes = countFailedPushes(t);
  // The check of the copied session waits for the test, which then knows the next push follows it.
  const check = holdRequests(ctx.mock, ME);
  const events = await openEvents(ctx.port, ctx.ui.key); // an open window: every change pushes the state to it
  try {
    const started = await ctx.post('/api/login/clipboard', { open: false });
    assert.deepEqual(started.json, { ok: true }, 'the watch starts; only the state push after it failed');
    await waitFor(() => check.count >= 1, { what: 'the copied session to be checked' });
    const before = failedPushes.count;
    check.release();
    // The watch reports the rejected session, then pushes the state, which fails.
    await waitFor(() => failedPushes.count > before, { what: 'the report of the rejected session' });
    assert.deepEqual(unhandled, []);
    const broken = await ctx.get('/api/state');
    assert.equal(broken.status, 500, 'the page still learns why there is no state');
    assert.match(broken.json.error, /Không đọc được/);

    fs.rmSync(authFile);
    const state = await ctx.state();
    assert.equal(state.login.mode, 'clipboard', 'the watch goes on');
    assert.match(state.login.error, /không dùng được/);
  } finally {
    await ctx.post('/api/login/cancel');
    events.close();
  }
  assert.deepEqual(unhandled, []);
});

test('auto login: a failure is shown with what the page offers instead, never a command', async (t) => {
  const ctx = await setup(t, { token: null });
  // NEWZEN_BROWSER asks for Cốc Cốc, and the folders it is looked for in are empty: no browser is ever started.
  const { env, found } = browserlessEnv(ctx.scratch('newzen-ui-no-browser-'));
  if (found.includes('coccoc')) {
    t.skip('Cốc Cốc is installed where this system always looks for it');
    return;
  }
  setEnvFor(t, { ...env, NEWZEN_BROWSER: 'coccoc' });
  // Where findBrowser() looks from now on, in this process, there is no Cốc Cốc to start.
  assert.equal(browserCandidates().coccoc.some((file) => fs.existsSync(file)), false, 'Cốc Cốc is out of sight');
  assert.deepEqual((await ctx.post('/api/login/auto', {})).json, { ok: true });
  const state = await waitFor(
    async () => {
      const current = await ctx.state();
      return current.login.error ? current : null;
    },
    { what: 'the login error' },
  );
  assert.equal(state.login.mode, null, 'the attempt is over');
  assert.equal(
    state.login.error,
    'Không thấy coccoc trên máy. Hãy dùng cách “Từ trình duyệt đang dùng” (bấm “Mở trang phiên & tự nhận”).',
  );
  assert.doesNotMatch(state.login.error, /newzen |--browser|--auto/);
  assert.equal(state.auth.loggedIn, false);
});

test('paste login: needs a token in the text, refuses one the API rejects, and saves a good one', async (t) => {
  const token = makeJwt({ sub: 'paste', exp: FAR_EXP });
  const ctx = await setup(t, { token: null, config: projectConfig({ requireAuth: true, token }) });
  const authFile = path.join(ctx.home, 'auth.json');

  const empty = await ctx.post('/api/login/paste', { text: 'hello' });
  assert.equal(empty.status, 400);
  assert.match(empty.json.error, /Không thấy token/);
  const rejected = await ctx.post('/api/login/paste', { text: sessionText('a-token-the-api-rejects') });
  assert.equal(rejected.status, 400);
  assert.equal(rejected.json.code, 'BAD_TOKEN');
  assert.equal(fs.existsSync(authFile), false);

  const accepted = await ctx.post('/api/login/paste', { text: sessionText(token) });
  assert.equal(accepted.status, 200, accepted.text);
  assert.equal(readJson(authFile).method, 'paste');
  assert.equal(readJson(authFile).token, token);
  const state = await ctx.state();
  assert.deepEqual(state.auth, { loggedIn: true, name: ACCOUNT, initials: 'MN', expiresAt: FAR_ISO, source: 'saved' });
});
