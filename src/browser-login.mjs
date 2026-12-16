import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { settings } from './config.mjs';
import { fetchSession } from './auth.mjs';
import { log, c } from './ui.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Settles with `promise`, or with `fallback` after `ms`; the timer is always cleared (never keeps the process alive). */
async function within(promise, ms, fallback) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((resolve) => (timer = setTimeout(() => resolve(fallback), ms)))]);
  } finally {
    clearTimeout(timer);
  }
}

const NO_WEBSOCKET = 'Node.js này chưa có WebSocket (đăng nhập bằng cửa sổ riêng cần Node 22 trở lên). Nâng cấp Node, hoặc dùng: newzen login';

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
  throw new Error(
    want
      ? `Không thấy ${want} trên máy. Thử --browser edge, hoặc dùng: newzen login (không có --auto)`
      : 'Không tìm thấy Chrome, Edge hay Cốc Cốc. Dùng: newzen login (không có --auto)',
  );
}

/** Minimal Chrome DevTools Protocol client over Node's built-in WebSocket (Node 22+). */
export function connectCdp(wsUrl, { timeoutMs = 10_000 } = {}) {
  if (typeof WebSocket !== 'function') return Promise.reject(new Error(NO_WEBSOCKET));
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const pending = new Map();
    let seq = 0;
    let open = false;
    let closed = false;
    const timer = setTimeout(() => {
      reject(new Error('Không kết nối được DevTools của trình duyệt.'));
      try {
        ws.close();
      } catch {}
    }, timeoutMs);

    ws.addEventListener('open', () => {
      open = true;
      clearTimeout(timer);
      resolve({
        send(method, params = {}) {
          if (closed) return Promise.reject(new Error('Trình duyệt đã đóng.'));
          seq += 1;
          const id = seq;
          ws.send(JSON.stringify({ id, method, params }));
          return new Promise((res, rej) => pending.set(id, { res, rej, method }));
        },
        close() {
          closed = true;
          try {
            ws.close();
          } catch {}
        },
        get closed() {
          return closed;
        },
      });
    });
    ws.addEventListener('message', (event) => {
      let message;
      try {
        message = JSON.parse(typeof event.data === 'string' ? event.data : Buffer.from(event.data).toString('utf8'));
      } catch {
        return;
      }
      const waiter = message.id ? pending.get(message.id) : null;
      if (!waiter) return;
      pending.delete(message.id);
      if (message.error) waiter.rej(new Error(`${waiter.method}: ${message.error.message}`));
      else waiter.res(message.result);
    });
    ws.addEventListener('close', () => {
      closed = true;
      for (const waiter of pending.values()) waiter.rej(new Error('Trình duyệt đã đóng.'));
      pending.clear();
    });
    ws.addEventListener('error', () => {
      if (!open) {
        clearTimeout(timer);
        reject(new Error('Lỗi kết nối DevTools của trình duyệt.'));
      }
    });
  });
}

async function readPortFile(profileDir) {
  try {
    const [port, wsPath] = (await fsp.readFile(path.join(profileDir, 'DevToolsActivePort'), 'utf8')).split(/\r?\n/);
    if (/^\d+$/.test(port?.trim()) && wsPath?.trim()) return { port: Number(port), wsPath: wsPath.trim() };
  } catch {}
  return null;
}

async function waitForPortFile(profileDir, child, timeoutMs) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const found = await readPortFile(profileDir);
    if (found) return found;
    if (child.exitCode !== null || child.spawnError) return null;
    await sleep(200);
  }
  return null;
}

/** Resolves true when the process exits within `timeoutMs`, false otherwise. */
async function waitExit(child, timeoutMs) {
  if (child.exitCode !== null || child.spawnError) return true;
  return within(
    once(child, 'exit').then(
      () => true,
      () => true,
    ),
    timeoutMs,
    false,
  );
}

function launch(exe, args) {
  const child = spawn(exe, args, { stdio: 'ignore', windowsHide: false });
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
 */
async function readProfileSession(exe, profileDir, appUrl) {
  const host = new URL(appUrl).hostname.toLowerCase();
  await fsp.rm(path.join(profileDir, 'DevToolsActivePort'), { force: true });
  const child = launch(exe, [
    '--headless=new',
    `--user-data-dir=${profileDir}`,
    '--remote-debugging-port=0',
    '--no-first-run',
    '--no-default-browser-check',
    'about:blank',
  ]);
  try {
    const port = await waitForPortFile(profileDir, child, 20_000);
    if (!port) {
      throw new Error(
        child.spawnError
          ? `Không mở được ${exe}: ${child.spawnError.message}`
          : 'Trình duyệt không bật được DevTools (có thể bị chính sách công ty chặn, hoặc một cửa sổ dùng hồ sơ đăng nhập vẫn đang mở). Dùng: newzen login (không có --auto)',
      );
    }
    const cdp = await connectCdp(`ws://127.0.0.1:${port.port}${port.wsPath}`);
    try {
      const { cookies = [] } = await cdp.send('Storage.getCookies');
      const mine = cookies.filter((cookie) => domainMatches(host, cookie.domain));
      if (!mine.some((cookie) => /session-token/i.test(cookie.name))) return null;
      return await fetchSession(mine, { appUrl });
    } finally {
      await within(cdp.send('Browser.close').catch(() => {}), 3000);
      cdp.close();
    }
  } finally {
    if (!(await waitExit(child, 5000))) child.kill();
  }
}

/**
 * Login in a separate browser profile (under ~/.newzen-clone), in two phases so the captcha
 * only ever sees an ordinary browser:
 *   1. a normal window without DevTools opens the login page; the user signs in, then closes it;
 *   2. the same profile is reopened headless, only to read the session cookies.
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
  if (typeof WebSocket !== 'function') throw new Error(NO_WEBSOCKET);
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
    throw new Error('Hết thời gian chờ đăng nhập. Chạy lại: newzen login --auto');
  }
  if (child.spawnError) throw new Error(`Không mở được ${found.exe}: ${child.spawnError.message}`);
  if (Date.now() - startedAt < 3000) {
    throw new Error('Trình duyệt đóng ngay sau khi mở: có thể một cửa sổ dùng hồ sơ đăng nhập này vẫn đang mở. Đóng nó rồi chạy lại.');
  }

  const session = await readProfileSession(found.exe, profileDir, appUrl);
  if (!session?.token) {
    throw new Error('Chưa thấy phiên đăng nhập. Đăng nhập xong (vào được dashboard) rồi mới đóng cửa sổ. Hoặc dùng: newzen login (không có --auto)');
  }
  return session;
}
