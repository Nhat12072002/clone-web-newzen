// Edge cases of the API client in src/api.mjs that test/api.test.mjs does not reach: the response and
// idle deadlines, cancellation, 401 handling and its hint, error envelopes, pagination limits, raw
// downloads and where the bearer token goes. Every request goes to a local mock server or to an
// in-process fake fetch; nothing here contacts a real host.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { getEventListeners, setMaxListeners } from 'node:events';
import { randomBytes } from 'node:crypto';
import { NewzenApi, ApiError, pageCount } from '../src/api.mjs';
import { USER_AGENT } from '../src/config.mjs';
import { MockServer, createApi, jsonSpec, redirect, errorEnvelope, UNAUTHORIZED_ENVELOPE } from './helpers/mock-api.mjs';
import { tmpDir, rmrf, makePng } from './helpers/util.mjs';

const ME = '/api/v1/web_portal/user/site/me';
const VIEW = '/api/v1/web_portal/project/site/view';
const LIST = '/api/v1/web_portal/project/project-path';
const READ = '/api/v1/web_portal/project/project-path/read-file';
const ASSET = '/api/v1/web_portal/project/project-media/get-public-asset';

// settings() reads these on every call. They point at a local stand-in for the whole file, so no
// default can reach the real api.newzensite.com or the user's saved login.
const ENV_KEYS = ['NEWZEN_HOME', 'NEWZEN_API_URL', 'NEWZEN_APP_URL', 'NEWZEN_TOKEN'];
const savedEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
let home;
let standIn;

before(async () => {
  home = tmpDir(null, 'newzen-api-edge-');
  standIn = await new MockServer().listen();
  process.env.NEWZEN_HOME = home;
  process.env.NEWZEN_API_URL = standIn.origin;
  process.env.NEWZEN_APP_URL = standIn.origin;
  delete process.env.NEWZEN_TOKEN;
});

after(async () => {
  try {
    assert.equal(standIn?.requests.length ?? 0, 0, 'no test may fall back to the default API URL');
  } finally {
    await standIn?.close();
    rmrf(home);
    for (const key of ENV_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
  }
});

/**
 * A MockServer whose handler writes the raw response itself, so a test can hold back the headers,
 * stop half-way through a body or cut the connection. handler(req, res, n): n counts requests from 1.
 */
class RawServer extends MockServer {
  constructor(handler) {
    super();
    this.handler = handler;
  }

  _onRequest(req, res) {
    const url = new URL(req.url, this.origin);
    this.requests.push({
      pathname: url.pathname,
      query: Object.fromEntries(url.searchParams),
      authorization: req.headers.authorization ?? null,
      headers: req.headers,
    });
    this.handler(req, res, this.requests.length);
  }
}

/** Response header for the raw servers: no keep-alive socket may outlive a test. */
const CLOSE = { connection: 'close' };

async function rawServer(t, handler) {
  const server = await new RawServer(handler).listen();
  t.after(() => server.close());
  return server;
}

async function apiServer(t, config = {}) {
  const server = await createApi(config);
  t.after(() => server.close());
  return server;
}

async function plainServer(t) {
  const server = await new MockServer().listen();
  t.after(() => server.close());
  return server;
}

const pageOf = (url) => Number(url.searchParams.get('page') ?? 1);
const listingPage = (paths, lastPage) => jsonSpec({ status: true, data: { data: paths.map((path) => ({ path })), last_page: lastPage } });

// ---- deadlines: timeoutMs (until the headers) and idleMs (between body chunks) ----

test('timeoutMs: a server that never sends the headers fails fast with a NETWORK timeout error', async (t) => {
  const server = await rawServer(t, () => {}); // takes the request, never answers
  const api = new NewzenApi({ token: 't', apiUrl: server.origin, retries: 0, timeoutMs: 100, idleMs: 30_000 });
  const started = performance.now();
  await assert.rejects(api.me(), (err) => {
    assert.ok(err instanceof ApiError);
    assert.equal(err.code, 'NETWORK');
    assert.match(err.message, /quá thời gian chờ phản hồi/);
    assert.ok(err.message.includes(ME), err.message);
    assert.equal(err.url, `${server.origin}${ME}`);
    return true;
  });
  // Far from the 60 s default, with room for a busy machine to be slow.
  assert.ok(performance.now() - started < 10_000, 'the 100 ms option applies, not the 60 s default');
  // On a busy machine the deadline can pass before the server has even read the request.
  assert.ok(server.requests.length <= 1, 'retries: 0 sends no second request');
});

test('idleMs: headers followed by a stalled body fail with the idle "no data" error, not the header timeout', async (t) => {
  const server = await rawServer(t, (req, res) => {
    res.writeHead(200, { 'content-type': 'application/json', ...CLOSE });
    res.write('{"status":true,"data":'); // then silence
  });
  const api = new NewzenApi({ token: 't', apiUrl: server.origin, retries: 0, timeoutMs: 30_000, idleMs: 100 });
  const started = performance.now();
  await assert.rejects(api.me(), (err) => {
    assert.ok(err instanceof ApiError);
    assert.equal(err.code, 'NETWORK');
    assert.match(err.message, /Mất kết nối khi đang tải/);
    assert.match(err.message, /quá thời gian chờ dữ liệu/);
    return true;
  });
  assert.ok(performance.now() - started < 10_000, 'the 100 ms idle limit applies, not the 60 s default');
  assert.equal(server.requests.length, 1);
});

/**
 * A fetch stand-in that answers 200 at once, then delivers `chunks` one every `everyMs` ms. Like fetch,
 * it errors the body with the abort reason when init.signal aborts. No socket is involved, so a busy
 * machine cannot delay a chunk past the client's own timers.
 */
function drippingFetch(chunks, everyMs) {
  return async (url, init) => {
    let timer = null;
    const body = new ReadableStream({
      start(controller) {
        let next = 0;
        timer = setInterval(() => {
          if (next < chunks.length) {
            controller.enqueue(new Uint8Array(chunks[next]));
            next += 1;
          } else {
            clearInterval(timer);
            controller.close();
          }
        }, everyMs);
        init.signal?.addEventListener(
          'abort',
          () => {
            clearInterval(timer);
            try {
              controller.error(init.signal.reason);
            } catch {}
          },
          { once: true },
        );
      },
      cancel() {
        clearInterval(timer);
      },
    });
    return new Response(body, { status: 200, headers: { 'content-type': 'application/octet-stream' } });
  };
}

test('idleMs and timeoutMs: a slow but steady body succeeds even when the whole transfer outlasts both', async () => {
  const chunks = Array.from({ length: 12 }, (_, i) => Buffer.from(`chunk-${i};`));
  const api = new NewzenApi({ token: 't', apiUrl: standIn.origin, retries: 0, timeoutMs: 150, idleMs: 150, fetch: drippingFetch(chunks, 30) });
  const started = performance.now();
  const res = await api.readFile(1, 'video.mp4');
  const elapsed = performance.now() - started;
  assert.ok(Buffer.isBuffer(res.bytes));
  assert.ok(res.bytes.equals(Buffer.concat(chunks)));
  assert.ok(elapsed > 150, `the transfer took ${Math.round(elapsed)} ms, longer than either limit`);
});

test('idleMs: a stalled body is retried and the complete body of the retry is returned', async (t) => {
  const server = await rawServer(t, (req, res, n) => {
    res.writeHead(200, { 'content-type': 'application/json', ...CLOSE });
    if (n === 1) res.write('{"status":true,'); // the first attempt stalls half-way
    else res.end(JSON.stringify({ status: true, data: { user: { username: 'second-try' } } }));
  });
  const api = new NewzenApi({ token: 't', apiUrl: server.origin, retries: 1, timeoutMs: 30_000, idleMs: 100 });
  const me = await api.me();
  assert.equal(me.username, 'second-try');
  assert.equal(server.requests.length, 2);
});

test('readBody: a connection cut half-way through the body is a NETWORK error, never a short file', async (t) => {
  let inFlight = null;
  const server = await rawServer(t, (req, res) => {
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': '1000', ...CLOSE });
    res.write(Buffer.alloc(10, 0x41));
    inFlight = res;
  });
  // Cut only once the client holds the headers, so the failure happens while the body is read.
  const cutAfterHeaders = async (url, init) => {
    const res = await globalThis.fetch(url, init);
    inFlight.destroy();
    return res;
  };
  const api = new NewzenApi({ token: 't', apiUrl: server.origin, retries: 0, idleMs: 30_000, fetch: cutAfterHeaders });
  await assert.rejects(api.readFile(1, 'cut.bin'), (err) => {
    assert.ok(err instanceof ApiError);
    assert.equal(err.code, 'NETWORK');
    assert.match(err.message, /Mất kết nối khi đang tải/);
    return true;
  });
});

// ---- cancellation through the AbortSignal ----

// A retry would first wait at least 500 ms (backoff), so a prompt rejection also proves there was none.
const PROMPT_MS = 400;

test('signal: an abort while waiting for the headers rejects with ABORTED at once and is never retried', async (t) => {
  const ac = new AbortController();
  let abortedAt = 0;
  const server = await rawServer(t, () => {
    abortedAt = performance.now();
    ac.abort(); // the request has arrived; give up on it
  });
  const api = new NewzenApi({ token: 't', apiUrl: server.origin, retries: 3, timeoutMs: 30_000 });
  await assert.rejects(api.readFile(1, 'a.txt', { signal: ac.signal }), (err) => {
    assert.ok(err instanceof ApiError);
    assert.equal(err.code, 'ABORTED');
    return true;
  });
  const lag = performance.now() - abortedAt;
  assert.ok(lag < PROMPT_MS, `rejected ${Math.round(lag)} ms after the abort`);
  assert.equal(server.requests.length, 1);
});

test('signal: an abort while the body streams rejects with ABORTED at once, not NETWORK, and is never retried', async (t) => {
  const ac = new AbortController();
  const server = await rawServer(t, (req, res) => {
    res.writeHead(200, { 'content-type': 'video/mp4', ...CLOSE });
    res.write(Buffer.alloc(64, 1)); // part of the body, then silence
  });
  let abortedAt = 0;
  const abortAfterHeaders = async (url, init) => {
    const res = await globalThis.fetch(url, init);
    setTimeout(() => {
      abortedAt = performance.now();
      ac.abort();
    }, 30);
    return res;
  };
  const api = new NewzenApi({ token: 't', apiUrl: server.origin, retries: 3, idleMs: 30_000, fetch: abortAfterHeaders });
  await assert.rejects(api.getPublicAsset(1, 'clip.mp4', { signal: ac.signal }), (err) => {
    assert.ok(err instanceof ApiError);
    assert.equal(err.code, 'ABORTED');
    return true;
  });
  assert.ok(abortedAt > 0, 'the abort came after the headers');
  const lag = performance.now() - abortedAt;
  assert.ok(lag < PROMPT_MS, `rejected ${Math.round(lag)} ms after the abort`);
  assert.equal(server.requests.length, 1);
});

test('signal: an abort that lands while a retry is pending stops without sending the retry', async (t) => {
  const server = await plainServer(t);
  server.route('/busy.png', () => ({ status: 503, headers: { 'retry-after': '0.3' }, contentType: 'text/plain', body: 'bận' }));
  const ac = new AbortController();
  const abortOnBusy = async (url, init) => {
    const res = await globalThis.fetch(url, init);
    if (res.status === 503) ac.abort(); // the client now waits before its retry
    return res;
  };
  const api = new NewzenApi({ token: 't', apiUrl: standIn.origin, retries: 3, fetch: abortOnBusy });
  await assert.rejects(api.fetchPublic(`${server.origin}/busy.png`, { signal: ac.signal }), (err) => {
    assert.ok(err instanceof ApiError);
    assert.equal(err.code, 'ABORTED');
    return true;
  });
  assert.equal(server.requestsFor('/busy.png').length, 1);
});

test('signal: an abort during the wait before a retry takes effect at once, not when the wait ends', async (t) => {
  const server = await plainServer(t);
  server.route('/busy.png', () => ({ status: 503, headers: { 'retry-after': '0.8' }, contentType: 'text/plain', body: 'bận' }));
  const ac = new AbortController();
  let abortedAt = 0;
  const abortWhileWaiting = async (url, init) => {
    const res = await globalThis.fetch(url, init);
    if (res.status === 503) {
      setTimeout(() => {
        abortedAt = performance.now();
        ac.abort();
      }, 50);
    }
    return res;
  };
  const api = new NewzenApi({ token: 't', apiUrl: standIn.origin, retries: 3, fetch: abortWhileWaiting });
  await assert.rejects(api.fetchPublic(`${server.origin}/busy.png`, { signal: ac.signal }), (err) => {
    assert.ok(err instanceof ApiError);
    assert.equal(err.code, 'ABORTED');
    return true;
  });
  assert.ok(abortedAt > 0, 'the abort came during the wait');
  const lag = performance.now() - abortedAt;
  assert.ok(lag < PROMPT_MS, `the abort took ${Math.round(lag)} ms to stop an 800 ms retry wait`);
  assert.equal(server.requestsFor('/busy.png').length, 1, 'the retry is never sent');
});

test('signal: the wait before a retry leaves no timer and no abort listener behind, whether it runs out or is aborted', async () => {
  const ac = new AbortController();
  const { signal } = ac;
  const listeners = () => getEventListeners(signal, 'abort').length;
  const timers = () => process.getActiveResourcesInfo().filter((type) => type === 'Timeout').length;
  // In-process responses: no socket, so no timer but the client's own is involved.
  const busy = (seconds) => new Response('bận', { status: 503, headers: { 'content-type': 'text/plain', 'retry-after': String(seconds) } });
  const done = () => new Response('xong', { status: 200, headers: { 'content-type': 'text/plain' } });

  // A short wait that runs out: the retry is sent, and only the request in flight listens to the signal.
  const seen = [];
  const busyOnce = async () => {
    seen.push(listeners());
    return seen.length === 1 ? busy(0.02) : done();
  };
  const api = new NewzenApi({ token: 't', apiUrl: standIn.origin, retries: 3, fetch: busyOnce });
  assert.equal((await api.readFile(1, 'a.txt', { signal })).bytes.toString('utf8'), 'xong');
  assert.deepEqual(seen, [1, 1], 'the finished wait no longer listens');
  assert.equal(listeners(), 0);

  // A 30 s wait that is aborted: rejected at once, its timer cleared.
  const before = timers();
  let abortedAt = 0;
  const busyThenAbort = async () => {
    setTimeout(() => {
      abortedAt = performance.now();
      ac.abort();
    }, 30);
    return busy(30);
  };
  const waiting = new NewzenApi({ token: 't', apiUrl: standIn.origin, retries: 3, fetch: busyThenAbort });
  await assert.rejects(waiting.readFile(1, 'a.txt', { signal }), (err) => {
    assert.ok(err instanceof ApiError);
    assert.equal(err.code, 'ABORTED');
    return true;
  });
  assert.ok(abortedAt > 0 && performance.now() - abortedAt < PROMPT_MS, 'rejected as soon as the signal fired');
  assert.equal(listeners(), 0, 'no listener left on the signal');
  assert.ok(timers() <= before, `${timers()} timers left, ${before} before the request: the 30 s wait is still pending`);
});

test('signal: downloads waiting to retry (after a 503 or a broken body) do not double the listeners on the signal they share', async () => {
  const ac = new AbortController();
  const { signal } = ac;
  setMaxListeners(10, signal); // Node 18's limit for an AbortSignal (newer Node sets none, so it is set here)
  const warnings = [];
  const onWarning = (warning) => warnings.push(warning.name);
  process.on('warning', onWarning);
  try {
    // Six downloads (the default concurrency) all fail once, half with a 503 and half with a body
    // that breaks off, so all six wait for their retry at the same time.
    const seen = [];
    const calls = new Map();
    const failOnce = async (url) => {
      seen.push(getEventListeners(signal, 'abort').length);
      calls.set(url, (calls.get(url) ?? 0) + 1);
      if (calls.get(url) > 1) return new Response('xong', { status: 200, headers: { 'content-type': 'text/plain' } });
      if (calls.size % 2) return new Response('bận', { status: 503, headers: { 'content-type': 'text/plain', 'retry-after': '0.05' } });
      const broken = new ReadableStream({ start: (controller) => controller.error(new Error('mất kết nối')) });
      return new Response(broken, { status: 200, headers: { 'content-type': 'text/plain' } });
    };
    const api = new NewzenApi({ token: 't', apiUrl: standIn.origin, retries: 3, fetch: failOnce });
    const names = ['a', 'b', 'c', 'd', 'e', 'f'].map((name) => `${name}.txt`);
    const bodies = await Promise.all(names.map((name) => api.readFile(1, name, { signal })));
    assert.deepEqual(
      bodies.map((body) => body.bytes.toString('utf8')),
      names.map(() => 'xong'),
    );
    assert.equal(seen.length, 12, 'each download was retried once');
    assert.ok(Math.max(...seen) <= 6, `${Math.max(...seen)} listeners for 6 downloads (${seen})`);
    assert.equal(getEventListeners(signal, 'abort').length, 0);
    await new Promise((resolve) => setImmediate(resolve)); // a warning is emitted on the next tick
    assert.deepEqual(
      warnings.filter((name) => name === 'MaxListenersExceededWarning'),
      [],
    );
  } finally {
    process.off('warning', onWarning);
  }
});

test('signal: an already-aborted signal stops every download method before any request is made', async (t) => {
  const server = await apiServer(t, { items: [{ path: 'a.txt' }], content: { 'a.txt': 'A' }, asset: { 'b.png': makePng() } });
  const api = new NewzenApi({ token: 't', apiUrl: server.origin });
  const signal = AbortSignal.abort();
  const calls = {
    listFiles: () => api.listFiles(1, { signal }),
    readFile: () => api.readFile(1, 'a.txt', { signal }),
    getPublicAsset: () => api.getPublicAsset(1, 'b.png', { signal }),
    fetchPublic: () => api.fetchPublic(`${server.origin}/cdn/b.png`, { signal }),
  };
  for (const [name, call] of Object.entries(calls)) {
    await assert.rejects(call(), (err) => {
      assert.ok(err instanceof ApiError, name);
      assert.equal(err.code, 'ABORTED', name);
      return true;
    });
  }
  assert.equal(server.requests.length, 0);
});

test('signal: one signal shared by many requests holds one listener per request in flight and none after', async (t) => {
  const server = await apiServer(t, { listing: (url) => listingPage([`p${pageOf(url)}`], 3), content: { 'a.txt': 'A' } });
  server.route('/cdn/hop.png', () => redirect('/cdn/logo.png', 302));
  server.route('/cdn/logo.png', () => ({ body: makePng(), contentType: 'image/png' }));
  const ac = new AbortController();
  const { signal } = ac;
  const listeners = () => getEventListeners(signal, 'abort').length;
  const during = [];
  const sampling = (url, init) => {
    during.push(listeners());
    return globalThis.fetch(url, init);
  };
  const api = new NewzenApi({ token: 't', apiUrl: server.origin, retries: 0, fetch: sampling });

  await api.listFiles(1, { signal });
  assert.equal(listeners(), 0, 'after listFiles (3 pages)');
  await api.readFile(1, 'a.txt', { signal });
  assert.equal(listeners(), 0, 'after readFile');
  await assert.rejects(api.readFile(1, 'missing.txt', { signal }), { code: 'NOT_FOUND' });
  assert.equal(listeners(), 0, 'after an HTTP error');
  await api.fetchPublic(`${server.origin}/cdn/hop.png`, { signal });
  assert.equal(listeners(), 0, 'after a redirect');
  server.enqueue(ASSET, jsonSpec(UNAUTHORIZED_ENVELOPE, 401));
  await assert.rejects(api.getPublicAsset(1, 'b.png', { signal }), { code: 'UNAUTHORIZED' });
  assert.equal(listeners(), 0, 'after a 401');

  assert.equal(during.length, 3 + 1 + 1 + 2 + 1);
  assert.ok(
    during.every((count) => count === 1),
    `listeners seen while fetching: ${during.join(',')}`,
  );
  assert.equal(signal.aborted, false);
});

// ---- 401: the login is no longer accepted ----

test('UNAUTHORIZED: HTTP 401 with no way to refresh carries the unauthorizedHint and sends one request', async (t) => {
  const server = await apiServer(t, { requireAuth: true, token: 'good' });
  const hint = 'Đăng nhập lại trong cửa sổ NewZen Clone.';
  const api = new NewzenApi({ token: 'bad', apiUrl: server.origin, unauthorizedHint: hint, retries: 3 });
  await assert.rejects(api.viewProject(7), (err) => {
    assert.ok(err instanceof ApiError);
    assert.equal(err.code, 'UNAUTHORIZED');
    assert.equal(err.status, 401);
    assert.ok(err.message.includes(hint), err.message);
    return true;
  });
  assert.equal(server.requestsFor(VIEW).length, 1);
});

test('UNAUTHORIZED: a refresh that throws, returns nothing or returns the same token is not retried', async (t) => {
  const server = await apiServer(t, { requireAuth: true, token: 'good' });
  const outcomes = {
    throws: async () => {
      throw new Error('cookie hết hạn');
    },
    'returns null': async () => null,
    'returns the rejected token': async () => 'bad',
  };
  for (const [label, refresh] of Object.entries(outcomes)) {
    let calls = 0;
    const hint = `gợi ý: ${label}`;
    const api = new NewzenApi({
      token: 'bad',
      apiUrl: server.origin,
      unauthorizedHint: hint,
      onUnauthorized: () => {
        calls += 1;
        return refresh();
      },
    });
    const sent = server.requestsFor(ME).length;
    await assert.rejects(api.me(), (err) => {
      assert.equal(err.code, 'UNAUTHORIZED', label);
      assert.ok(err.message.includes(hint), `${label}: ${err.message}`);
      return true;
    });
    assert.equal(calls, 1, `${label}: one refresh attempt`);
    assert.equal(server.requestsFor(ME).length - sent, 1, `${label}: the rejected token is not sent again`);
    assert.equal(api.token, 'bad', label);
  }
});

test('UNAUTHORIZED: an HTTP-200 envelope with code 401, as a number or a string, carries the hint', async (t) => {
  const server = await apiServer(t);
  const hint = 'Token trong NEWZEN_TOKEN bị từ chối.';
  const api = new NewzenApi({ token: 't', apiUrl: server.origin, unauthorizedHint: hint });
  for (const code of [401, '401']) {
    const envelope = { ...UNAUTHORIZED_ENVELOPE, code };
    server.enqueue(ME, jsonSpec(envelope, 200));
    await assert.rejects(api.me(), (err) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.code, 'UNAUTHORIZED', `code ${JSON.stringify(code)}`);
      assert.equal(err.status, 200);
      assert.ok(err.message.includes(hint), err.message);
      assert.deepEqual(err.body, envelope);
      return true;
    });
  }
  // Without a hint the message names no way to log in again: the command line and the UI each add their own.
  for (const status of [200, 401]) {
    server.enqueue(ME, jsonSpec(UNAUTHORIZED_ENVELOPE, status));
    const plain = new NewzenApi({ token: 't', apiUrl: server.origin });
    await assert.rejects(plain.me(), (err) => {
      assert.equal(err.code, 'UNAUTHORIZED', `HTTP ${status}`);
      assert.equal(err.message, 'Phiên đăng nhập đã hết hạn hoặc token sai (401).', `HTTP ${status}`);
      return true;
    });
  }
});

test('UNAUTHORIZED: an HTTP-200 envelope with code 401 also tries onUnauthorized once, like HTTP 401', async (t) => {
  const server = await apiServer(t, { me: { username: 'refreshed' } });
  server.enqueue(ME, jsonSpec(UNAUTHORIZED_ENVELOPE, 200));
  let refreshed = 0;
  const api = new NewzenApi({
    token: 'stale',
    apiUrl: server.origin,
    onUnauthorized: async () => {
      refreshed += 1;
      return 'fresh';
    },
  });
  const me = await api.me();
  assert.equal(me.username, 'refreshed');
  assert.equal(refreshed, 1);
  assert.deepEqual(
    server.requestsFor(ME).map((req) => req.authorization),
    ['Bearer stale', 'Bearer fresh'],
  );
  assert.equal(api.token, 'fresh');
});

test('UNAUTHORIZED: one refresh per request across HTTP 401 and 200 envelopes with code 401, never a loop', async (t) => {
  // Without the queued answers the route would succeed, so a third request would make the call resolve.
  const server = await apiServer(t, { me: { username: 'never reached' } });
  const hint = 'Đăng nhập lại trong cửa sổ NewZen Clone.';
  const cases = {
    'envelope, then envelope': [jsonSpec(UNAUTHORIZED_ENVELOPE, 200), jsonSpec(UNAUTHORIZED_ENVELOPE, 200)],
    'HTTP 401, then envelope': [jsonSpec(UNAUTHORIZED_ENVELOPE, 401), jsonSpec(UNAUTHORIZED_ENVELOPE, 200)],
    'envelope, then HTTP 401': [jsonSpec(UNAUTHORIZED_ENVELOPE, 200), jsonSpec(UNAUTHORIZED_ENVELOPE, 401)],
  };
  for (const [label, answers] of Object.entries(cases)) {
    for (const answer of answers) server.enqueue(ME, answer);
    let refreshed = 0;
    const api = new NewzenApi({
      token: 'stale',
      apiUrl: server.origin,
      unauthorizedHint: hint,
      onUnauthorized: async () => {
        refreshed += 1;
        return `fresh-${refreshed}`;
      },
    });
    const sent = server.requestsFor(ME).length;
    await assert.rejects(api.me(), (err) => {
      assert.ok(err instanceof ApiError, label);
      assert.equal(err.code, 'UNAUTHORIZED', label);
      assert.ok(err.message.includes(hint), `${label}: ${err.message}`);
      return true;
    });
    assert.equal(refreshed, 1, `${label}: one refresh attempt`);
    const authorizations = server.requestsFor(ME).slice(sent).map((req) => req.authorization);
    assert.deepEqual(authorizations, ['Bearer stale', 'Bearer fresh-1'], `${label}: one retry with the fresh token`);
  }
});

test('fetchPublic: a 401 from a public URL is a plain HTTP error and never refreshes the login', async (t) => {
  const cdn = await plainServer(t);
  cdn.route('/private.png', () => jsonSpec(UNAUTHORIZED_ENVELOPE, 401));
  let refreshed = 0;
  const api = new NewzenApi({
    token: 't',
    apiUrl: standIn.origin,
    retries: 3,
    unauthorizedHint: 'Đăng nhập lại.',
    onUnauthorized: async () => {
      refreshed += 1;
      return 'fresh';
    },
  });
  await assert.rejects(api.fetchPublic(`${cdn.origin}/private.png`), (err) => {
    assert.ok(err instanceof ApiError);
    assert.equal(err.code, 'HTTP');
    assert.equal(err.status, 401);
    assert.ok(!err.message.includes(api.unauthorizedHint), err.message);
    assert.ok(!err.message.includes('hết hạn'), err.message);
    return true;
  });
  assert.equal(refreshed, 0);
  assert.equal(api.token, 't');
  assert.equal(cdn.requestsFor('/private.png').length, 1);
});

// ---- error messages taken from the API's envelope ----

test('API envelope: the message comes from the envelope with control and bidi characters escaped', async (t) => {
  const server = await apiServer(t);
  const envelope = errorEnvelope(422, 'Lỗi\u001b[2J\r\nGIẢ MẠO\u0007‮txt.exe');
  server.enqueue(ME, jsonSpec(envelope, 200));
  const api = new NewzenApi({ token: 't', apiUrl: server.origin });
  await assert.rejects(api.me(), (err) => {
    assert.ok(err instanceof ApiError);
    assert.equal(err.code, 'API');
    assert.equal(err.status, 200);
    assert.equal(err.message, 'Lỗi\\u001b[2J\\u000d\\u000aGIẢ MẠO\\u0007\\u202etxt.exe');
    assert.doesNotMatch(err.message, /[\u0000-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩]/);
    assert.deepEqual(err.body, envelope);
    return true;
  });
});

test('API envelope: messages, list and field-map shapes are joined, with a fallback when there is no text', async (t) => {
  const server = await apiServer(t);
  const api = new NewzenApi({ token: 't', apiUrl: server.origin });
  const fallback = `API báo lỗi (${ME})`;
  const cases = [
    [{ status: false, messages: 'chỉ có messages' }, 'chỉ có messages'],
    [{ status: false, message: null, messages: 'dự phòng\u0000' }, 'dự phòng\\u0000'],
    [{ status: false, message: ['một', 'hai\n'] }, 'một; hai\\u000a'],
    [{ status: false, message: { name: ['bắt buộc', 'quá dài'], slug: 'đã tồn tại' } }, 'bắt buộc; quá dài; đã tồn tại'],
    [{ status: false, message: '' }, fallback],
    [{ status: false, code: 500 }, fallback],
  ];
  for (const [body, expected] of cases) {
    server.enqueue(ME, jsonSpec(body, 200));
    await assert.rejects(api.me(), (err) => {
      assert.equal(err.code, 'API', JSON.stringify(body));
      assert.equal(err.message, expected, JSON.stringify(body));
      return true;
    });
  }
});

test('HTTP errors: the status picks the code, and only a strict JSON envelope adds its escaped message', async (t) => {
  const server = await apiServer(t);
  const api = new NewzenApi({ token: 't', apiUrl: server.origin, retries: 0 });
  const forbidden = errorEnvelope(403, 'Không có quyền\u001b[31m');
  const cases = [
    { spec: jsonSpec(forbidden, 403), code: 'FORBIDDEN', status: 403, body: forbidden, message: `HTTP 403 — Không có quyền\\u001b[31m (${VIEW})` },
    { spec: jsonSpec(errorEnvelope(422, 'Sai dữ liệu'), 422), code: 'HTTP', status: 422, message: `HTTP 422 — Sai dữ liệu (${VIEW})` },
    { spec: jsonSpec(errorEnvelope(500, 'Máy chủ lỗi'), 500), code: 'HTTP', status: 500, message: `HTTP 500 — Máy chủ lỗi (${VIEW})` },
    // Not the API's envelope (it has a key the envelope never has): no detail is added.
    {
      spec: jsonSpec({ status: false, message: 'chi tiết nội bộ', trace: '#0 Foo.php(12)' }, 400),
      code: 'HTTP',
      status: 400,
      body: null,
      message: `HTTP 400 (${VIEW})`,
    },
    // An envelope served as text/plain is not parsed.
    {
      spec: { status: 400, contentType: 'text/plain', body: JSON.stringify(errorEnvelope(400, 'văn bản')) },
      code: 'HTTP',
      status: 400,
      body: null,
      message: `HTTP 400 (${VIEW})`,
    },
  ];
  for (const expected of cases) {
    server.enqueue(VIEW, expected.spec);
    await assert.rejects(api.viewProject(7), (err) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.code, expected.code, expected.message);
      assert.equal(err.status, expected.status);
      assert.equal(err.message, expected.message);
      if ('body' in expected) assert.deepEqual(err.body, expected.body);
      return true;
    });
  }
  assert.equal(server.requestsFor(VIEW).length, cases.length, 'retries: 0 sends each request once');
});

// ---- retries and redirects ----

test('retries: a server that stays busy gets exactly retries + 1 attempts, then the HTTP error', async (t) => {
  const server = await plainServer(t);
  server.route(ME, () => ({
    status: 503,
    headers: { 'retry-after': '0.02' },
    contentType: 'application/json',
    body: errorEnvelope(503, 'Đang bảo trì'),
  }));
  const api = new NewzenApi({ token: 't', apiUrl: server.origin, retries: 2 });
  await assert.rejects(api.me(), (err) => {
    assert.equal(err.code, 'HTTP');
    assert.equal(err.status, 503);
    assert.match(err.message, /Đang bảo trì/);
    return true;
  });
  assert.equal(server.requestsFor(ME).length, 3);
});

test('retries: a network failure that persists becomes a NETWORK error naming its cause', async () => {
  let calls = 0;
  const refused = async () => {
    calls += 1;
    throw new TypeError('fetch failed', { cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }) });
  };
  const api = new NewzenApi({ token: 't', apiUrl: standIn.origin, retries: 0, fetch: refused });
  await assert.rejects(api.readFile(1, 'a.txt'), (err) => {
    assert.ok(err instanceof ApiError);
    assert.equal(err.code, 'NETWORK');
    assert.match(err.message, /ECONNREFUSED/);
    assert.ok(err.message.includes(READ), err.message);
    return true;
  });
  assert.equal(calls, 1);
});

test('send: a redirect loop stops after 6 requests and a redirect without Location fails; neither is retried', async (t) => {
  const server = await plainServer(t);
  server.route('/loop', () => redirect('/loop', 302));
  server.route('/nowhere', () => ({ status: 302, headers: {} }));
  const api = new NewzenApi({ token: 't', apiUrl: server.origin, retries: 3 });
  await assert.rejects(api.request(`${server.origin}/loop`), (err) => {
    assert.ok(err instanceof ApiError);
    assert.equal(err.code, 'BAD_RESPONSE');
    assert.match(err.message, /Quá nhiều lần chuyển hướng/);
    return true;
  });
  assert.equal(server.requestsFor('/loop').length, 6);
  await assert.rejects(api.request(`${server.origin}/nowhere`), (err) => {
    assert.ok(err instanceof ApiError);
    assert.equal(err.code, 'BAD_RESPONSE');
    assert.equal(err.status, 302);
    assert.match(err.message, /không có địa chỉ đích/);
    return true;
  });
  assert.equal(server.requestsFor('/nowhere').length, 1);
});

// ---- listFiles pagination ----

test('listFiles: stops after page 2 when the server ignores ?page= and repeats page 1', async (t) => {
  const server = await apiServer(t, { listing: () => listingPage(['index.html', 'assets/'], 50) });
  const api = new NewzenApi({ token: 't', apiUrl: server.origin });
  const items = await api.listFiles(1);
  assert.deepEqual(
    items.map((item) => item.path),
    ['index.html', 'assets/'],
  );
  assert.equal(server.requestsFor(LIST).length, 2);
});

test('listFiles: a page that repeats earlier paths adds only the new ones, and paging goes on to last_page', async (t) => {
  const pages = { 1: ['a', 'b'], 2: ['b', 'c'], 3: ['c', 'd'] };
  const server = await apiServer(t, { listing: (url) => listingPage(pages[pageOf(url)] ?? ['beyond-last-page'], 3) });
  const api = new NewzenApi({ token: 't', apiUrl: server.origin });
  const items = await api.listFiles(42);
  assert.deepEqual(
    items.map((item) => item.path),
    ['a', 'b', 'c', 'd'],
  );
  assert.deepEqual(
    server.requestsFor(LIST).map((req) => req.query),
    [
      { id: '10', project_id: '42' },
      { id: '10', project_id: '42', page: '2' },
      { id: '10', project_id: '42', page: '3' },
    ],
  );
});

test('listFiles: an unreadable later page throws BAD_RESPONSE instead of returning a short list', async (t) => {
  const odd = { status: true, data: { rows: 'không phải danh sách' } };
  const server = await apiServer(t, { listing: (url) => (pageOf(url) === 2 ? jsonSpec(odd) : listingPage([`p${pageOf(url)}`], 3)) });
  const api = new NewzenApi({ token: 't', apiUrl: server.origin });
  await assert.rejects(api.listFiles(1), (err) => {
    assert.ok(err instanceof ApiError);
    assert.equal(err.code, 'BAD_RESPONSE');
    assert.match(err.message, /2\/3/);
    assert.deepEqual(err.body, odd);
    return true;
  });
  assert.equal(server.requestsFor(LIST).length, 2, 'page 3 is never asked for');
});

test('listFiles: a later page that fails over HTTP or is not JSON rejects the whole listing', async (t) => {
  let failing = null;
  const server = await apiServer(t, { listing: (url) => (pageOf(url) === 1 ? listingPage(['a'], 2) : failing) });
  const api = new NewzenApi({ token: 't', apiUrl: server.origin, retries: 0 });
  const cases = [
    [jsonSpec(errorEnvelope(404, 'hết trang'), 404), 'NOT_FOUND'],
    [jsonSpec(errorEnvelope(500, 'lỗi máy chủ'), 500), 'HTTP'],
    [{ body: '<html>bảo trì</html>', contentType: 'text/html' }, 'BAD_RESPONSE'],
  ];
  for (const [spec, code] of cases) {
    failing = spec;
    await assert.rejects(api.listFiles(1), (err) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.code, code);
      return true;
    });
  }
  assert.equal(server.requestsFor(LIST).length, cases.length * 2);
});

test('listFiles: an abort while a later page loads rejects with ABORTED and asks for no further page', async (t) => {
  const ac = new AbortController();
  const server = await apiServer(t, {
    listing: (url) => {
      if (pageOf(url) === 2) ac.abort();
      return listingPage([`p${pageOf(url)}`], 5);
    },
  });
  const api = new NewzenApi({ token: 't', apiUrl: server.origin, retries: 3 });
  await assert.rejects(api.listFiles(1, { signal: ac.signal }), (err) => {
    assert.ok(err instanceof ApiError);
    assert.equal(err.code, 'ABORTED');
    return true;
  });
  assert.deepEqual(
    server.requestsFor(LIST).map((req) => req.query.page ?? '1'),
    ['1', '2'],
  );
});

test('listFiles: never asks for more than 1000 pages, however large last_page claims to be', async () => {
  let calls = 0;
  // In-process responses: a thousand round trips through a socket would make the test slow.
  const endless = async (url) => {
    calls += 1;
    if (calls > 1000) throw new Error('asked for more than 1000 pages'); // fail instead of running for ever
    const page = Number(new URL(url).searchParams.get('page') ?? 1);
    const body = { status: true, data: { data: [{ path: `f${page}.txt` }], last_page: 1e9 } };
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const api = new NewzenApi({ token: 't', apiUrl: standIn.origin, retries: 0, fetch: endless });
  const items = await api.listFiles(1);
  assert.equal(calls, 1000);
  assert.equal(items.length, 1000);
  assert.equal(items.at(-1).path, 'f1000.txt');
});

test('pageCount: caps the page count at 1000 and reads the other paginator shapes', () => {
  assert.equal(pageCount({ data: { last_page: 1e9 } }), 1000);
  assert.equal(pageCount({ data: { last_page: '4' } }), 4);
  assert.equal(pageCount({ data: { last_page: 2.9 } }), 2);
  assert.equal(pageCount({ data: { _meta: { pageCount: 6 } } }), 6);
  assert.equal(pageCount({ data: { meta: { last_page: 7 } } }), 7);
});

// ---- raw downloads ----

test('readFile and getPublicAsset return the body as a raw Buffer, byte for byte', async (t) => {
  const allBytes = Buffer.from(Array.from({ length: 256 }, (_, i) => i));
  const big = randomBytes(3 * 1024 * 1024 + 7); // arrives in many chunks
  // A project file that happens to look like an error envelope is content: raw mode never parses it.
  const envelopeLike = Buffer.from(JSON.stringify(errorEnvelope(500, 'chỉ là nội dung file')));
  const server = await apiServer(t, {
    content: {
      'bin/all-bytes.dat': { body: allBytes, contentType: 'application/octet-stream' },
      'data/error-like.json': { body: envelopeLike, contentType: 'application/json' },
      'empty.txt': { body: Buffer.alloc(0), contentType: 'text/plain' },
      'no-content.txt': { status: 204, headers: {} },
    },
    asset: { 'img/big.png': { body: big, contentType: 'image/png' } },
  });
  const api = new NewzenApi({ token: 't', apiUrl: server.origin });

  const bin = await api.readFile(3, 'bin/all-bytes.dat');
  assert.ok(Buffer.isBuffer(bin.bytes));
  assert.ok(bin.bytes.equals(allBytes));
  assert.equal(bin.contentType, 'application/octet-stream');
  assert.equal(bin.status, 200);

  const json = await api.readFile(3, 'data/error-like.json');
  assert.ok(Buffer.isBuffer(json.bytes));
  assert.ok(json.bytes.equals(envelopeLike));
  assert.match(json.contentType, /json/);

  for (const name of ['empty.txt', 'no-content.txt']) {
    const empty = await api.readFile(3, name);
    assert.ok(Buffer.isBuffer(empty.bytes), name);
    assert.equal(empty.bytes.length, 0, name);
  }

  const image = await api.getPublicAsset(3, 'img/big.png');
  assert.ok(Buffer.isBuffer(image.bytes));
  assert.equal(image.bytes.length, big.length);
  assert.ok(image.bytes.equals(big));
  assert.equal(image.contentType, 'image/png');
});

test('readFile and getPublicAsset send the project id and the exact path, special characters included', async (t) => {
  const odd = 'thư mục/ảnh 100% đẹp+mới & cũ=#1?.png';
  const server = await apiServer(t, { content: { [odd]: 'văn bản' }, asset: { [odd]: makePng() } });
  const api = new NewzenApi({ token: 't', apiUrl: server.origin });
  assert.equal((await api.readFile(9, odd)).bytes.toString('utf8'), 'văn bản');
  assert.ok((await api.getPublicAsset(9, odd)).bytes.equals(makePng()));
  assert.deepEqual(server.requestsFor(READ)[0].query, { project_id: '9', path_file: odd });
  assert.deepEqual(server.requestsFor(ASSET)[0].query, { project_id: '9', path: odd });
});

// ---- where the bearer token goes ----

test('API calls carry the bearer token, the User-Agent and a JSON Accept header', async (t) => {
  const server = await apiServer(t, { items: [{ path: 'a.txt' }], content: { 'a.txt': 'A' }, asset: { 'b.png': makePng() } });
  const api = new NewzenApi({ token: 'header.payload.sig', apiUrl: server.origin });
  await api.viewProject(5);
  await api.listFiles(5);
  await api.readFile(5, 'a.txt');
  await api.getPublicAsset(5, 'b.png');
  assert.deepEqual(
    server.requests.map((req) => req.pathname),
    [VIEW, LIST, READ, ASSET],
  );
  for (const req of server.requests) {
    assert.equal(req.authorization, 'Bearer header.payload.sig', req.pathname);
    assert.equal(req.headers['user-agent'], USER_AGENT, req.pathname);
    assert.match(req.headers.accept, /application\/json/, req.pathname);
  }
});

test('API calls without a token send no Authorization header at all', async (t) => {
  const server = await apiServer(t, { content: { 'a.txt': 'A' } });
  for (const token of [undefined, null, '']) {
    await new NewzenApi({ token, apiUrl: server.origin }).readFile(1, 'a.txt');
  }
  assert.equal(server.requests.length, 3);
  for (const req of server.requests) assert.equal(req.authorization, null);
});

test('fetchPublic: no bearer, even for a URL on the API origin or a public URL that redirects into it', async (t) => {
  const server = await apiServer(t);
  server.route('/media/logo.png', () => ({ body: makePng(), contentType: 'image/png' }));
  const cdn = await plainServer(t);
  cdn.route('/cdn/logo.png', () => redirect(`${server.origin}/media/logo.png`, 302));
  const api = new NewzenApi({ token: 'secret', apiUrl: server.origin });

  assert.ok((await api.fetchPublic(`${server.origin}/media/logo.png`)).bytes.equals(makePng()));
  assert.ok((await api.fetchPublic(`${cdn.origin}/cdn/logo.png`)).bytes.equals(makePng()));

  const hits = [...cdn.requestsFor('/cdn/logo.png'), ...server.requestsFor('/media/logo.png')];
  assert.equal(hits.length, 3);
  for (const hit of hits) assert.equal(hit.authorization, null);
});

test('constructor: apiUrl defaults to NEWZEN_API_URL without trailing slashes', async (t) => {
  const server = await apiServer(t, { me: { username: 'từ biến môi trường' } });
  const previous = process.env.NEWZEN_API_URL;
  process.env.NEWZEN_API_URL = `${server.origin}///`;
  t.after(() => {
    if (previous === undefined) delete process.env.NEWZEN_API_URL;
    else process.env.NEWZEN_API_URL = previous;
  });
  const api = new NewzenApi({ token: 't' });
  assert.equal(api.apiUrl, server.origin);
  assert.equal(api.apiOrigin, server.origin);
  assert.equal((await api.me()).username, 'từ biến môi trường');
  assert.equal(server.requestsFor(ME)[0].authorization, 'Bearer t');
  // url() joins onto a base path and leaves out null and undefined parameters.
  assert.equal(
    new NewzenApi({ apiUrl: 'http://127.0.0.1:9/base//' }).url('/x', { a: 1, b: null, c: undefined, d: 'ü &' }),
    'http://127.0.0.1:9/base/x?a=1&d=%C3%BC+%26',
  );
});
