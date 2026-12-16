import { settings, USER_AGENT } from './config.mjs';
import { ApiError } from './errors.mjs';
import { log, clean } from './ui.mjs';

export { ApiError };

const RETRY_STATUS = new Set([408, 425, 429, 500, 502, 503, 504, 520, 521, 522, 523, 524]);
const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);
const ENVELOPE_KEYS = new Set(['status', 'code', 'data', 'message', 'messages', 'errors', 'name', 'type']);

const backoff = (attempt) => Math.min(8000, 500 * 2 ** attempt) + Math.floor(Math.random() * 250);
const isJsonType = (contentType) => /\bjson\b/i.test(contentType || '');
const timeoutError = (what) => Object.assign(new Error(`quá thời gian chờ ${what}`), { name: 'TimeoutError' });
const abortedError = () => new ApiError('Đã huỷ', { code: 'ABORTED' });
/** The UNAUTHORIZED message, ended by the hint the caller gave (none by default: each front end words its own). */
const unauthorizedMessage = (hint) => ['Phiên đăng nhập đã hết hạn hoặc token sai (401).', hint].filter(Boolean).join(' ');

/**
 * Waits `ms` before a retry (Retry-After can ask for 30 s). When `signal` aborts, rejects at once
 * with the ABORTED error instead of finishing the wait; either way no timer or listener is left.
 */
function sleep(ms, signal = null) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortedError());
      return;
    }
    let timer = null;
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortedError());
    };
    timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function shortUrl(url) {
  try {
    return new URL(url).pathname;
  } catch {
    return String(url);
  }
}

/** The API's own error body, e.g. {"status":false,"data":[],"message":"...","messages":"...","code":401}. */
export function asErrorEnvelope(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  if (value.status !== false) return null;
  if (!('message' in value) && !('messages' in value)) return null;
  return Object.keys(value).every((key) => ENVELOPE_KEYS.has(key)) ? value : null;
}

/** The message of an error envelope, made safe to print. */
export function envelopeMessage(envelope) {
  const message = envelope?.message ?? envelope?.messages;
  if (typeof message === 'string') return clean(message);
  if (Array.isArray(message)) return clean(message.join('; '));
  if (message && typeof message === 'object') return clean(Object.values(message).flat().join('; '));
  return null;
}

/** Returns the error envelope inside a raw JSON body, or null when the body is anything else. */
export function errorEnvelopeIn(bytes, contentType) {
  if (!isJsonType(contentType)) return null;
  try {
    return asErrorEnvelope(JSON.parse(bytes.toString('utf8')));
  } catch {
    return null;
  }
}

/** Finds the array of files in a listing response, whatever wrapper the API put around it. */
export function extractList(body) {
  for (const candidate of [body?.data?.data, body?.data?.items, body?.data, body?.items, body]) {
    if (Array.isArray(candidate)) return candidate;
  }
  return null;
}

/** Number of pages a paginated listing reports (1 when it is not paginated). */
export function pageCount(body) {
  const data = body?.data;
  if (!data || typeof data !== 'object' || Array.isArray(data)) return 1;
  const pages = Number(data.last_page ?? data.pageCount ?? data._meta?.pageCount ?? data.meta?.last_page ?? 1);
  return Number.isFinite(pages) && pages > 1 ? Math.min(Math.floor(pages), 1000) : 1;
}

/** Aborts `controller` when `signal` aborts. Returns a function that undoes the link. */
function linkSignal(signal, controller) {
  if (!signal) return () => {};
  const onAbort = () => controller.abort(abortedError());
  if (signal.aborted) onAbort();
  else signal.addEventListener('abort', onAbort, { once: true });
  return () => signal.removeEventListener('abort', onAbort);
}

/**
 * Reads a response body. There is no deadline for the whole transfer (a large video on a slow
 * line can take minutes); instead the transfer fails when no data arrives for `idleMs`.
 */
async function readBody(res, controller, idleMs) {
  if (!res.body) return Buffer.alloc(0);
  const reader = res.body.getReader();
  const chunks = [];
  let size = 0;
  let timer = null;
  const arm = () => {
    clearTimeout(timer);
    timer = setTimeout(() => controller.abort(timeoutError('dữ liệu')), idleMs);
  };
  try {
    arm();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
      size += value.byteLength;
      arm();
    }
  } finally {
    clearTimeout(timer);
  }
  return Buffer.concat(chunks, size);
}

/**
 * Read-only client for the NewZenSite web-portal API (the same endpoints the dashboard's Files page calls).
 * The bearer token is only ever sent to the API's own origin, never to redirect targets or public file URLs.
 */
export class NewzenApi {
  constructor({
    token,
    apiUrl = settings().apiUrl,
    onUnauthorized = null,
    unauthorizedHint = '',
    retries = 3,
    timeoutMs = 60_000,
    idleMs = 60_000,
    fetch: fetchImpl = globalThis.fetch,
  } = {}) {
    this.token = token;
    this.apiUrl = String(apiUrl).replace(/\/+$/, '');
    this.apiOrigin = new URL(this.apiUrl).origin;
    this.onUnauthorized = onUnauthorized;
    this.unauthorizedHint = unauthorizedHint;
    this.retries = retries;
    this.timeoutMs = timeoutMs;
    this.idleMs = idleMs;
    this.fetchImpl = fetchImpl;
    this.refreshing = null;
  }

  url(pathname, params = {}) {
    const url = new URL(this.apiUrl + pathname);
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
    }
    return url.href;
  }

  /**
   * One GET, following redirects by hand so the Authorization header never leaves the API origin.
   * `timeoutMs` covers the wait for the response headers only. Returns { res, controller, done }.
   */
  async send(url, auth, signal) {
    let current = url;
    for (let hop = 0; hop <= 5; hop += 1) {
      const headers = { 'User-Agent': USER_AGENT, Accept: 'application/json, text/plain, */*' };
      if (auth && this.token && new URL(current).origin === this.apiOrigin) headers.Authorization = `Bearer ${this.token}`;
      log.debug('GET', current, headers.Authorization ? '(bearer)' : '');
      const controller = new AbortController();
      const unlink = linkSignal(signal, controller);
      const timer = setTimeout(() => controller.abort(timeoutError('phản hồi')), this.timeoutMs);
      let res;
      try {
        res = await this.fetchImpl(current, { headers, redirect: 'manual', signal: controller.signal });
      } catch (err) {
        unlink();
        throw controller.signal.reason ?? err;
      } finally {
        clearTimeout(timer);
      }
      if (!REDIRECT_STATUS.has(res.status)) return { res, controller, done: unlink };
      const location = res.headers.get('location');
      await res.body?.cancel().catch(() => {});
      unlink();
      if (!location) throw new ApiError(`Chuyển hướng không có địa chỉ đích (${shortUrl(url)})`, { status: res.status, url, code: 'BAD_RESPONSE' });
      current = new URL(location, current).href;
    }
    throw new ApiError(`Quá nhiều lần chuyển hướng (${shortUrl(url)})`, { url, code: 'BAD_RESPONSE' });
  }

  /** Swaps in a fresh token once, shared by every request that hit 401 with the same old token. */
  async refreshToken(usedToken) {
    if (this.token !== usedToken) return true;
    if (!this.onUnauthorized) return false;
    if (!this.refreshing) {
      this.refreshing = Promise.resolve()
        .then(() => this.onUnauthorized())
        .catch(() => null)
        .then((fresh) => {
          this.refreshing = null;
          if (fresh && fresh !== this.token) {
            this.token = fresh;
            return true;
          }
          return false;
        });
    }
    return this.refreshing;
  }

  /**
   * GET with retries on network errors, 429 and 5xx. Returns parsed JSON, or with `raw` the body bytes.
   * Throws ApiError; code UNAUTHORIZED means the token is no longer accepted, ABORTED that `signal` fired.
   */
  async request(url, { raw = false, auth = true, signal = null } = {}) {
    let attempt = 0;
    let refreshed = false;
    const retryWait = async (ms) => {
      await sleep(ms, signal);
      if (signal?.aborted) throw abortedError();
      attempt += 1;
    };
    /** HTTP 401 and a 200 envelope with code 401 alike: one token refresh per request, then one retry. */
    const refreshOnce = async (usedToken) => {
      if (!auth || refreshed) return false;
      refreshed = true;
      return this.refreshToken(usedToken);
    };
    for (;;) {
      if (signal?.aborted) throw abortedError();
      const usedToken = this.token;
      let sent;
      try {
        sent = await this.send(url, auth, signal);
      } catch (err) {
        if (err instanceof ApiError) throw err;
        if (attempt < this.retries) {
          await retryWait(backoff(attempt));
          continue;
        }
        const reason = err?.name === 'TimeoutError' ? err.message : err?.cause?.code || err?.message || String(err);
        throw new ApiError(`Lỗi mạng (${reason}) khi gọi ${shortUrl(url)}`, { url, code: 'NETWORK' });
      }
      const { res, controller, done } = sent;

      try {
        if (res.status === 401 && auth) {
          await res.body?.cancel().catch(() => {});
          if (await refreshOnce(usedToken)) continue;
          throw new ApiError(unauthorizedMessage(this.unauthorizedHint), {
            status: 401,
            url,
            code: 'UNAUTHORIZED',
          });
        }

        if (RETRY_STATUS.has(res.status) && attempt < this.retries) {
          const retryAfter = Number(res.headers.get('retry-after'));
          await res.body?.cancel().catch(() => {});
          // Nothing is in flight while waiting, and the wait listens to `signal` itself. Keeping the link too would
          // put 12 listeners on the signal 6 downloads share, past the limit of 10 that Node 18 warns about.
          done();
          await retryWait(Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter * 1000, 30_000) : backoff(attempt));
          continue;
        }

        let bytes;
        try {
          bytes = await readBody(res, controller, this.idleMs);
        } catch (err) {
          const reason = controller.signal.reason ?? err;
          if (reason instanceof ApiError) throw reason;
          if (attempt < this.retries) {
            done();
            await retryWait(backoff(attempt));
            continue;
          }
          throw new ApiError(`Mất kết nối khi đang tải ${shortUrl(url)}: ${reason?.message || reason}`, { url, code: 'NETWORK' });
        }
        const contentType = res.headers.get('content-type') || '';

        if (!res.ok) {
          const envelope = errorEnvelopeIn(bytes, contentType);
          const code = res.status === 403 ? 'FORBIDDEN' : res.status === 404 ? 'NOT_FOUND' : 'HTTP';
          const detail = envelope ? ` — ${envelopeMessage(envelope)}` : '';
          throw new ApiError(`HTTP ${res.status}${detail} (${shortUrl(url)})`, { status: res.status, url, body: envelope, code });
        }

        if (raw) return { bytes, contentType, status: res.status };

        let json;
        try {
          json = JSON.parse(bytes.toString('utf8'));
        } catch {
          throw new ApiError(`API trả về dữ liệu không phải JSON (${shortUrl(url)})`, { status: res.status, url, code: 'BAD_RESPONSE' });
        }
        if (json && typeof json === 'object' && json.status === false) {
          const unauthorized = Number(json.code) === 401;
          if (unauthorized && (await refreshOnce(usedToken))) continue;
          throw new ApiError(
            unauthorized ? unauthorizedMessage(this.unauthorizedHint) : envelopeMessage(json) || `API báo lỗi (${shortUrl(url)})`,
            { status: res.status, url, body: json, code: unauthorized ? 'UNAUTHORIZED' : 'API' },
          );
        }
        return json;
      } finally {
        done();
      }
    }
  }

  /** The signed-in user (GET /user/site/me → data.user: {username, email, user_profile, ...}). */
  async me() {
    const body = await this.request(this.url('/api/v1/web_portal/user/site/me'));
    return body?.data?.user ?? body?.data ?? body;
  }

  /** Project details (GET /project/site/view → data.project: {id, name, code, slug, organization, domain_stable, ...}). */
  async viewProject(projectId) {
    const body = await this.request(this.url('/api/v1/web_portal/project/site/view', { id: projectId }));
    return body?.data?.project ?? body?.data ?? null;
  }

  /**
   * Every file of the project as one flat list of {path, extras_field, public_url?, ...}.
   * Folders are implied by the paths; a path ending in "/" marks a folder.
   * `id: 10` is sent because the dashboard's Files page sends exactly that.
   */
  async listFiles(projectId, { signal } = {}) {
    const endpoint = '/api/v1/web_portal/project/project-path';
    const first = await this.request(this.url(endpoint, { id: 10, project_id: projectId }), { signal });
    let items = extractList(first);
    if (!items) {
      // The body is logged with --debug. The message does not say so, as the page shows it too:
      // `bodyLogged` lets the command line add its own hint about --debug.
      log.debug('Unexpected listing body:', JSON.stringify(first).slice(0, 500));
      const err = new ApiError('Không đọc được danh sách file (phản hồi có định dạng lạ).', {
        body: first,
        code: 'BAD_RESPONSE',
      });
      err.bodyLogged = true;
      throw err;
    }
    const pages = pageCount(first);
    const seen = new Set(items.map((item) => item?.path));
    for (let page = 2; page <= pages; page += 1) {
      const next = await this.request(this.url(endpoint, { id: 10, project_id: projectId, page }), { signal });
      const list = extractList(next);
      // A short listing would make pull delete files, so a page that cannot be read stops everything.
      if (!list) throw new ApiError(`Không đọc được trang ${page}/${pages} của danh sách file.`, { body: next, code: 'BAD_RESPONSE' });
      const fresh = list.filter((item) => !seen.has(item?.path));
      if (!fresh.length) break; // the server ignores ?page=: nothing more to get
      for (const item of fresh) seen.add(item?.path);
      items = items.concat(fresh);
    }
    return items;
  }

  /** File content as the editor reads it. */
  readFile(projectId, filePath, { signal } = {}) {
    return this.request(this.url('/api/v1/web_portal/project/project-path/read-file', { project_id: projectId, path_file: filePath }), {
      raw: true,
      signal,
    });
  }

  /** Image/binary content, the way the editor previews images. */
  getPublicAsset(projectId, filePath, { signal } = {}) {
    return this.request(this.url('/api/v1/web_portal/project/project-media/get-public-asset', { project_id: projectId, path: filePath }), {
      raw: true,
      signal,
    });
  }

  /** A public media URL (CDN). Sent without the token. */
  fetchPublic(url, { signal } = {}) {
    return this.request(url, { raw: true, auth: false, signal });
  }
}
