// The DevTools pipe that `newzen login --auto` uses to read the session of its own browser profile
// (src/browser-login.mjs). Most tests drive connectCdpPipe with a fake browser process whose fd 3
// (commands) and fd 4 (replies) are PassThrough streams; one gives the same fake to readProfileSession
// in place of spawn(), to check the flags the browser is started with. Two tests start real processes
// that are not browsers: a missing file, and node, which exits at once on the first browser flag. The
// "no browser" tests point the folders browsers are looked for in at an empty one. The last
// test starts the installed Chrome, Edge or Cốc Cốc headless and runs only with
// NEWZEN_TEST_BROWSER=1 (NEWZEN_BROWSER picks the browser): it uses a temp profile and a stand-in
// for the dashboard on 127.0.0.1, never the user's own profile or the real site.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { browserLogin, connectCdpPipe, findBrowser, readProfileSession } from '../src/browser-login.mjs';
import { settings } from '../src/config.mjs';
import { createApi, jsonSpec } from './helpers/mock-api.mjs';
import { browserlessEnv, setEnvFor } from './helpers/browsers.mjs';
import { tmpDir, rmrf } from './helpers/util.mjs';

const ENV_KEYS = ['NEWZEN_HOME', 'NEWZEN_APP_URL'];
const savedEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
let home;

before(() => {
  home = tmpDir(null, 'newzen-browser-login-home-');
  process.env.NEWZEN_HOME = home;
});

after(() => {
  rmrf(home);
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
});

const tick = () => new Promise((resolve) => setImmediate(resolve));

/** Follows a promise: `settled` turns true once it resolves or rejects; await `promise` for its outcome. */
function track(promise) {
  const state = { settled: false };
  state.promise = promise.finally(() => {
    state.settled = true;
  });
  return state;
}

/**
 * A stand-in for a browser started with --remote-debugging-pipe: what the client writes to
 * child.stdio[3] lands in `requests` (parsed) and `raw()` (bytes); reply() writes to child.stdio[4].
 */
function fakeBrowser() {
  const child = new EventEmitter();
  const commands = new PassThrough(); // the browser's fd 3
  const replies = new PassThrough(); // the browser's fd 4
  child.stdio = [null, null, null, commands, replies];
  child.exitCode = null;
  const chunks = [];
  const requests = [];
  let rest = Buffer.alloc(0);
  commands.on('data', (chunk) => {
    chunks.push(chunk);
    rest = Buffer.concat([rest, chunk]);
    for (let end = rest.indexOf(0); end !== -1; end = rest.indexOf(0)) {
      requests.push(JSON.parse(rest.subarray(0, end).toString('utf8')));
      rest = rest.subarray(end + 1);
    }
  });
  return {
    child,
    commands,
    replies,
    requests,
    raw: () => Buffer.concat(chunks),
    reply: (data) => replies.write(data),
    exit(code = 0) {
      child.exitCode = code;
      child.emit('exit', code, null);
    },
  };
}

// ---- framing ----

test('connectCdpPipe: each command goes to fd 3 as JSON ended by a NUL byte, ids counting up from 1', async () => {
  const fake = fakeBrowser();
  const cdp = connectCdpPipe(fake.child);
  const version = cdp.send('Browser.getVersion');
  const cookies = cdp.send('Storage.getCookies', { browserContextId: 'ctx-1' });
  await tick();
  assert.equal(
    fake.raw().toString('utf8'),
    '{"id":1,"method":"Browser.getVersion","params":{}}\0{"id":2,"method":"Storage.getCookies","params":{"browserContextId":"ctx-1"}}\0',
  );
  fake.reply('{"id":1,"result":{"product":"Chrome/140"}}\0{"id":2}\0');
  assert.deepEqual(await version, { product: 'Chrome/140' });
  assert.deepEqual(await cookies, {}, 'a reply without a result resolves to an empty object');
  assert.equal(cdp.closed, false);
  cdp.close();
});

test('connectCdpPipe: a reply cut into several chunks, even inside a multi-byte character, is put back together', async () => {
  const fake = fakeBrowser();
  const cdp = connectCdpPipe(fake.child);
  const call = track(cdp.send('Storage.getCookies'));
  await tick();
  const bytes = Buffer.from('{"id":1,"result":{"cookies":[{"name":"next-auth.session-token","value":"Tiếng Việt ✓"}]}}\0', 'utf8');
  const insideChar = bytes.indexOf(Buffer.from('ế', 'utf8')) + 1;
  let delivered = 0;
  fake.replies.on('data', () => (delivered += 1));
  for (const piece of [bytes.subarray(0, 7), bytes.subarray(7, insideChar), bytes.subarray(insideChar, bytes.length - 1)]) {
    fake.reply(piece);
    await tick();
    assert.equal(call.settled, false, 'nothing is answered before the NUL byte');
  }
  fake.reply(bytes.subarray(bytes.length - 1));
  assert.deepEqual(await call.promise, { cookies: [{ name: 'next-auth.session-token', value: 'Tiếng Việt ✓' }] });
  assert.equal(delivered, 4, 'the reply really arrived in four chunks');
  cdp.close();
});

test('connectCdpPipe: several messages in one chunk; events, junk and unknown ids are skipped; replies match by id', async () => {
  const fake = fakeBrowser();
  const cdp = connectCdpPipe(fake.child);
  const first = cdp.send('A.first');
  const second = cdp.send('B.second');
  const third = track(cdp.send('C.third'));
  await tick();
  fake.reply(
    '{"method":"Target.targetCreated","params":{"targetInfo":{}}}\0' + // an event: no id
      '{"id":2,"result":{"n":2}}\0' + // out of order
      'not json\0\0null\0' +
      '{"id":99,"result":{"n":99}}\0' + // nobody asked
      '{"id":1,"result":{"n":1}}\0' +
      '{"id":3,"resu', // the start of the next reply
  );
  assert.deepEqual(await second, { n: 2 });
  assert.deepEqual(await first, { n: 1 });
  await tick();
  assert.equal(third.settled, false);
  fake.reply('lt":{"n":3}}\0');
  assert.deepEqual(await third.promise, { n: 3 });
  assert.equal(cdp.closed, false);
  cdp.close();
});

// ---- errors ----

test('connectCdpPipe: an error reply rejects only that command, naming the method and the browser\'s message', async () => {
  const fake = fakeBrowser();
  const cdp = connectCdpPipe(fake.child);
  const bad = cdp.send('No.such', { x: 1 });
  const good = cdp.send('Browser.getVersion');
  await tick();
  fake.reply('{"id":1,"error":{"code":-32601,"message":"\'No.such\' wasn\'t found"}}\0{"id":2,"result":{"product":"Edg/140"}}\0');
  await assert.rejects(bad, { code: 'CDP_ERROR', message: "No.such: 'No.such' wasn't found" });
  assert.deepEqual(await good, { product: 'Edg/140' });
  assert.equal(cdp.closed, false, 'an error reply does not end the session');
  cdp.close();
});

test('connectCdpPipe: a command without an answer times out; its late answer is ignored and the pipe keeps working', async () => {
  const fake = fakeBrowser();
  const cdp = connectCdpPipe(fake.child, { timeoutMs: 40 });
  await assert.rejects(cdp.send('Storage.getCookies'), {
    code: 'CDP_TIMEOUT',
    message: 'Trình duyệt không trả lời lệnh Storage.getCookies sau 1 giây.',
  });
  assert.equal(cdp.closed, false);
  const next = cdp.send('Browser.getVersion', {}, { timeoutMs: 5000 });
  await tick();
  fake.reply('{"id":1,"result":{"cookies":[]}}\0{"id":2,"result":{"product":"Chrome/140"}}\0');
  assert.deepEqual(await next, { product: 'Chrome/140' });
  cdp.close();
});

test('connectCdpPipe: the browser exiting first rejects every waiting command, and every later one', async () => {
  const fake = fakeBrowser();
  const cdp = connectCdpPipe(fake.child);
  const one = cdp.send('Storage.getCookies');
  const two = cdp.send('Browser.getVersion');
  await tick();
  fake.exit(21);
  fake.replies.end(); // its end of the pipe closes with it
  for (const call of [one, two]) await assert.rejects(call, { code: 'CDP_CLOSED', message: 'Trình duyệt đã đóng trước khi trả lời.' });
  assert.equal(cdp.closed, true);
  await assert.rejects(cdp.send('Browser.close'), { code: 'CDP_CLOSED', message: 'Trình duyệt đã đóng trước khi trả lời.' });
  cdp.close();
});

test('connectCdpPipe: a reply still in the pipe at exit is read; a pipe that stays open is given up a moment later', { timeout: 10_000 }, async () => {
  const fake = fakeBrowser();
  const cdp = connectCdpPipe(fake.child, { timeoutMs: 60_000 });
  const closing = cdp.send('Browser.close');
  const other = cdp.send('Browser.getVersion');
  await tick();
  fake.exit(0); // 'exit' can come before the last data is read
  fake.reply('{"id":1,"result":{}}\0');
  assert.deepEqual(await closing, {});
  const startedAt = Date.now();
  await assert.rejects(other, { code: 'CDP_CLOSED' });
  assert.ok(Date.now() - startedAt < 5000, 'not left to the 60 s timeout');
  cdp.close();
});

test('connectCdpPipe: a browser that cannot start rejects with the reason', async () => {
  const fake = fakeBrowser();
  const cdp = connectCdpPipe(fake.child);
  const call = cdp.send('Storage.getCookies');
  fake.child.emit('error', Object.assign(new Error('spawn C:\\nope\\chrome.exe ENOENT'), { code: 'ENOENT' }));
  await assert.rejects(call, { code: 'CDP_CLOSED', message: 'Không mở được trình duyệt: spawn C:\\nope\\chrome.exe ENOENT' });
  cdp.close();
});

test('connectCdpPipe: a broken command pipe rejects at once, not after the timeout', { timeout: 10_000 }, async () => {
  const fake = fakeBrowser();
  const cdp = connectCdpPipe(fake.child, { timeoutMs: 60_000 });
  const call = cdp.send('Storage.getCookies');
  fake.commands.destroy(Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }));
  await assert.rejects(call, { code: 'CDP_CLOSED' });
  cdp.close();
});

test('connectCdpPipe: close() rejects what is waiting, closes both pipes and refuses later commands', async () => {
  const fake = fakeBrowser();
  const cdp = connectCdpPipe(fake.child);
  const call = cdp.send('Storage.getCookies');
  cdp.close();
  await assert.rejects(call, { code: 'CDP_CLOSED', message: 'Đã đóng kết nối tới trình duyệt.' });
  assert.equal(fake.commands.destroyed, true);
  assert.equal(fake.replies.destroyed, true);
  assert.equal(cdp.closed, true);
  await assert.rejects(cdp.send('Browser.close'), { code: 'CDP_CLOSED' });
  fake.exit(0); // a late exit changes nothing
  cdp.close(); // closing twice is harmless
});

test('connectCdpPipe: a process started without the two pipes is refused', () => {
  const child = new EventEmitter();
  child.stdio = [null, null, null];
  assert.throws(() => connectCdpPipe(child), /DevTools/);
});

// ---- real processes, no browser ----

test('readProfileSession: a browser file that does not exist is named in the error', async (t) => {
  const dir = tmpDir(t, 'newzen-browser-login-');
  const exe = path.join(dir, 'no-such-browser.exe');
  await assert.rejects(readProfileSession(exe, path.join(dir, 'profile'), 'http://127.0.0.1:9'), (err) => {
    assert.ok(err.message.startsWith(`Không mở được ${exe}: `), err.message);
    assert.match(err.message, /ENOENT/);
    return true;
  });
});

test('readProfileSession: a program that exits at once (here node, stopped by the first browser flag) gets a clear message', { timeout: 30_000 }, async (t) => {
  const dir = tmpDir(t, 'newzen-browser-login-');
  // The message names no command (the page shows it too): each front end adds its own advice by the code.
  await assert.rejects(readProfileSession(process.execPath, path.join(dir, 'profile'), 'http://127.0.0.1:9'), {
    code: 'BROWSER_BUSY',
    message: 'Trình duyệt chạy ẩn đóng ngay sau khi mở, chưa đọc được phiên đăng nhập: có thể một cửa sổ dùng hồ sơ đăng nhập này vẫn đang mở.',
  });
});

/**
 * A stand-in for spawn() that starts no process: it records each call and returns a fakeBrowser()
 * that answers as a headless browser on a profile nobody signed in to (no cookies), and exits when
 * it is asked to close.
 */
function spawnStandIn() {
  const calls = [];
  const start = (file, args, options) => {
    const fake = fakeBrowser();
    fake.child.signalCode = null;
    calls.push({ file, args, options });
    let answered = 0;
    // fakeBrowser's own listener, added first, has parsed the requests by the time this one runs.
    fake.commands.on('data', () => {
      for (; answered < fake.requests.length; answered += 1) {
        const { id, method } = fake.requests[answered];
        const result = method === 'Storage.getCookies' ? { cookies: [] } : {};
        fake.reply(`${JSON.stringify({ id, result })}\0`);
        if (method === 'Browser.close') setImmediate(() => fake.exit(0));
      }
    });
    return fake.child;
  };
  return { start, calls };
}

test('readProfileSession: starts the browser with DevTools on its private pipe, never on a port that other programs could reach', async (t) => {
  const dir = tmpDir(t, 'newzen-browser-login-');
  const exe = path.join(dir, 'browser.exe'); // does not exist: nothing real can be started
  const profile = path.join(dir, 'profile');
  const browser = spawnStandIn();
  assert.equal(await readProfileSession(exe, profile, 'http://127.0.0.1:9', { spawn: browser.start }), null, 'a profile nobody signed in to');
  assert.equal(browser.calls.length, 1, 'the browser was started once, through the stand-in');
  const [{ file, args, options }] = browser.calls;
  assert.equal(file, exe);
  assert.ok(args.includes('--remote-debugging-pipe'), args.join(' '));
  assert.deepEqual(
    args.filter((arg) => /^--remote-debugging-(port|address)\b/i.test(arg)),
    [],
    'no DevTools port and no address to listen on',
  );
  // The pipe is the browser's fd 3 (commands) and fd 4 (replies); everything else is ignored.
  assert.deepEqual(options.stdio, ['ignore', 'ignore', 'ignore', 'pipe', 'pipe']);
  assert.ok(args.includes('--headless=new'), 'no window is shown');
  assert.ok(args.includes(`--user-data-dir=${profile}`), 'the login profile, never the user’s own');
});

// ---- no browser installed ----

test('findBrowser: no Chrome, Edge or Cốc Cốc is a NO_BROWSER error that names no command', (t) => {
  const { env, found } = browserlessEnv(tmpDir(t, 'newzen-no-browser-'));
  if (found.length) {
    t.skip(`${found.join(', ')} is installed where this system always looks for it`);
    return;
  }
  setEnvFor(t, { ...env, NEWZEN_BROWSER: null });
  assert.throws(() => findBrowser(), { code: 'NO_BROWSER', wanted: null, message: 'Không tìm thấy Chrome, Edge hay Cốc Cốc.' });
});

test('findBrowser: a browser asked for by name but not installed is a NO_BROWSER error naming it', (t) => {
  const { env, found } = browserlessEnv(tmpDir(t, 'newzen-no-browser-'));
  if (found.includes('coccoc')) {
    t.skip('Cốc Cốc is installed where this system always looks for it');
    return;
  }
  setEnvFor(t, { ...env, NEWZEN_BROWSER: null });
  assert.throws(() => findBrowser('coccoc'), { code: 'NO_BROWSER', wanted: 'coccoc', message: 'Không thấy coccoc trên máy.' });
  setEnvFor(t, { NEWZEN_BROWSER: 'CocCoc' });
  assert.throws(() => findBrowser(), { code: 'NO_BROWSER', wanted: 'CocCoc', message: 'Không thấy CocCoc trên máy.' });
});

test('browserLogin: no longer needs a global WebSocket (Node 18/20); it gets as far as looking for the browser', async (t) => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'WebSocket');
  delete globalThis.WebSocket;
  try {
    const dir = tmpDir(t, 'newzen-browser-login-');
    const missing = path.join(dir, 'no-such-browser.exe');
    await assert.rejects(browserLogin({ browser: missing, appUrl: 'http://127.0.0.1:9', profileDir: path.join(dir, 'profile') }), {
      message: `Không tìm thấy trình duyệt "${missing}". Dùng chrome | edge | coccoc, hoặc đường dẫn tới file chạy của trình duyệt.`,
    });
  } finally {
    if (descriptor) Object.defineProperty(globalThis, 'WebSocket', descriptor);
  }
});

test('browserLogin: a login window that closes at once is BROWSER_BUSY, and its message names no command', async (t) => {
  const dir = tmpDir(t, 'newzen-browser-login-');
  // node stands in for the browser: it stops at once on the first browser flag, like a browser that
  // hands its window over to one already open on the same profile.
  await assert.rejects(
    browserLogin({ browser: process.execPath, fresh: true, appUrl: 'http://127.0.0.1:9', profileDir: path.join(dir, 'profile'), onStatus: () => {} }),
    (err) => {
      assert.equal(err.code, 'BROWSER_BUSY');
      assert.match(err.message, /đóng ngay sau khi mở/);
      assert.doesNotMatch(err.message, /newzen|--auto|--browser|chạy lại/i);
      return true;
    },
  );
});

// ---- a real browser (opt-in) ----

const NO_REAL_BROWSER =
  process.env.NEWZEN_TEST_BROWSER === '1' ? false : 'starts the installed Chrome/Edge/Cốc Cốc headless: set NEWZEN_TEST_BROWSER=1 to run it';

/** Resolves true once the process has exited, false after `ms`. */
function exited(child, ms) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true);
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), ms);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve(true);
    });
  });
}

test('readProfileSession: reads the session of a real headless browser over the pipe, with no DevTools port', { skip: NO_REAL_BROWSER, timeout: 120_000 }, async (t) => {
  const browser = findBrowser(); // NEWZEN_BROWSER: chrome | edge | coccoc | a path
  const dir = tmpDir(t, 'newzen-browser-real-');
  const profile = path.join(dir, 'profile');
  const dashboard = await createApi({
    session: (cookie) =>
      /(^|;\s*)next-auth\.session-token=sess-42(;|$)/.test(cookie)
        ? jsonSpec({ user: { name: 'Người Thử', email: 'thu@example.invalid', token: 'api-token-42' }, expires: '2099-01-01T00:00:00.000Z' })
        : jsonSpec({}),
  });
  t.after(() => dashboard.close());
  process.env.NEWZEN_APP_URL = dashboard.origin;
  const appUrl = settings().appUrl;
  assert.equal(appUrl, dashboard.origin);

  // A profile nobody signed in to: no session, and the dashboard is not even asked.
  assert.equal(await readProfileSession(browser.exe, profile, appUrl), null);
  assert.equal(dashboard.requestsFor('/api/auth/session').length, 0);

  // Sign the profile in: a lasting session cookie for the stand-in's origin (and one for another
  // site), set through the same pipe client; a clean Browser.close writes them to the profile.
  const child = spawn(
    browser.exe,
    ['--headless=new', `--user-data-dir=${profile}`, '--remote-debugging-pipe', '--no-first-run', '--no-default-browser-check', 'about:blank'],
    { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] },
  );
  const cdp = connectCdpPipe(child);
  try {
    const expires = Math.floor(Date.now() / 1000) + 3600;
    await cdp.send('Storage.setCookies', {
      cookies: [
        { name: 'next-auth.session-token', value: 'sess-42', url: appUrl, httpOnly: true, expires },
        { name: 'next-auth.session-token', value: 'not-for-this-site', url: 'http://elsewhere.invalid', expires },
      ],
    });
    await cdp.send('Browser.close');
  } finally {
    cdp.close();
    if (!(await exited(child, 10_000))) child.kill();
    assert.ok(await exited(child, 5000), 'the browser that set the cookie has exited');
  }

  const session = await readProfileSession(browser.exe, profile, appUrl);
  assert.equal(session?.token, 'api-token-42');
  assert.deepEqual(session.user, { name: 'Người Thử', email: 'thu@example.invalid' });
  assert.deepEqual(
    session.cookies.map((cookie) => [cookie.name, cookie.value]),
    [['next-auth.session-token', 'sess-42']],
  );
  const asked = dashboard.requestsFor('/api/auth/session');
  assert.equal(asked.length, 1);
  assert.equal(asked[0].cookie, 'next-auth.session-token=sess-42', 'only the cookies of the dashboard go to it');
  // The browser writes this file only when DevTools listens on a port.
  assert.equal(fs.existsSync(path.join(profile, 'DevToolsActivePort')), false);

  // readProfileSession has closed its browser: on Windows a running one keeps the profile locked.
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  assert.equal(fs.existsSync(dir), false, 'the temp profile is deleted');
});
