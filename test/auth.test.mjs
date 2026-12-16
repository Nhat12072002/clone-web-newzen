import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  normalizeToken,
  jwtPayload,
  tokenExpiry,
  isExpired,
  mergeSetCookie,
  fetchSession,
  refreshFromCookies,
  resolveToken,
  saveAuth,
  loadAuth,
  keepAuthCookies,
} from '../src/auth.mjs';
import { createApi } from './helpers/mock-api.mjs';
import { tmpDir, makeJwt } from './helpers/util.mjs';

// ---- normalizeToken ----

test('normalizeToken: trims, strips Bearer and surrounding quotes/commas', () => {
  assert.equal(normalizeToken('abc'), 'abc');
  assert.equal(normalizeToken('  abc  '), 'abc');
  assert.equal(normalizeToken('Bearer abc'), 'abc');
  assert.equal(normalizeToken('bearer   abc'), 'abc');
  assert.equal(normalizeToken('"abc",'), 'abc');
  assert.equal(normalizeToken('Bearer "abc"'), 'abc');
});

test('normalizeToken: rejects empty, whitespace-containing, and null', () => {
  assert.equal(normalizeToken(''), null);
  assert.equal(normalizeToken('   '), null);
  assert.equal(normalizeToken('a b'), null);
  assert.equal(normalizeToken(null), null);
  assert.equal(normalizeToken(undefined), null);
});

// ---- JWT helpers ----

test('jwtPayload: decodes a 3-part token, null otherwise', () => {
  const token = makeJwt({ sub: '42', exp: 123 });
  assert.deepEqual(jwtPayload(token), { sub: '42', exp: 123 });
  assert.equal(jwtPayload('not-a-jwt'), null);
  assert.equal(jwtPayload('a.b'), null);
});

test('tokenExpiry: returns a Date from exp, null when absent', () => {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  assert.equal(tokenExpiry(makeJwt({ exp })).getTime(), exp * 1000);
  assert.equal(tokenExpiry(makeJwt({ sub: 'x' })), null);
  assert.equal(tokenExpiry('opaque-token'), null);
});

test('isExpired: future valid, past expired, opaque never expired', () => {
  assert.equal(isExpired(makeJwt({ exp: Math.floor(Date.now() / 1000) + 3600 })), false);
  assert.equal(isExpired(makeJwt({ exp: Math.floor(Date.now() / 1000) - 10 })), true);
  assert.equal(isExpired('opaque-token'), false);
});

test('isExpired: a near-future token is expired due to the 60s skew', () => {
  const soon = Math.floor(Date.now() / 1000) + 30;
  assert.equal(isExpired(makeJwt({ exp: soon })), true);
});

// ---- mergeSetCookie ----

test('mergeSetCookie: adds, updates, and removes cookies', () => {
  const start = [{ name: 'a', value: '1' }, { name: 'b', value: '2' }];
  const merged = mergeSetCookie(start, [
    'a=updated; Path=/; HttpOnly',
    'c=new; Secure',
    'b=; Max-Age=0',
  ]);
  const byName = Object.fromEntries(merged.map((c) => [c.name, c.value]));
  assert.equal(byName.a, 'updated');
  assert.equal(byName.c, 'new');
  assert.ok(!('b' in byName), 'b should be removed by Max-Age=0');
});

test('mergeSetCookie: removes on 1970 expiry and empty value, ignores malformed', () => {
  const merged = mergeSetCookie([{ name: 'x', value: '1' }, { name: 'y', value: '2' }], [
    'x=; Expires=Thu, 01 Jan 1970 00:00:00 GMT',
    'y=',
    'garbage-without-eq',
  ]);
  assert.equal(merged.length, 0);
});

// ---- fetchSession ----

test('fetchSession: returns token, user and merged cookies; sends the Cookie header', async () => {
  const server = await createApi({ sessionToken: 'tok-123', sessionUser: { name: 'Vũ', email: 'vu@example.com' }, rollCookie: '__Secure-next-auth.session-token=rolled; Path=/' });
  try {
    const cookies = [{ name: '__Secure-next-auth.session-token', value: 'orig' }];
    const session = await fetchSession(cookies, { appUrl: server.origin });
    assert.equal(session.token, 'tok-123');
    assert.equal(session.user.name, 'Vũ');
    assert.equal(session.user.email, 'vu@example.com');
    const rolled = session.cookies.find((c) => c.name === '__Secure-next-auth.session-token');
    assert.equal(rolled.value, 'rolled');
    const req = server.requestsFor('/api/auth/session')[0];
    assert.match(req.cookie, /session-token=orig/);
  } finally {
    await server.close();
  }
});

test('fetchSession: non-200 yields null', async () => {
  const server = await createApi({ session: { status: 500, body: {} } });
  try {
    assert.equal(await fetchSession([{ name: 'x', value: '1' }], { appUrl: server.origin }), null);
  } finally {
    await server.close();
  }
});

test('fetchSession: a session without a token yields null', async () => {
  const server = await createApi({ session: { body: { user: { name: 'No Token' }, expires: '2099-01-01' } } });
  try {
    assert.equal(await fetchSession([{ name: 'x', value: '1' }], { appUrl: server.origin }), null);
  } finally {
    await server.close();
  }
});

// ---- refreshFromCookies ----

test('refreshFromCookies: updates auth.json in a temp home and returns the token', async (t) => {
  const home = tmpDir(t);
  const authFile = path.join(home, 'auth.json');
  const server = await createApi({ sessionToken: 'refreshed-token', sessionUser: { name: 'R', email: 'r@e.c' } });
  try {
    await saveAuth({ method: 'browser', token: 'old', cookies: [{ name: '__Secure-next-auth.session-token', value: 'c', domain: 'x', path: '/' }, { name: 'analytics', value: 'z' }] }, authFile);
    const token = await refreshFromCookies({ authFile, appUrl: server.origin });
    assert.equal(token, 'refreshed-token');
    const saved = JSON.parse(fs.readFileSync(authFile, 'utf8'));
    assert.equal(saved.token, 'refreshed-token');
    // keepAuthCookies should have dropped the analytics cookie
    assert.ok(saved.cookies.every((c) => /auth|session/i.test(c.name)));
  } finally {
    await server.close();
  }
});

test('refreshFromCookies: no saved cookies returns null', async (t) => {
  const home = tmpDir(t);
  const authFile = path.join(home, 'auth.json');
  const server = await createApi({});
  try {
    assert.equal(await refreshFromCookies({ authFile, appUrl: server.origin }), null);
    await saveAuth({ token: 'x', cookies: [] }, authFile);
    assert.equal(await refreshFromCookies({ authFile, appUrl: server.origin }), null);
  } finally {
    await server.close();
  }
});

test('keepAuthCookies: keeps auth/session cookies, drops the rest', () => {
  const kept = keepAuthCookies([
    { name: '__Secure-next-auth.session-token', value: '1', domain: 'd', path: '/', expires: 1 },
    { name: 'next-auth.csrf-token', value: '2' },
    { name: '_ga', value: '3' },
  ]);
  assert.deepEqual(kept.map((c) => c.name).sort(), ['__Secure-next-auth.session-token', 'next-auth.csrf-token']);
});

// ---- resolveToken precedence ----

test('resolveToken: --token beats env and file', async (t) => {
  const home = tmpDir(t);
  const authFile = path.join(home, 'auth.json');
  await saveAuth({ token: 'file-token' }, authFile);
  const prev = process.env.NEWZEN_TOKEN;
  process.env.NEWZEN_TOKEN = 'env-token';
  try {
    const r = await resolveToken({ flagToken: 'flag-token', authFile });
    assert.equal(r.token, 'flag-token');
    assert.equal(r.source, '--token');
    assert.equal(r.stored, false);
  } finally {
    if (prev === undefined) delete process.env.NEWZEN_TOKEN;
    else process.env.NEWZEN_TOKEN = prev;
  }
});

test('resolveToken: env beats file when no flag', async (t) => {
  const home = tmpDir(t);
  const authFile = path.join(home, 'auth.json');
  await saveAuth({ token: 'file-token' }, authFile);
  const prev = process.env.NEWZEN_TOKEN;
  process.env.NEWZEN_TOKEN = 'env-token';
  try {
    const r = await resolveToken({ authFile });
    assert.equal(r.token, 'env-token');
    assert.equal(r.source, 'NEWZEN_TOKEN');
  } finally {
    if (prev === undefined) delete process.env.NEWZEN_TOKEN;
    else process.env.NEWZEN_TOKEN = prev;
  }
});

test('resolveToken: falls back to the saved file (stored = true)', async (t) => {
  const home = tmpDir(t);
  const authFile = path.join(home, 'auth.json');
  await saveAuth({ token: 'file-token' }, authFile);
  const prev = process.env.NEWZEN_TOKEN;
  delete process.env.NEWZEN_TOKEN;
  try {
    const r = await resolveToken({ authFile });
    assert.equal(r.token, 'file-token');
    assert.equal(r.source, authFile);
    assert.equal(r.stored, true);
  } finally {
    if (prev !== undefined) process.env.NEWZEN_TOKEN = prev;
  }
});

test('resolveToken: null when nothing is available', async (t) => {
  const home = tmpDir(t);
  const authFile = path.join(home, 'auth.json');
  const prev = process.env.NEWZEN_TOKEN;
  delete process.env.NEWZEN_TOKEN;
  try {
    assert.equal(await resolveToken({ authFile }), null);
  } finally {
    if (prev !== undefined) process.env.NEWZEN_TOKEN = prev;
  }
});

test('saveAuth/loadAuth: round-trips and stamps savedAt', async (t) => {
  const home = tmpDir(t);
  const authFile = path.join(home, 'auth.json');
  await saveAuth({ token: 'abc', user: { name: 'X' } }, authFile);
  const loaded = await loadAuth(authFile);
  assert.equal(loaded.token, 'abc');
  assert.ok(loaded.savedAt);
  assert.equal(await loadAuth(path.join(home, 'missing.json')), null);
});
