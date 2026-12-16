import test from 'node:test';
import assert from 'node:assert/strict';
import { NewzenApi, extractList, pageCount, asErrorEnvelope, errorEnvelopeIn } from '../src/api.mjs';
import { MockServer, createApi, jsonSpec, redirect, UNAUTHORIZED_ENVELOPE } from './helpers/mock-api.mjs';

const ME = '/api/v1/web_portal/user/site/me';
const LIST = '/api/v1/web_portal/project/project-path';

// ---- pure helpers ----

test('asErrorEnvelope: recognizes the Yii2 error shape only', () => {
  assert.ok(asErrorEnvelope(UNAUTHORIZED_ENVELOPE));
  assert.equal(asErrorEnvelope({ status: true, data: 'x' }), null);
  assert.equal(asErrorEnvelope({ foo: 1 }), null);
  assert.equal(asErrorEnvelope([1, 2]), null);
  assert.equal(asErrorEnvelope(null), null);
});

test('errorEnvelopeIn: only parses JSON content types', () => {
  const body = Buffer.from(JSON.stringify(UNAUTHORIZED_ENVELOPE));
  assert.ok(errorEnvelopeIn(body, 'application/json'));
  assert.equal(errorEnvelopeIn(body, 'text/plain'), null);
});

test('extractList: finds the array under common wrappers', () => {
  assert.deepEqual(extractList({ data: { data: [1, 2] } }), [1, 2]);
  assert.deepEqual(extractList({ data: { items: [3] } }), [3]);
  assert.deepEqual(extractList({ data: [4] }), [4]);
  assert.deepEqual(extractList({ items: [5] }), [5]);
  assert.deepEqual(extractList([6]), [6]);
  assert.equal(extractList({ weird: true }), null);
});

test('pageCount: reads last_page and defaults to 1', () => {
  assert.equal(pageCount({ data: { last_page: 3 } }), 3);
  assert.equal(pageCount({ data: { data: [] } }), 1);
  assert.equal(pageCount({ data: [] }), 1);
  assert.equal(pageCount({ data: { pageCount: 5 } }), 5);
});

// ---- live client against the mock ----

async function withServer(server, fn) {
  try {
    return await fn(server);
  } finally {
    await server.close();
  }
}

test('request: me() returns the data envelope', async () => {
  const server = await createApi({ me: { name: 'Ada', email: 'a@b.c' } });
  await withServer(server, async () => {
    const api = new NewzenApi({ token: 't', apiUrl: server.origin });
    const me = await api.me();
    assert.equal(me.name, 'Ada');
    const req = server.requestsFor(ME)[0];
    assert.equal(req.authorization, 'Bearer t');
    assert.equal(req.method, 'GET');
  });
});

test('request: retries on 503 then 429 then succeeds', async () => {
  const server = await createApi({ me: { name: 'Zed' } });
  server.enqueue(ME, jsonSpec({ status: false, data: [], message: 'busy', messages: 'busy', code: 503 }, 503));
  server.enqueue(ME, { status: 429, headers: { 'retry-after': '1' }, body: 'slow down', contentType: 'text/plain' });
  await withServer(server, async () => {
    const api = new NewzenApi({ token: 't', apiUrl: server.origin, retries: 3 });
    const me = await api.me();
    assert.equal(me.name, 'Zed');
    assert.equal(server.requestsFor(ME).length, 3);
  });
});

test('request: retries on a network error then succeeds', async () => {
  const server = await createApi({ me: { name: 'Net' } });
  await withServer(server, async () => {
    let calls = 0;
    const flaky = (url, opts) => {
      calls += 1;
      if (calls === 1) {
        const e = new Error('socket hang up');
        e.cause = { code: 'ECONNRESET' };
        return Promise.reject(e);
      }
      return globalThis.fetch(url, opts);
    };
    const api = new NewzenApi({ token: 't', apiUrl: server.origin, retries: 3, fetch: flaky });
    const me = await api.me();
    assert.equal(me.name, 'Net');
    assert.ok(calls >= 2);
  });
});

test('request: 401 triggers one refresh then a single successful retry', async () => {
  const server = await createApi({ me: { name: 'Fresh' }, requireAuth: true, token: 'good' });
  await withServer(server, async () => {
    let refreshed = 0;
    const api = new NewzenApi({
      token: 'stale',
      apiUrl: server.origin,
      onUnauthorized: async () => {
        refreshed += 1;
        return 'good';
      },
    });
    const me = await api.me();
    assert.equal(me.name, 'Fresh');
    assert.equal(refreshed, 1);
    assert.equal(server.requestsFor(ME).length, 2);
  });
});

test('request: a persistent 401 refreshes only once then throws UNAUTHORIZED', async () => {
  const server = await createApi({ requireAuth: true, token: 'never-matches' });
  await withServer(server, async () => {
    let refreshed = 0;
    const api = new NewzenApi({
      token: 'stale',
      apiUrl: server.origin,
      onUnauthorized: async () => {
        refreshed += 1;
        return 'still-wrong';
      },
    });
    await assert.rejects(() => api.me(), (e) => e.code === 'UNAUTHORIZED');
    assert.equal(refreshed, 1);
    assert.equal(server.requestsFor(ME).length, 2); // original + one retry
  });
});

test('request: concurrent 401s share a single refresh', async () => {
  const server = await createApi({ me: { name: 'Shared' }, requireAuth: true, token: 'good' });
  await withServer(server, async () => {
    let refreshed = 0;
    const api = new NewzenApi({
      token: 'stale',
      apiUrl: server.origin,
      onUnauthorized: async () => {
        refreshed += 1;
        await new Promise((r) => setTimeout(r, 20));
        return 'good';
      },
    });
    const results = await Promise.all([api.me(), api.me(), api.me()]);
    assert.equal(refreshed, 1);
    for (const r of results) assert.equal(r.name, 'Shared');
  });
});

test('send: Authorization is NOT sent across a cross-origin redirect', async () => {
  const other = await new MockServer().listen();
  other.route('/landing', () => jsonSpec({ status: true, data: { landed: true } }));
  const api2 = other; // alias
  const server = await createApi({});
  server.enqueue(ME, () => redirect(`${api2.origin}/landing`, 302));
  await withServer(server, async () => {
    try {
      const api = new NewzenApi({ token: 'secret', apiUrl: server.origin });
      const me = await api.me();
      assert.deepEqual(me, { landed: true });
      const first = server.requestsFor(ME)[0];
      assert.equal(first.authorization, 'Bearer secret', 'API origin should get the bearer');
      const landed = other.requestsFor('/landing')[0];
      assert.equal(landed.authorization, null, 'other origin must NOT get the bearer');
    } finally {
      await other.close();
    }
  });
});

test('fetchPublic: no Authorization is ever sent to a public URL', async () => {
  const cdn = await new MockServer().listen();
  cdn.route('/asset.bin', () => ({ body: Buffer.from('BINARY'), contentType: 'application/octet-stream' }));
  const server = await createApi({});
  await withServer(server, async () => {
    try {
      const api = new NewzenApi({ token: 'secret', apiUrl: server.origin });
      const res = await api.fetchPublic(`${cdn.origin}/asset.bin`);
      assert.equal(res.bytes.toString(), 'BINARY');
      assert.equal(cdn.requestsFor('/asset.bin')[0].authorization, null);
    } finally {
      await cdn.close();
    }
  });
});

test('send: same-origin redirect keeps the bearer', async () => {
  const server = await createApi({ me: { name: 'Hop' } });
  server.enqueue(ME, () => redirect('/api/v1/web_portal/user/site/me', 307));
  await withServer(server, async () => {
    const api = new NewzenApi({ token: 'keep', apiUrl: server.origin });
    const me = await api.me();
    assert.equal(me.name, 'Hop');
    const reqs = server.requestsFor(ME);
    assert.equal(reqs.length, 2);
    assert.equal(reqs[1].authorization, 'Bearer keep');
  });
});

// ---- listFiles response shapes ----

async function listWith(body) {
  const server = await createApi({ listing: body });
  return server;
}

test('listFiles: data.data array', async () => {
  const server = await listWith({ status: true, data: { data: [{ path: 'a' }, { path: 'b' }] } });
  await withServer(server, async () => {
    const api = new NewzenApi({ token: 't', apiUrl: server.origin });
    const items = await api.listFiles(1);
    assert.equal(items.length, 2);
  });
});

test('listFiles: top-level data array', async () => {
  const server = await listWith({ data: [{ path: 'a' }] });
  await withServer(server, async () => {
    const api = new NewzenApi({ token: 't', apiUrl: server.origin });
    assert.equal((await api.listFiles(1)).length, 1);
  });
});

test('listFiles: items array', async () => {
  const server = await listWith({ items: [{ path: 'a' }, { path: 'b' }, { path: 'c' }] });
  await withServer(server, async () => {
    const api = new NewzenApi({ token: 't', apiUrl: server.origin });
    assert.equal((await api.listFiles(1)).length, 3);
  });
});

test('listFiles: paginated last_page concatenates pages', async () => {
  const server = await createApi({
    listing: (url) => {
      const page = Number(url.searchParams.get('page') || 1);
      const data = page === 1 ? [{ path: 'p1a' }, { path: 'p1b' }] : [{ path: 'p2a' }];
      return jsonSpec({ status: true, data: { data, last_page: 2 } });
    },
  });
  await withServer(server, async () => {
    const api = new NewzenApi({ token: 't', apiUrl: server.origin });
    const items = await api.listFiles(1);
    assert.deepEqual(
      items.map((i) => i.path),
      ['p1a', 'p1b', 'p2a'],
    );
  });
});

test('listFiles: unrecognized shape throws BAD_RESPONSE', async () => {
  const server = await listWith({ nope: true });
  await withServer(server, async () => {
    const api = new NewzenApi({ token: 't', apiUrl: server.origin });
    await assert.rejects(() => api.listFiles(1), (e) => e.code === 'BAD_RESPONSE');
  });
});

test('request: HTTP 404 becomes a NOT_FOUND ApiError with the envelope message', async () => {
  const server = await createApi({});
  server.enqueue('/api/v1/web_portal/project/site/view', jsonSpec({ status: false, data: [], message: 'no such project', messages: 'no such project', code: 404 }, 404));
  await withServer(server, async () => {
    const api = new NewzenApi({ token: 't', apiUrl: server.origin });
    await assert.rejects(
      () => api.viewProject(1),
      (e) => e.code === 'NOT_FOUND' && /no such project/.test(e.message),
    );
  });
});

test('request: a non-JSON body for a JSON endpoint throws BAD_RESPONSE', async () => {
  const server = await createApi({});
  server.enqueue(ME, { body: '<html>oops</html>', contentType: 'text/html' });
  await withServer(server, async () => {
    const api = new NewzenApi({ token: 't', apiUrl: server.origin });
    await assert.rejects(() => api.me(), (e) => e.code === 'BAD_RESPONSE');
  });
});

test('request: an HTTP-200 error envelope with code 401 maps to UNAUTHORIZED', async () => {
  const server = await createApi({});
  server.enqueue(ME, jsonSpec(UNAUTHORIZED_ENVELOPE, 200));
  await withServer(server, async () => {
    const api = new NewzenApi({ token: 't', apiUrl: server.origin });
    await assert.rejects(() => api.me(), (e) => e.code === 'UNAUTHORIZED');
  });
});
