import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { settings } from './config.mjs';
import { fetchSession } from './auth.mjs';
import { log, c } from './ui.mjs';

/** Settles with `promise`, or with `fallback` after `ms`; the timer is always cleared (never keeps the process alive). */
async function within(promise, ms, fallback) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((resolve) => (timer = setTimeout(() => resolve(fallback), ms)))]);
  } finally {
    clearTimeout(timer);
  }
}

/** Usual install locations of Chromium-based browsers (reading the session needs the DevTools protocol). */
export function browserCandidates(env = process.env, platform = process.platform) {
  if (platform === 'win32') {
    const pf = env.ProgramFiles || 'C:\\Program Files';
    const pf86 = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const local = env.LOCALAPPDATA || '';
    return {
      chrome: [
        path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        local && path.join(local, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      ].filter(Boolean),
      edge: [
        path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      ],
      coccoc: [
        local && path.join(local, 'CocCoc', 'Browser', 'Application', 'browser.exe'),
        path.join(pf, 'CocCoc', 'Browser', 'Application', 'browser.exe'),
        path.join(pf86, 'CocCoc', 'Browser', 'Application', 'browser.exe'),
      ].filter(Boolean),
    };
  }
  if (platform === 'darwin') {
    return {
      chrome: ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'],
      edge: ['/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'],
      coccoc: ['/Applications/CocCoc.app/Contents/MacOS/CocCoc'],
    };
  }
  return {
    chrome: ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/snap/bin/chromium'],
    edge: ['/usr/bin/microsoft-edge', '/usr/bin/microsoft-edge-stable'],
    coccoc: ['/usr/bin/coccoc'],
  };
}

/**
 * An error of the separate login window that each front end ends with its own advice, found by
 * `code`: its message names no command, as the page (desktop app, newzen ui) shows it too.
 *   NO_BROWSER     no Chrome, Edge or Cốc Cốc (`wanted`: the one asked for, or null for any of them)
 *   BROWSER_BUSY   the browser (the login window or the headless one) closed at once: a window on
 *                  the login profile is still open
 *   CDP_BLOCKED    the browser does not answer over DevTools (a company policy can block it)
 *   LOGIN_TIMEOUT  the login window stayed open past the time allowed
 *   NO_SESSION     the login window was closed before the dashboard was signed in
 */
function loginError(code, message, extra = {}) {
  return Object.assign(new Error(message), { code }, extra);
}

/** Picks the browser: --browser / NEWZEN_BROWSER (chrome | edge | coccoc | path), else the first installed. */
export function findBrowser(preference) {
  const want = String(preference || process.env.NEWZEN_BROWSER || '').trim();
  const candidates = browserCandidates();
  const key = want.toLowerCase();
  if (want && !candidates[key]) {
    if (fs.existsSync(want)) return { name: path.basename(want), exe: want };
    throw new Error(`Không tìm thấy trình duyệt "${want}". Dùng chrome | edge | coccoc, hoặc đường dẫn tới file chạy của trình duyệt.`);
  }
  for (const name of want ? [key] : ['chrome', 'edge', 'coccoc']) {
    const exe = candidates[name].find((file) => fs.existsSync(file));
    if (exe) return { name, exe };
  }
  throw loginError('NO_BROWSER', want ? `Không thấy ${want} trên máy.` : 'Không tìm thấy Chrome, Edge hay Cốc Cốc.', { wanted: want || null });
}

/** An error of the DevTools pipe; `code` is CDP_CLOSED, CDP_TIMEOUT or CDP_ERROR. */
function cdpError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

/**
 * Minimal Chrome DevTools Protocol client over the pipe of a browser started with
 * --remote-debugging-pipe and stdio[3], stdio[4] set to 'pipe' (as Playwright and Puppeteer do; it
 * works on Windows too): the browser reads commands on its fd 3 and writes replies on its fd 4,
 * each message a JSON text ended by a NUL byte. Unlike --remote-debugging-port nothing listens on
 * 127.0.0.1, so no other program or local user can reach DevTools to read the cookies or drive
 * the browser; and no WebSocket is needed, so it works on every Node version the tool supports.
 *
 * Returns { send(method, params, { timeoutMs }) → result, close(), closed }. A failed send rejects
 * with an Error whose `code` is CDP_ERROR (the browser answered with an error), CDP_TIMEOUT (no
 * answer in time) or CDP_CLOSED (the browser exited, could not start, or the pipe was closed).
 */
export function connectCdpPipe(child, { timeoutMs = 20_000 } = {}) {
  const toBrowser = child.stdio?.[3];
  const fromBrowser = child.stdio?.[4];
  if (!toBrowser?.write || !fromBrowser?.on) throw new Error('Trình duyệt không được mở kèm kênh DevTools (stdio 3 và 4).');
  const waiting = new Map();
  let seq = 0;
  let failure = null;
  let partial = [];
  let exitTimer = null;

  /** Ends the session: every request still waiting is rejected with `err`, later sends too. */
  function stop(err) {
    if (failure) return;
    failure = err;
    clearTimeout(exitTimer);
    partial = [];
    for (const waiter of waiting.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(err);
    }
    waiting.clear();
  }

  function dispatch(text) {
    let message;
    try {
      message = JSON.parse(text);
    } catch {
      return;
    }
    const waiter = waiting.get(message?.id);
    if (!waiter) return; // an event, or a late reply to a request that already timed out
    waiting.delete(message.id);
    clearTimeout(waiter.timer);
    if (message.error) waiter.reject(cdpError('CDP_ERROR', `${waiter.method}: ${message.error.message || 'lỗi không rõ'}`));
    else waiter.resolve(message.result ?? {});
  }

  fromBrowser.on('data', (chunk) => {
    if (failure) return;
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    // Split on the NUL byte, not on characters: a chunk can stop in the middle of a message (even
    // of a multi-byte character) and can hold several messages.
    let start = 0;
    for (let end = bytes.indexOf(0); end !== -1; end = bytes.indexOf(0, start)) {
      partial.push(bytes.subarray(start, end));
      const text = Buffer.concat(partial).toString('utf8');
      partial = [];
      start = end + 1;
      dispatch(text);
    }
    if (start < bytes.length) partial.push(bytes.subarray(start));
  });
  const gone = () => stop(cdpError('CDP_CLOSED', 'Trình duyệt đã đóng trước khi trả lời.'));
  fromBrowser.on('end', gone);
  fromBrowser.on('close', gone);
  fromBrowser.on('error', gone);
  toBrowser.on('error', gone);
  child.on('error', (err) => stop(cdpError('CDP_CLOSED', `Không mở được trình duyệt: ${err.message}`)));
  child.on('exit', () => {
    if (failure) return;
    // The last replies can still be in the pipe when 'exit' fires: read them first. The pipe
    // normally ends right after; this only covers a pipe that some other process keeps open.
    exitTimer = setTimeout(gone, 1000);
    exitTimer.unref?.();
  });

  return {
    send(method, params = {}, { timeoutMs: ms = timeoutMs } = {}) {
      if (failure) return Promise.reject(cdpError(failure.code, failure.message));
      seq += 1;
      const id = seq;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          waiting.delete(id);
          reject(cdpError('CDP_TIMEOUT', `Trình duyệt không trả lời lệnh ${method} sau ${Math.ceil(ms / 1000)} giây.`));
        }, ms);
        waiting.set(id, { resolve, reject, method, timer });
        toBrowser.write(`${JSON.stringify({ id, method, params })}\0`, (err) => {
          if (err) gone();
        });
      });
    },
    close() {
      stop(cdpError('CDP_CLOSED', 'Đã đóng kết nối tới trình duyệt.'));
      toBrowser.destroy();
      fromBrowser.destroy();
    },
    get closed() {
      return Boolean(failure);
    },
  };
}

/** Resolves true when the process exits within `timeoutMs`, false otherwise. */
async function waitExit(child, timeoutMs) {
  if (child.exitCode !== null || child.signalCode !== null || child.spawnError) return true;
  return within(
    once(child, 'exit').then(
      () => true,
      () => true,
    ),
    timeoutMs,
    false,
  );
}

function launch(exe, args, stdio = 'ignore', start = spawn) {
  const child = start(exe, args, { stdio, windowsHide: false });
  child.on('error', (err) => {
    child.spawnError = err;
  });
  return child;
}

const domainMatches = (host, domain) => {
  const d = String(domain || '').replace(/^\./, '').toLowerCase();
  return Boolean(d) && (host === d || host.endsWith(`.${d}`));
};

/**
 * Starts the browser headless on the login profile, reads its cookies over DevTools and asks the
 * dashboard for the session. Returns { token, user, sessionExpires, cookies }, or null when the
 * profile is not signed in.
 *
 * DevTools runs over a pipe only this process holds (--remote-debugging-pipe), never over a port:
 * a port on 127.0.0.1 has no authentication, so for as long as the browser ran, any other program
 * or local user could have read the session cookie through it.
 *
 * `spawn` starts the browser (child_process.spawn); the tests pass a stand-in that records the flags.
 */
export async function readProfileSession(exe, profileDir, appUrl, { spawn: start = spawn } = {}) {
  const host = new URL(appUrl).hostname.toLowerCase();
  const child = launch(
    exe,
    ['--headless=new', `--user-data-dir=${profileDir}`, '--remote-debugging-pipe', '--no-first-run', '--no-default-browser-check', 'about:blank'],
    ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'],
    start,
  );
  const cdp = connectCdpPipe(child);
  try {
    let cookies;
    try {
      ({ cookies = [] } = await cdp.send('Storage.getCookies'));
    } catch (err) {
      if (child.spawnError) throw new Error(`Không mở được ${exe}: ${child.spawnError.message}`);
      if (err.code === 'CDP_CLOSED') {
        throw loginError(
          'BROWSER_BUSY',
          'Trình duyệt chạy ẩn đóng ngay sau khi mở, chưa đọc được phiên đăng nhập: có thể một cửa sổ dùng hồ sơ đăng nhập này vẫn đang mở.',
        );
      }
      if (err.code === 'CDP_TIMEOUT') throw loginError('CDP_BLOCKED', 'Trình duyệt không trả lời qua DevTools (có thể bị chính sách công ty chặn).');
      throw err;
    }
    const mine = cookies.filter((cookie) => domainMatches(host, cookie.domain));
    if (!mine.some((cookie) => /session-token/i.test(cookie.name))) return null;
    return await fetchSession(mine, { appUrl });
  } finally {
    // Always: ask the browser to quit, close the pipes, and kill it if it is still running.
    await cdp.send('Browser.close', {}, { timeoutMs: 3000 }).catch(() => {});
    cdp.close();
    if (!(await waitExit(child, 5000))) {
      child.kill();
      await waitExit(child, 2000);
    }
  }
}

/**
 * Login in a separate browser profile (under ~/.newzen-clone), in two phases so the captcha
 * only ever sees an ordinary browser:
 *   1. a normal window without DevTools opens the login page; the user signs in, then closes it;
 *   2. the same profile is reopened headless, only to read the session cookies (DevTools over a
 *      private pipe, see readProfileSession).
 * If the profile is still signed in from last time (and `verify` accepts its token), phase 1 is
 * skipped; `fresh` always shows the login window.
 * Returns { token, user, sessionExpires, cookies }.
 */
export async function browserLogin({
  browser,
  fresh = false,
  verify = null,
  timeoutMs = 10 * 60_000,
  appUrl = settings().appUrl,
  profileDir = settings().profileDir,
  onStatus = (message) => log.info(message),
} = {}) {
  const found = findBrowser(browser);
  await fsp.mkdir(profileDir, { recursive: true });

  if (!fresh) {
    const existing = await readProfileSession(found.exe, profileDir, appUrl).catch((err) => {
      log.debug('profile session check failed:', err.message);
      return null;
    });
    if (existing?.token) {
      const accepted = verify ? await verify(existing.token).then(() => true, () => false) : true;
      if (accepted) return existing;
      onStatus('Phiên cũ trong cửa sổ đăng nhập riêng không còn dùng được — hãy đăng xuất rồi đăng nhập lại trong cửa sổ sắp mở.');
    }
  }

  const child = launch(found.exe, [`--user-data-dir=${profileDir}`, '--no-first-run', '--no-default-browser-check', '--new-window', `${appUrl}/login`]);
  const startedAt = Date.now();
  onStatus(
    `Đã mở ${c.bold(found.name)} với hồ sơ riêng. Đăng nhập NewZenSite, vào được dashboard rồi ${c.bold('đóng cửa sổ trình duyệt đó')} (chờ tối đa ${Math.round(timeoutMs / 60_000)} phút)...`,
  );
  if (!(await waitExit(child, timeoutMs))) {
    child.kill();
    throw loginError('LOGIN_TIMEOUT', 'Hết thời gian chờ đăng nhập.');
  }
  if (child.spawnError) throw new Error(`Không mở được ${found.exe}: ${child.spawnError.message}`);
  if (Date.now() - startedAt < 3000) {
    throw loginError('BROWSER_BUSY', 'Trình duyệt đóng ngay sau khi mở: có thể một cửa sổ dùng hồ sơ đăng nhập này vẫn đang mở.');
  }

  const session = await readProfileSession(found.exe, profileDir, appUrl);
  if (!session?.token) {
    throw loginError('NO_SESSION', 'Chưa thấy phiên đăng nhập. Đăng nhập xong (vào được dashboard) rồi mới đóng cửa sổ.');
  }
  return session;
}
