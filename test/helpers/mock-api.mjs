// Reusable mock of the NewZenSite web-portal API and the next-auth session endpoint.
// node:http on 127.0.0.1 only. No side effects at import: exports functions/classes only.
import http from 'node:http';
import { once } from 'node:events';

/** The Yii2-style error envelope the real backend returns (e.g. on 401). */
export const UNAUTHORIZED_ENVELOPE = {
  status: false,
  data: [],
  messages: 'Your request was made with invalid credentials.',
  message: 'Your request was made with invalid credentials.',
  code: 401,
};

export const errorEnvelope = (code, message) => ({ status: false, data: [], message, messages: message, code });

/** A response spec: { status?, contentType?, headers?, body? }. body: Buffer | string | object(JSON). */
export function jsonSpec(obj, status = 200) {
  return { status, contentType: 'application/json; charset=utf-8', body: obj };
}
export function redirect(location, status = 302) {
  return { status, headers: { location } };
}

// A response spec is marked by a `body` or `headers` key. A plain data object (including an API
// envelope, which has its own `status` field) is sent as a JSON body, never mistaken for a spec.
function toSpec(value) {
  if (value == null) return { status: 404, contentType: 'application/json', body: errorEnvelope(404, 'not found') };
  if (Buffer.isBuffer(value) || typeof value === 'string') return { body: value };
  if (typeof value === 'object' && ('body' in value || 'headers' in value)) return value;
  return { body: value };
}

function normalize(spec) {
  const { status = 200, headers = {}, body, contentType } = spec;
  let buf;
  let ct = contentType;
  if (Buffer.isBuffer(body)) {
    buf = body;
    ct ??= 'application/octet-stream';
  } else if (typeof body === 'string') {
    buf = Buffer.from(body, 'utf8');
    ct ??= 'text/plain; charset=utf-8';
  } else if (body === undefined) {
    buf = Buffer.alloc(0);
  } else {
    buf = Buffer.from(JSON.stringify(body), 'utf8');
    ct ??= 'application/json; charset=utf-8';
  }
  const out = { ...headers };
  if (ct && !Object.keys(out).some((k) => k.toLowerCase() === 'content-type')) out['content-type'] = ct;
  // Close each connection so the client's fetch pool keeps no keep-alive sockets alive,
  // which would otherwise stop the per-file test process from exiting.
  if (!Object.keys(out).some((k) => k.toLowerCase() === 'connection')) out.connection = 'close';
  return { status, headers: out, buf };
}

/** Low-level recording server. Per-path one-shot queues take precedence over routes. */
export class MockServer {
  constructor() {
    this.requests = [];
    this.queues = new Map();
    this.routes = new Map();
    this.sockets = new Set();
    this.server = http.createServer((req, res) => this._onRequest(req, res));
    this.server.on('connection', (s) => {
      this.sockets.add(s);
      s.on('close', () => this.sockets.delete(s));
    });
  }

  async listen() {
    this.server.listen(0, '127.0.0.1');
    await once(this.server, 'listening');
    this.port = this.server.address().port;
    this.origin = `http://127.0.0.1:${this.port}`;
    return this;
  }

  route(pathname, handler) {
    this.routes.set(pathname, handler);
    return this;
  }

  enqueue(pathname, spec) {
    if (!this.queues.has(pathname)) this.queues.set(pathname, []);
    this.queues.get(pathname).push(spec);
    return this;
  }

  requestsFor(pathname) {
    return this.requests.filter((r) => r.pathname === pathname);
  }

  async close() {
    for (const s of this.sockets) s.destroy();
    this.server.close();
    await once(this.server, 'close').catch(() => {});
  }

  _onRequest(req, res) {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const url = new URL(req.url, this.origin);
      const rec = {
        method: req.method,
        url: req.url,
        pathname: url.pathname,
        headers: req.headers,
        authorization: req.headers.authorization ?? null,
        cookie: req.headers.cookie ?? null,
        query: Object.fromEntries(url.searchParams),
        body: Buffer.concat(chunks),
      };
      this.requests.push(rec);
      let spec;
      const q = this.queues.get(url.pathname);
      if (q && q.length) spec = q.shift();
      else if (this.routes.has(url.pathname)) spec = this.routes.get(url.pathname);
      if (typeof spec === 'function') spec = spec({ req, url, rec, server: this });
      const { status, headers, buf } = normalize(toSpec(spec));
      res.writeHead(status, headers);
      res.end(buf);
    });
  }
}

const LIST = '/api/v1/web_portal/project/project-path';
const READ = '/api/v1/web_portal/project/project-path/read-file';
const ASSET = '/api/v1/web_portal/project/project-media/get-public-asset';
const VIEW = '/api/v1/web_portal/project/site/view';
const ME = '/api/v1/web_portal/user/site/me';
const SESSION = '/api/auth/session';

/**
 * High-level API mock. `config` fields are read live on every request, so a test can mutate
 * config.content between a clone and a pull. Returns a listening MockServer.
 */
export async function createApi(config = {}) {
  const server = new MockServer();
  const authed = (req) => !config.requireAuth || req.headers.authorization === `Bearer ${config.token}`;
  const guard = (req, make) => (authed(req) ? make() : jsonSpec(UNAUTHORIZED_ENVELOPE, 401));

  server.route(LIST, ({ req, url }) =>
    guard(req, () => {
      if (typeof config.listing === 'function') return config.listing(url, req);
      if (config.listing != null) return jsonSpec(config.listing); // a full listing body
      return jsonSpec({ status: true, data: { data: config.items ?? [] } });
    }),
  );
  server.route(READ, ({ req, url }) =>
    guard(req, () => {
      const p = url.searchParams.get('path_file');
      const map = config.content ?? {};
      if (!(p in map)) return jsonSpec(errorEnvelope(404, `no content for ${p}`), 404);
      return toSpec(map[p]);
    }),
  );
  server.route(ASSET, ({ req, url }) =>
    guard(req, () => {
      const p = url.searchParams.get('path');
      const map = config.asset ?? {};
      if (!(p in map)) return jsonSpec(errorEnvelope(404, `no asset for ${p}`), 404);
      return toSpec(map[p]);
    }),
  );
  server.route(VIEW, ({ req }) => guard(req, () => jsonSpec({ status: true, data: config.view ?? { name: 'Demo', slug: 'demo' } })));
  server.route(ME, ({ req }) => guard(req, () => jsonSpec({ status: true, data: config.me ?? { name: 'Test User', email: 't@example.com' } })));
  server.route(SESSION, ({ req }) => {
    const cookie = req.headers.cookie ?? '';
    if (typeof config.session === 'function') return toSpec(config.session(cookie, req));
    if (config.session != null) return toSpec(config.session);
    if (!/session-token/i.test(cookie)) return jsonSpec({});
    const headers = {};
    if (config.rollCookie) headers['set-cookie'] = Array.isArray(config.rollCookie) ? config.rollCookie : [config.rollCookie];
    return {
      headers,
      contentType: 'application/json; charset=utf-8',
      body: {
        user: {
          name: config.sessionUser?.name ?? 'Browser User',
          email: config.sessionUser?.email ?? 'b@example.com',
          token: config.sessionToken ?? 'session-token-value',
        },
        expires: config.sessionExpires ?? '2099-01-01T00:00:00.000Z',
      },
    };
  });

  await server.listen();
  return server;
}
