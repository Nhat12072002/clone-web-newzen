import fs from 'node:fs/promises';
import path from 'node:path';
import { settings, USER_AGENT } from './config.mjs';

/** Accepts "abc", "Bearer abc", or a quoted value pasted from JSON; returns the bare token or null. */
export function normalizeToken(value) {
  if (value == null) return null;
  const token = String(value)
    .trim()
    .replace(/^bearer\s+/i, '')
    .replace(/^["']+|["',]+$/g, '')
    .trim();
  return token && !/\s/.test(token) ? token : null;
}

const SESSION_TOKEN = /"token"\s*:\s*"([^"\s]+)"/;

/**
 * Finds the API token in text the user copied: the JSON of /api/auth/session (whole or partial,
 * e.g. with Chrome's "Pretty-print" label around it), or, unless `strict`, a bare token.
 * `strict` accepts only something shaped like that session JSON, so an unrelated secret that
 * happens to be on the clipboard is never sent to the API.
 */
export function extractToken(text, { strict = false } = {}) {
  if (text == null) return null;
  const raw = String(text).trim();
  if (!raw) return null;
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {}
  if (parsed !== undefined) {
    if (typeof parsed?.user?.token === 'string') return normalizeToken(parsed.user.token);
    if (strict) return null;
    if (typeof parsed === 'string') return normalizeToken(parsed);
    if (typeof parsed?.token === 'string') return normalizeToken(parsed.token);
  }
  const match = raw.match(SESSION_TOKEN);
  if (match && (!strict || (/"user"\s*:/.test(raw) && /"expires"\s*:/.test(raw)))) return normalizeToken(match[1]);
  if (strict) return null;
  const bare = raw.replace(/^bearer\s+/i, '').replace(/^["']+|["']+$/g, '');
  return /^[A-Za-z0-9._~+/=-]{16,}$/.test(bare) ? bare : null;
}

export function jwtPayload(token) {
  const parts = String(token).split('.');
  if (parts.length !== 3) return null;
  try {
    return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  } catch {
    return null;
  }
}

/** Expiry of a JWT token, or null when the token is not a JWT or has no exp. */
export function tokenExpiry(token) {
  const payload = jwtPayload(token);
  return typeof payload?.exp === 'number' ? new Date(payload.exp * 1000) : null;
}

export function isExpired(token, skewMs = 60_000) {
  const expiry = tokenExpiry(token);
  return expiry ? expiry.getTime() - skewMs <= Date.now() : false;
}

export async function loadAuth(file = settings().authFile) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw new Error(`Không đọc được ${file}: ${err.message}`);
  }
}

export async function saveAuth(data, file = settings().authFile) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(tmp, `${JSON.stringify({ ...data, savedAt: new Date().toISOString() }, null, 2)}\n`, { mode: 0o600 });
  await fs.rename(tmp, file);
}

export async function clearAuth(file = settings().authFile) {
  await fs.rm(file, { force: true });
}

export const cookieHeader = (cookies) => cookies.map((cookie) => `${cookie.name}=${cookie.value}`).join('; ');

/** Keeps only the sign-in cookies (next-auth session, csrf, callback); drops analytics and the like. */
export function keepAuthCookies(cookies) {
  return (cookies ?? [])
    .filter((cookie) => cookie?.name && /auth|session/i.test(cookie.name))
    .map(({ name, value, domain, path: cookiePath, expires }) => ({ name, value, domain, path: cookiePath, expires }));
}

/** Applies Set-Cookie headers from a response to a cookie list (rolling session cookies). */
export function mergeSetCookie(cookies, setCookieHeaders = []) {
  const out = (cookies ?? []).map((cookie) => ({ ...cookie }));
  for (const header of setCookieHeaders) {
    const [pair] = String(header).split(';');
    const eq = pair.indexOf('=');
    if (eq < 1) continue;
    const name = pair.slice(0, eq).trim();
    const value = pair.slice(eq + 1).trim();
    const expired = /;\s*max-age=0\b/i.test(header) || /;\s*expires=thu, 01 jan 1970/i.test(header) || value === '';
    const index = out.findIndex((cookie) => cookie.name === name);
    if (expired) {
      if (index >= 0) out.splice(index, 1);
    } else if (index >= 0) {
      out[index].value = value;
    } else {
      out.push({ name, value });
    }
  }
  return out;
}

/**
 * Asks the dashboard (next-auth) for the current session with the given cookies.
 * The API token lives in session.user.token. Returns { token, user, sessionExpires, cookies } or null.
 */
export async function fetchSession(cookies, { appUrl = settings().appUrl, fetchImpl = globalThis.fetch } = {}) {
  const res = await fetchImpl(`${appUrl}/api/auth/session`, {
    headers: { Cookie: cookieHeader(cookies), Accept: 'application/json', 'User-Agent': USER_AGENT },
    redirect: 'manual',
    signal: AbortSignal.timeout(20_000),
  });
  if (res.status !== 200) {
    await res.body?.cancel().catch(() => {});
    return null;
  }
  const json = await res.json().catch(() => null);
  const token = normalizeToken(json?.user?.token);
  if (!token) return null;
  const setCookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
  return {
    token,
    user: { name: json.user.name ?? null, email: json.user.email ?? null },
    sessionExpires: json.expires ?? null,
    cookies: mergeSetCookie(cookies, setCookies),
  };
}

/**
 * Where the token comes from, first match wins: --token, NEWZEN_TOKEN, the saved login.
 * Returns { token, source, stored } or null.
 */
export async function resolveToken({ flagToken, authFile = settings().authFile } = {}) {
  const fromFlag = normalizeToken(flagToken);
  if (fromFlag) return { token: fromFlag, source: '--token', stored: false };
  const fromEnv = normalizeToken(process.env.NEWZEN_TOKEN);
  if (fromEnv) return { token: fromEnv, source: 'NEWZEN_TOKEN', stored: false };
  const saved = await loadAuth(authFile);
  const token = normalizeToken(saved?.token);
  if (token) return { token, source: authFile, stored: true };
  return null;
}

/**
 * Gets a fresh API token from the browser session saved at login, without opening a browser.
 * Returns the token, or null when there is no saved session or it has ended.
 */
export async function refreshFromCookies({ authFile = settings().authFile, appUrl = settings().appUrl } = {}) {
  const saved = await loadAuth(authFile).catch(() => null);
  if (!saved?.cookies?.length) return null;
  const session = await fetchSession(saved.cookies, { appUrl }).catch(() => null);
  if (!session) return null;
  await saveAuth(
    {
      ...saved,
      token: session.token,
      user: session.user?.name || session.user?.email ? session.user : saved.user,
      sessionExpires: session.sessionExpires,
      cookies: keepAuthCookies(session.cookies),
    },
    authFile,
  );
  return session.token;
}
