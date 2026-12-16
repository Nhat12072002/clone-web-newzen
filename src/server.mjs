// The web UI: a small HTTP server on 127.0.0.1 that serves ui/ and a JSON API over the same
// functions the command line uses. Only this machine can reach it, and every API call must carry
// the random key that was put in the address the UI was opened with.
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { settings, VERSION } from './config.mjs';
import { NewzenApi, ApiError } from './api.mjs';
import { saveAuth, clearAuth, tokenExpiry, extractToken, keepAuthCookies } from './auth.mjs';
import { browserLogin, findBrowser } from './browser-login.mjs';
import { readClipboard } from './clipboard.mjs';
import { UsageError } from './errors.mjs';
import { openExternal, launchDetached } from './exec.mjs';
import { loadPrefs, defaultCloneRoot } from './prefs.mjs';
import { parseProjectRef } from './url.mjs';
import { hasGit, isRepoRoot } from './git.mjs';
import { safeDirName } from './paths.mjs';
import { readProject } from './sync.mjs';
import {
  connect,
  displayName,
  describeProject,
  fetchProject,
  inspectFolder,
  summarizeListing,
  selectionToInclude,
  runClone,
  runPull,
  listRecent,
  forgetRecent,
} from './service.mjs';
import { log, c, clean } from './ui.mjs';

const UI_DIR = fileURLToPath(new URL('../ui/', import.meta.url));
const STATIC = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/index.html', ['index.html', 'text/html; charset=utf-8']],
  ['/app.css', ['app.css', 'text/css; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/favicon.svg', ['favicon.svg', 'image/svg+xml']],
]);
const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "font-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');
const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Cross-Origin-Opener-Policy': 'same-origin',
};
const PREVIEW_TTL = 10 * 60_000;
const BUSY = 'Đang có một lượt tải chạy. Chờ xong hoặc huỷ nó trước.';
/** The answer to a start that a cancel (or the server closing) stopped before its job existed. */
const START_CANCELLED = 'Đã huỷ trước khi bắt đầu tải.';
// What the page tells the user to do. The core's messages name no command (the command line adds
// its own): these name the buttons of the page instead.
/** For a job the expired login stopped: the page's button that runs it again, “Xem trước lại” for a preview (dry run). */
const loginExpired = (dryRun) => `Phiên đăng nhập đã hết hạn. Kết nối lại tài khoản rồi bấm “${dryRun ? 'Xem trước lại' : 'Tải tiếp'}”.`;
/** Follows the mass-delete guard's warning (MASS_DELETE) and error (EMPTY_LISTING). */
const MASS_DELETE_ADVICE = 'Nếu đúng là web đã xoá chúng: bấm “Xem project”, mở “Tuỳ chọn nâng cao”, đánh dấu “Cho phép xoá hàng loạt…”, rồi bấm “Cập nhật”.';
/** The page's other way to sign in, offered where the separate login window cannot be used. */
const OTHER_LOGIN = 'dùng cách “Từ trình duyệt đang dùng” (bấm “Mở trang phiên & tự nhận”)';
/** Follows an error of the separate login window (the codes of browser-login.mjs); '' for any other error. */
function autoLoginAdvice(err) {
  switch (err?.code) {
    case 'NO_BROWSER':
    case 'CDP_BLOCKED':
      return `Hãy ${OTHER_LOGIN}.`;
    case 'BROWSER_BUSY':
      return `Đóng cửa sổ đó rồi bấm “Mở cửa sổ đăng nhập” lần nữa, hoặc ${OTHER_LOGIN}.`;
    case 'LOGIN_TIMEOUT':
      return 'Bấm “Mở cửa sổ đăng nhập” để thử lại.';
    case 'NO_SESSION':
      return `Bấm “Mở cửa sổ đăng nhập” để thử lại, hoặc ${OTHER_LOGIN}.`;
    default:
      return '';
  }
}
const IDLE_SHUTDOWN_MS = 20_000;
// A UI started in the background closes itself if no window ever connects to it.
const FIRST_CONNECT_MS = 120_000;
// How long closing waits for a cancelled download to finish writing its bookkeeping.
const SETTLE_MS = 5_000;
const MAX_LIST = 400;

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** Like wait(), but does not keep the process alive on its own. */
const idleWait = (ms) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms).unref?.();
  });

/**
 * For async work nobody waits on (started by a timer, an event or a catch block): its failure is
 * logged with --debug instead of becoming an unhandled rejection, which would end `newzen ui`.
 */
const detach = (what, promise) => {
  promise.catch((err) => log.debug(`${what}:`, err?.stack || err));
};

class HttpError extends Error {
  constructor(status, message, code = null) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const stripAnsi = (text) => String(text ?? '').replace(/\u001b\[[0-9;]*m/g, '');
const sameSecret = (a, b) => {
  const x = Buffer.from(String(a ?? ''));
  const y = Buffer.from(String(b ?? ''));
  return x.length === y.length && timingSafeEqual(x, y);
};
const initials = (name) =>
  String(name || '?')
    .replace(/\(.*\)/, '')
    .trim()
    .split(/\s+/)
    .slice(-2)
    .map((part) => part[0] ?? '')
    .join('')
    .toUpperCase() || '?';

/** Folders worth showing at the top of the folder picker. */
async function quickPlaces() {
  const home = os.homedir();
  const places = [
    ['Desktop', path.join(home, 'Desktop')],
    ['Desktop (OneDrive)', path.join(home, 'OneDrive', 'Desktop')],
    ['Documents', path.join(home, 'Documents')],
    ['Downloads', path.join(home, 'Downloads')],
    ['Thư mục cá nhân', home],
  ];
  const out = [];
  for (const [label, dir] of places) {
    if (await fs.stat(dir).then((s) => s.isDirectory(), () => false)) out.push({ label, path: dir, kind: 'place' });
  }
  if (process.platform === 'win32') {
    const letters = 'CDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
    const found = await Promise.all(
      letters.map((letter) =>
        Promise.race([
          fs.access(`${letter}:\\`).then(() => letter, () => null),
          new Promise((resolve) => setTimeout(() => resolve(null), 700)),
        ]),
      ),
    );
    for (const letter of found.filter(Boolean)) out.push({ label: `Ổ ${letter}:`, path: `${letter}:\\`, kind: 'drive' });
  } else {
    out.push({ label: '/', path: '/', kind: 'drive' });
  }
  return out;
}

const HIDDEN_DIRS = new Set(['system volume information', '$recycle.bin', 'recovery', 'config.msi', 'node_modules']);

async function listFolders(target) {
  const roots = await quickPlaces();
  if (!target) return { path: null, parent: null, entries: [], roots };
  const abs = path.resolve(String(target));
  let dirents;
  try {
    dirents = await fs.readdir(abs, { withFileTypes: true });
  } catch (err) {
    throw new HttpError(400, `Không mở được ${abs}: ${err.code === 'ENOENT' ? 'không tồn tại' : err.code === 'EPERM' || err.code === 'EACCES' ? 'không có quyền' : err.message}`);
  }
  const entries = dirents
    .filter((d) => d.isDirectory() && !/^[.$]/.test(d.name) && !HIDDEN_DIRS.has(d.name.toLowerCase()))
    .map((d) => ({ name: d.name, path: path.join(abs, d.name) }))
    .sort((a, b) => a.name.localeCompare(b.name, 'vi', { sensitivity: 'base', numeric: true }));
  const parent = path.dirname(abs) === abs ? null : path.dirname(abs);
  return { path: abs, parent, entries: entries.slice(0, 3000), roots };
}

function folderView(found) {
  const view = { state: found.state, dir: found.dir };
  if (found.meta) view.meta = { projectId: found.meta.projectId, name: clean(found.meta.name ?? ''), lastSyncAt: found.meta.lastSyncAt ?? null, git: Boolean(found.meta.git) };
  if (found.count) view.count = found.count;
  if (found.error) view.error = found.error;
  if (found.state === 'clone') view.repo = isRepoRoot(found.dir);
  return view;
}

/** The text a failed job shows: the page's own advice where the core's error would name a command. */
function jobError(err, dryRun = false) {
  if (err?.code === 'UNAUTHORIZED') return loginExpired(dryRun);
  const message = clean(err?.message || String(err));
  return err?.code === 'EMPTY_LISTING' ? `${message} ${MASS_DELETE_ADVICE}` : message;
}

function summarizeResult(result) {
  if (!result) return null;
  const cap = (list) => list.slice(0, MAX_LIST);
  return {
    mode: result.mode,
    dryRun: result.dryRun,
    aborted: result.aborted,
    bytes: result.bytes,
    durationMs: result.durationMs,
    total: result.total,
    counts: Object.fromEntries(
      ['added', 'updated', 'unchanged', 'deleted', 'keptLocal', 'deletedLocally', 'keptDeleted', 'conflicts', 'resolved', 'backedUp', 'failed', 'skipped', 'warnings'].map((key) => [
        key,
        result[key].length,
      ]),
    ),
    lists: {
      added: cap(result.added),
      updated: cap(result.updated),
      deleted: cap(result.deleted),
      keptLocal: cap(result.keptLocal),
      deletedLocally: cap(result.deletedLocally),
      keptDeleted: cap(result.keptDeleted),
      conflicts: cap(result.conflicts),
      resolved: cap(result.resolved),
      backedUp: cap(result.backedUp),
      failed: cap(result.failed),
      skipped: cap(result.skipped),
      warnings: cap(result.warnings.map((text) => (text === result.massDelete?.warning ? `${text} ${MASS_DELETE_ADVICE}` : text))),
    },
  };
}

/**
 * Starts the UI server (or reuses one that is already running) and opens it.
 * Resolves with an exit code once the server has stopped.
 * `background`: starts the server as a hidden process instead, opens the window and returns at once,
 * so no terminal has to stay open (the server stops by itself once its window is closed).
 */
export async function startUi({ open = true, port = 0, browser = null, flagToken = null, host = '127.0.0.1', background = false } = {}) {
  const s = settings();
  const infoFile = path.join(s.home, 'ui.json');

  if (!port) {
    const running = await existingInstance(infoFile);
    if (running) {
      const url = `http://127.0.0.1:${running.port}/?k=${running.key}`;
      log.ok(`NewZen Clone đang chạy sẵn — mở lại giao diện: ${c.cyan(`http://127.0.0.1:${running.port}`)}`);
      if (open) openUi(url, browser);
      return 0;
    }
  }
  if (background && !port) return startInBackground({ open, browser, flagToken, infoFile });

  const child = process.env.NEWZEN_UI_CHILD === '1';
  const ui = createUiServer({ flagToken, firstConnectMs: child ? FIRST_CONNECT_MS : 0 });
  const bound = await ui.listen(Number(port) || 0, host);
  const url = `http://127.0.0.1:${bound}/?k=${ui.key}`;
  await fs.mkdir(s.home, { recursive: true });
  await fs.writeFile(infoFile, JSON.stringify({ pid: process.pid, port: bound, key: ui.key, startedAt: new Date().toISOString() }), { mode: 0o600 });

  log.ok(`${c.bold(`NewZen Clone v${VERSION}`)} — giao diện đang chạy tại ${c.cyan(`http://127.0.0.1:${bound}`)}`);
  log.plain(c.dim(`  Nếu trình duyệt không tự mở, dán địa chỉ này vào trình duyệt: ${url}`));
  log.plain(c.dim('  Giữ cửa sổ này mở trong lúc dùng. Đóng giao diện là công cụ tự thoát (Ctrl+C để thoát ngay).'));
  if (open) openUi(url, browser);

  const onSignal = () => ui.close('Ctrl+C');
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
  const reason = await ui.closed;
  process.off('SIGINT', onSignal);
  process.off('SIGTERM', onSignal);
  const info = JSON.parse(await fs.readFile(infoFile, 'utf8').catch(() => 'null'));
  if (info?.pid === process.pid) await fs.rm(infoFile, { force: true });
  log.plain(c.dim(`Đã đóng giao diện${reason ? ` (${reason})` : ''}.`));
  return 0;
}

/** Runs `newzen ui` as a hidden, detached process, waits until it answers, then opens its window. */
async function startInBackground({ open, browser, flagToken, infoFile }) {
  const script = fileURLToPath(new URL('../bin/newzen.mjs', import.meta.url));
  const env = { ...process.env, NEWZEN_UI_CHILD: '1' };
  // A token goes through the environment, never the command line that other programs can read.
  if (flagToken) env.NEWZEN_TOKEN = flagToken;
  const child = spawn(process.execPath, [script, 'ui', '--no-open'], { detached: true, stdio: 'ignore', windowsHide: true, env });
  let exited = false;
  child.once('exit', () => (exited = true));
  child.once('error', () => (exited = true));
  child.unref();

  const deadline = Date.now() + 20_000;
  while (!exited && Date.now() < deadline) {
    const info = JSON.parse(await fs.readFile(infoFile, 'utf8').catch(() => 'null'));
    if (info?.pid === child.pid && (await existingInstance(infoFile))) {
      const url = `http://127.0.0.1:${info.port}/?k=${info.key}`;
      log.ok(`${c.bold(`NewZen Clone v${VERSION}`)} đang chạy nền tại ${c.cyan(`http://127.0.0.1:${info.port}`)}`);
      log.plain(c.dim('  Có thể đóng cửa sổ này. Công cụ tự tắt khi bạn đóng cửa sổ giao diện.'));
      if (open) openUi(url, browser);
      else log.plain(c.dim(`  Mở giao diện tại: ${url}`));
      return 0;
    }
    await wait(150);
  }
  if (!exited) child.kill();
  throw new Error(
    exited
      ? 'Giao diện chạy nền dừng ngay khi khởi động. Chạy "newzen ui" (không có --background) để xem lỗi.'
      : 'Giao diện chạy nền không phản hồi sau 20 giây. Chạy "newzen ui" (không có --background) để xem lỗi.',
  );
}

async function existingInstance(infoFile) {
  const info = JSON.parse(await fs.readFile(infoFile, 'utf8').catch(() => 'null'));
  if (!info?.port || !info?.key) return null;
  try {
    const res = await fetch(`http://127.0.0.1:${info.port}/api/ping`, { headers: { 'x-newzen-key': info.key }, signal: AbortSignal.timeout(1500) });
    await res.body?.cancel().catch(() => {});
    return res.ok ? info : null;
  } catch {
    return null;
  }
}

/** Opens the UI as an app window (Chrome/Edge/Cốc Cốc --app), else in the default browser. */
function openUi(url, preference) {
  try {
    const found = findBrowser(preference);
    if (launchDetached(found.exe, [`--app=${url}`, '--new-window', '--window-size=1320,880'])) return;
  } catch {}
  openExternal(url);
}

/**
 * The server itself, without opening anything:
 * { key, port, busy, listen(port, host) → port, close(reason) → closed, closed }.
 * Used by `newzen ui`, by the desktop app (desktop/main.mjs) and by the tests.
 *
 * - idleShutdownMs: close this long after the last window disconnects (0 = never).
 * - firstConnectMs: close if no window connects within this time (0 = never).
 * - desktop: the UI runs inside the desktop app (the page adapts a few things).
 * - readClipboard: how the clipboard login reads the clipboard (the desktop app passes its own).
 */
export function createUiServer({
  flagToken = null,
  idleShutdownMs = IDLE_SHUTDOWN_MS,
  firstConnectMs = 0,
  desktop = false,
  readClipboard: readClip = readClipboard,
} = {}) {
  const key = randomBytes(24).toString('base64url');
  const clients = new Set();
  const previews = new Map();
  const gitAvailable = hasGit();
  let port = 0;
  let everConnected = false;
  let idleTimer = null;
  let firstConnectTimer = null;
  let closing = false;
  let resolveClosed;
  const closed = new Promise((resolve) => (resolveClosed = resolve));

  // ---------- events ----------
  const send = (res, event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  const broadcast = (event, data) => {
    for (const res of clients) send(res, event, data);
  };
  /**
   * Sends the state to the open windows. Never rejects, so timers and watchers may call it without
   * waiting: a state that cannot be built (an unreadable auth.json) is not a failure of the login or
   * job that changed it, and the page learns why from its own GET /api/state.
   */
  const pushState = async () => {
    if (!clients.size) return;
    try {
      broadcast('state', await buildState());
    } catch (err) {
      log.debug('state push:', err?.stack || err);
    }
  };

  // ---------- auth ----------
  let authCache = null;
  // Counts the times the login changed (login, logout, a token the API refused). A check that was
  // still waiting on the API when it changed holds the old login's answer, which is never kept.
  let authGen = 0;
  const resetAuth = () => {
    authCache = null;
    authGen += 1;
  };
  async function authInfo(fresh = false) {
    if (!fresh && authCache && Date.now() - authCache.at < 60_000) return authCache.value;
    const gen = authGen;
    const session = await connect({ flagToken });
    let value;
    if (!session) value = { loggedIn: false };
    else {
      const source = session.auth.source === '--token' || session.auth.source === 'NEWZEN_TOKEN' ? session.auth.source : 'saved';
      const expiresAt = tokenExpiry(session.api.token)?.toISOString() ?? null;
      try {
        const name = displayName(await session.api.me()) || null;
        value = { loggedIn: true, name, initials: initials(name), expiresAt, source };
      } catch (err) {
        value =
          err?.code === 'UNAUTHORIZED'
            ? { loggedIn: false, expired: true, source }
            : { loggedIn: true, name: null, initials: '?', expiresAt, source, warning: `Chưa kiểm tra được tài khoản: ${err.message}` };
      }
    }
    // The login changed while this check ran: its answer may be the old login's, so check again.
    if (gen !== authGen) return authInfo(fresh);
    authCache = { at: Date.now(), value };
    return value;
  }

  async function requireApi() {
    const session = await connect({ flagToken });
    if (!session) throw new HttpError(401, 'Chưa đăng nhập.', 'LOGIN');
    return session.api;
  }

  // ---------- login ----------
  const login = { mode: null, message: null, error: null, startedAt: null, stop: null, token: 0 };
  const loginView = () => ({ mode: login.mode, message: login.message, error: login.error, startedAt: login.startedAt });

  function resetLogin() {
    login.stop?.();
    Object.assign(login, { mode: null, message: null, error: null, startedAt: null, stop: null, token: login.token + 1 });
  }

  async function verify(token) {
    const api = new NewzenApi({ token, apiUrl: settings().apiUrl });
    try {
      return (await api.me()) ?? null;
    } catch (err) {
      if (err?.code === 'UNAUTHORIZED') throw new HttpError(400, 'Token không hợp lệ hoặc đã hết hạn.', 'BAD_TOKEN');
      return null;
    }
  }

  async function finishLogin(token, me, record) {
    await saveAuth({ ...record, token, user: me ? { name: displayName(me) || null } : (record.user ?? null) }, settings().authFile);
    resetAuth();
    resetLogin();
    broadcast('toast', { kind: 'ok', text: `Đăng nhập thành công${me && displayName(me) ? ` — ${displayName(me)}` : ''}` });
    await pushState();
  }

  function startClipboardWatch({ openPage = true } = {}) {
    resetLogin();
    const ticket = login.token;
    login.mode = 'clipboard';
    login.startedAt = Date.now();
    login.message = 'Đang chờ bạn copy nội dung trang phiên đăng nhập (Ctrl+A, Ctrl+C)...';
    if (openPage) openExternal(`${settings().appUrl}/api/auth/session`);
    const tried = new Set();
    let last = null;
    let busy = false;
    const tick = async () => {
      if (busy || login.token !== ticket) return;
      busy = true;
      try {
        let text = null;
        try {
          text = await readClip();
        } catch {
          // A clipboard that cannot be read right now counts as empty: the next tick tries again.
        }
        if (text == null || text === last) return;
        last = text;
        const token = extractToken(text, { strict: true });
        if (!token || tried.has(token)) return;
        tried.add(token);
        try {
          const me = await verify(token);
          if (login.token === ticket) await finishLogin(token, me, { method: 'clipboard', cookies: [] });
        } catch (err) {
          login.error = `Phiên trong clipboard không dùng được: ${err.message}`;
          await pushState();
        }
      } finally {
        busy = false;
      }
    };
    const watch = () => detach('clipboard login', tick());
    const interval = setInterval(watch, 1500);
    const deadline = setTimeout(() => {
      if (login.token !== ticket) return;
      resetLogin();
      login.error = 'Hết thời gian chờ (10 phút). Bấm lại để thử tiếp.';
      pushState();
    }, 10 * 60_000);
    login.stop = () => {
      clearInterval(interval);
      clearTimeout(deadline);
    };
    watch();
  }

  function startAutoLogin({ fresh = false, browser = null } = {}) {
    resetLogin();
    const ticket = login.token;
    login.mode = 'auto';
    login.startedAt = Date.now();
    login.message = 'Đang mở cửa sổ đăng nhập riêng...';
    const s = settings();
    const done = browserLogin({
      browser,
      fresh,
      appUrl: s.appUrl,
      profileDir: s.profileDir,
      verify: (token) => verify(token),
      onStatus: (message) => {
        if (login.token !== ticket) return;
        login.message = clean(stripAnsi(message));
        pushState();
      },
    })
      .then(async (session) => {
        if (login.token !== ticket) return;
        const me = await verify(session.token);
        await finishLogin(session.token, me, {
          method: 'browser',
          user: session.user,
          sessionExpires: session.sessionExpires,
          cookies: keepAuthCookies(session.cookies),
        });
      })
      .catch(async (err) => {
        if (login.token !== ticket) return;
        resetLogin();
        const advice = autoLoginAdvice(err);
        login.error = clean(stripAnsi(`${err?.message || String(err)}${advice ? ` ${advice}` : ''}`));
        await pushState();
      });
    detach('browser login', done);
  }

  // ---------- jobs ----------
  let job = null;
  let jobRun = null;
  let jobTimer = null;
  const jobView = () =>
    job && {
      id: job.id,
      action: job.action,
      status: job.status,
      dryRun: job.dryRun,
      projectId: job.projectId,
      label: job.label,
      dir: job.dir,
      startedAt: job.startedAt,
      endedAt: job.endedAt,
      now: Date.now(),
      total: job.total,
      done: job.done,
      bytes: job.bytes,
      counts: job.counts,
      feed: job.feed,
      error: job.error,
      git: job.git,
      result: job.status === 'running' ? null : summarizeResult(job.result),
    };
  const pushJob = () => {
    if (jobTimer) return;
    jobTimer = setTimeout(() => {
      jobTimer = null;
      broadcast('job', jobView());
    }, 120);
  };

  // Between its check for a running job and the moment the job exists, a start waits on the login
  // (which may be renewed over the network) and on the folder or the listing. It takes the slot
  // before the first wait, so a second start in that time is refused instead of running a second job.
  // The slot holds the start's AbortController, which becomes the job's: a cancel or close() in that
  // time stops the start as it would stop the job, and the server counts as busy meanwhile.
  let starting = null;

  async function startJob(body) {
    if (starting || job?.status === 'running') throw new HttpError(409, BUSY);
    const controller = new AbortController();
    starting = controller;
    // A start that comes in while the server is closing never gets as far as a job.
    if (closing) controller.abort();
    try {
      return await launchJob(body, controller);
    } catch (err) {
      // Stopped while it waited: whatever that wait ended with, the start was cancelled.
      if (controller.signal.aborted) throw new HttpError(409, START_CANCELLED, 'CANCELLED');
      throw err;
    } finally {
      // From here a running job holds the slot by its status; a start that failed has left it free.
      starting = null;
      // A window closed during the start found the server busy: the idle check runs again now.
      scheduleIdleCheck();
    }
  }

  async function launchJob(body, controller) {
    const { signal } = controller;
    // Every wait below may end after a cancel or close(): from there the start goes no further.
    const goOn = () => {
      if (signal.aborted) throw new HttpError(409, START_CANCELLED, 'CANCELLED');
    };
    goOn();
    const action = body.action === 'pull' ? 'pull' : body.action === 'clone' ? 'clone' : null;
    if (!action) throw new HttpError(400, 'Thiếu thao tác (clone hoặc pull).');
    const dir = typeof body.dir === 'string' && body.dir.trim() ? path.resolve(body.dir.trim()) : null;
    if (!dir || !path.isAbsolute(body.dir.trim())) throw new HttpError(400, 'Hãy chọn thư mục lưu (đường dẫn đầy đủ).');
    const concurrency = Math.min(16, Math.max(1, Number.parseInt(body.concurrency, 10) || 6));
    const api = await requireApi();
    goOn();

    let meta = null;
    let target = null;
    let project = null;
    let items = null;
    let include = [];
    if (action === 'clone') {
      target = { projectId: Number(body.projectId), orgId: body.orgId ? Number(body.orgId) : null, url: null };
      if (!Number.isInteger(target.projectId) || target.projectId <= 0) throw new HttpError(400, 'ID project không hợp lệ.');
      const where = await inspectFolder(dir, target.projectId);
      goOn();
      if (where.state === 'clone') throw new HttpError(409, 'Thư mục này đã là bản clone của project — hãy dùng "Cập nhật".');
      if (!['new', 'empty'].includes(where.state)) throw new HttpError(409, 'Thư mục này đã có dữ liệu. Chọn một thư mục mới hoặc thư mục trống.');
      let cached = previews.get(target.projectId);
      if (!cached || Date.now() - cached.at >= PREVIEW_TTL) {
        const fetched = await fetchProject(api, target.projectId);
        goOn();
        const listed = await api.listFiles(target.projectId, { signal });
        goOn();
        cached = { at: Date.now(), project: fetched, items: listed, summary: summarizeListing(listed) };
        previews.set(target.projectId, cached);
      }
      project = cached.project;
      items = cached.items;
      if (Array.isArray(body.selection)) {
        const { top } = cached.summary;
        const chosen = body.selection.map(String);
        if (top.length && !chosen.length) throw new HttpError(400, 'Chưa chọn thư mục nào để tải.');
        // The entries were picked from an earlier preview, and the web may have renamed or deleted
        // them since. The ones still there are used; with none left, nothing would narrow the clone
        // down and it would download the whole project.
        if (chosen.length && !top.some((entry) => chosen.includes(entry.name))) {
          throw new HttpError(409, 'Các mục bạn chọn không còn trên web. Bấm “Xem project” để tải lại danh sách.');
        }
        include = selectionToInclude(top, chosen);
      }
    } else {
      meta = await readProject(dir).catch(() => null);
      goOn();
      if (!meta?.projectId) throw new HttpError(400, 'Thư mục này không phải bản clone của project nào.');
      if (body.projectId && Number(body.projectId) !== Number(meta.projectId)) throw new HttpError(409, 'Thư mục này là bản clone của một project khác.');
      // A pull always lists the project again (items stays null): a listing kept from a preview or
      // a clone would miss the files added or deleted on the web since.
    }

    const info = project ? describeProject(project, target) : null;
    job = {
      id: randomBytes(6).toString('hex'),
      action,
      status: 'running',
      dryRun: action === 'pull' && Boolean(body.dryRun),
      projectId: action === 'clone' ? target.projectId : meta.projectId,
      label: action === 'clone' ? info.label : clean(meta.name || `project #${meta.projectId}`),
      dir,
      startedAt: Date.now(),
      endedAt: null,
      total: 0,
      done: 0,
      bytes: 0,
      counts: {},
      feed: [],
      seq: 0,
      error: null,
      git: null,
      result: null,
      controller,
    };
    const current = job;
    const onEvent = (event) => {
      if (job !== current) return;
      if (event.type === 'start') current.total = event.total;
      else if (event.type === 'file' || event.type === 'deleted') {
        const status = event.type === 'deleted' ? 'deleted' : event.status;
        if (event.type === 'file') {
          current.done = event.done;
          current.bytes = event.totalBytes;
        }
        current.counts[status] = (current.counts[status] ?? 0) + 1;
        current.seq += 1;
        current.feed.push({ seq: current.seq, path: event.path, status, bytes: event.bytes ?? 0, error: event.error ?? null });
        if (current.feed.length > 16) current.feed.shift();
      }
      pushJob();
    };

    jobRun = (async () => {
      try {
        const common = { api, concurrency, signal: controller.signal, items, onEvent, showProgress: false };
        const outcome =
          action === 'clone'
            ? await runClone({ ...common, target, project, dir, include, git: body.git !== false && gitAvailable })
            : await runPull({
                ...common,
                dir,
                meta,
                dryRun: current.dryRun,
                force: Boolean(body.force),
                allowMassDelete: Boolean(body.allowMassDelete),
                commit: body.commit !== false && gitAvailable,
              });
        current.result = outcome.result;
        current.git = outcome.git ?? null;
        if (outcome.result.unauthorized) {
          current.status = 'failed';
          current.error = loginExpired(current.dryRun);
          resetAuth();
        } else if (outcome.result.aborted) current.status = 'cancelled';
        else current.status = 'done';
      } catch (err) {
        current.status = controller.signal.aborted ? 'cancelled' : 'failed';
        current.error = jobError(err, current.dryRun);
        if (err?.code === 'UNAUTHORIZED') resetAuth();
      } finally {
        current.endedAt = Date.now();
        clearTimeout(jobTimer);
        jobTimer = null;
        broadcast('job', jobView());
        await pushState();
        scheduleIdleCheck();
      }
    })();
    detach('job', jobRun);
    broadcast('job', jobView());
    return jobView();
  }

  // ---------- state ----------
  async function buildState() {
    const prefs = await loadPrefs();
    return {
      version: VERSION,
      desktop,
      platform: process.platform,
      sep: path.sep,
      appUrl: settings().appUrl,
      auth: await authInfo(),
      login: loginView(),
      cloneRoot: defaultCloneRoot(prefs),
      recent: await listRecent(),
      git: gitAvailable,
      job: jobView(),
    };
  }

  // ---------- routes ----------
  const routes = {
    'GET /api/ping': async () => ({ ok: true, version: VERSION }),
    'GET /api/state': async () => buildState(),
    'POST /api/login/paste': async (body) => {
      const token = extractToken(String(body.text ?? ''));
      if (!token) throw new HttpError(400, 'Không thấy token trong nội dung vừa dán. Copy cả trang /api/auth/session (Ctrl+A, Ctrl+C).');
      const me = await verify(token);
      await finishLogin(token, me, { method: 'paste', cookies: [] });
      return { ok: true };
    },
    'POST /api/login/clipboard': async (body) => {
      startClipboardWatch({ openPage: body.open !== false });
      await pushState();
      return { ok: true };
    },
    'POST /api/login/auto': async (body) => {
      startAutoLogin({ fresh: Boolean(body.fresh) });
      await pushState();
      return { ok: true };
    },
    'POST /api/login/cancel': async () => {
      resetLogin();
      await pushState();
      return { ok: true };
    },
    'POST /api/logout': async () => {
      resetLogin();
      await clearAuth(settings().authFile);
      resetAuth();
      await pushState();
      return { ok: true };
    },
    'POST /api/preview': async (body) => {
      const target = parseProjectRef(String(body.ref ?? '').replace(/^["']+|["']+$/g, '').trim());
      const api = await requireApi();
      const [project, items] = await Promise.all([fetchProject(api, target.projectId), api.listFiles(target.projectId)]);
      const info = describeProject(project, target);
      const summary = summarizeListing(items);
      previews.set(target.projectId, { at: Date.now(), project, items, summary });
      const recent = (await listRecent()).find((entry) => entry.exists && Number(entry.projectId) === target.projectId);
      const dir = recent?.dir ?? path.join(defaultCloneRoot(await loadPrefs()), info.dirName);
      const appUrl = settings().appUrl;
      return {
        project: {
          id: target.projectId,
          orgId: info.orgId,
          name: info.name,
          code: info.code,
          domain: info.domain,
          label: info.label,
          dirName: info.dirName,
          dashboardUrl: info.orgId ? `${appUrl}/organization-${info.orgId}/projects/${target.projectId}/files` : appUrl,
        },
        summary,
        dir,
        folder: folderView(await inspectFolder(dir, target.projectId)),
      };
    },
    'POST /api/folder/check': async (body) => {
      const dir = String(body.dir ?? '').trim();
      if (!dir || !path.isAbsolute(dir)) return { state: 'invalid', dir };
      return folderView(await inspectFolder(dir, Number(body.projectId) || 0));
    },
    'GET /api/folders': async (_body, url) => listFolders(url.searchParams.get('path')),
    'POST /api/folders/create': async (body) => {
      const parent = String(body.parent ?? '');
      const name = safeDirName(String(body.name ?? '').trim());
      if (!path.isAbsolute(parent) || !name || name !== String(body.name ?? '').trim()) throw new HttpError(400, 'Tên thư mục không hợp lệ.');
      const dir = path.join(parent, name);
      await fs.mkdir(dir).catch((err) => {
        throw new HttpError(400, err.code === 'EEXIST' ? 'Thư mục này đã có.' : `Không tạo được thư mục: ${err.message}`);
      });
      return { path: dir };
    },
    'POST /api/jobs': async (body) => startJob(body),
    'POST /api/jobs/cancel': async () => {
      // A start still on its way to the job is stopped too: it answers with CANCELLED.
      starting?.abort();
      if (job?.status === 'running') job.controller.abort();
      return { ok: true };
    },
    'POST /api/jobs/clear': async () => {
      if (job?.status !== 'running') job = null;
      broadcast('job', jobView());
      return { ok: true };
    },
    'POST /api/open': async (body) => {
      const dir = String(body.dir ?? '');
      const ok = path.isAbsolute(dir) && (await fs.stat(dir).then((st) => st.isDirectory(), () => false));
      if (!ok) throw new HttpError(400, 'Thư mục không còn tồn tại.');
      openExternal(dir);
      return { ok: true };
    },
    'POST /api/recent/forget': async (body) => {
      await forgetRecent(String(body.dir ?? ''));
      await pushState();
      return { ok: true };
    },
    'POST /api/shutdown': async () => {
      setTimeout(() => close('đóng từ giao diện'), 150);
      return { ok: true };
    },
  };

  // ---------- http ----------
  const allowedHost = (req) => {
    const hostHeader = String(req.headers.host ?? '').toLowerCase();
    return hostHeader === `127.0.0.1:${port}` || hostHeader === `localhost:${port}`;
  };
  const allowedOrigin = (req) => {
    const origin = req.headers.origin;
    if (origin && origin !== `http://127.0.0.1:${port}` && origin !== `http://localhost:${port}`) return false;
    const site = req.headers['sec-fetch-site'];
    return !site || site === 'same-origin' || site === 'none';
  };

  function reply(res, status, data) {
    const body = JSON.stringify(data);
    res.writeHead(status, { ...SECURITY_HEADERS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(body);
  }

  async function readJsonBody(req) {
    if (!/^application\/json\b/i.test(req.headers['content-type'] ?? '')) throw new HttpError(415, 'Cần Content-Type: application/json');
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 1024 * 1024) throw new HttpError(413, 'Nội dung quá lớn.');
      chunks.push(chunk);
    }
    if (!size) return {};
    try {
      const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    } catch {
      throw new HttpError(400, 'JSON không hợp lệ.');
    }
  }

  async function serveStatic(req, res, pathname) {
    const entry = STATIC.get(pathname);
    if (!entry || (req.method !== 'GET' && req.method !== 'HEAD')) {
      res.writeHead(404, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    const [file, type] = entry;
    const body = await fs.readFile(path.join(UI_DIR, file));
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'Content-Type': type,
      'Cache-Control': 'no-cache',
      ...(type.startsWith('text/html') ? { 'Content-Security-Policy': CSP } : {}),
    });
    res.end(req.method === 'HEAD' ? undefined : body);
  }

  function openEvents(req, res) {
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
    });
    res.write('retry: 2000\n\n');
    clients.add(res);
    everConnected = true;
    clearTimeout(idleTimer);
    clearTimeout(firstConnectTimer);
    const ping = setInterval(() => res.write(': ping\n\n'), 15_000);
    req.on('close', () => {
      clearInterval(ping);
      clients.delete(res);
      scheduleIdleCheck();
    });
    detach('first state', buildState().then((state) => send(res, 'state', state)));
  }

  async function handleRequest(req, res) {
    let url;
    try {
      url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);
    } catch {
      res.writeHead(400).end();
      return;
    }
    if (!allowedHost(req)) {
      res.writeHead(421, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Misdirected request');
      return;
    }
    if (!url.pathname.startsWith('/api/')) {
      await serveStatic(req, res, url.pathname).catch(() => {
        if (!res.headersSent) res.writeHead(500).end();
      });
      return;
    }
    if (!allowedOrigin(req) || !sameSecret(req.headers['x-newzen-key'], key)) {
      reply(res, 403, { error: 'Phiên giao diện không hợp lệ. Mở lại NewZen Clone.', code: 'KEY' });
      return;
    }
    if (url.pathname === '/api/events' && req.method === 'GET') {
      openEvents(req, res);
      return;
    }
    const handler = routes[`${req.method} ${url.pathname}`];
    if (!handler) {
      reply(res, 404, { error: 'Không có API này.' });
      return;
    }
    try {
      const body = req.method === 'POST' ? await readJsonBody(req) : {};
      reply(res, 200, await handler(body, url));
    } catch (err) {
      if (err instanceof HttpError) reply(res, err.status, { error: err.message, code: err.code });
      else if (err instanceof UsageError) reply(res, 400, { error: err.message });
      else if (err instanceof ApiError && err.code === 'UNAUTHORIZED') {
        resetAuth();
        reply(res, 401, { error: 'Phiên đăng nhập đã hết hạn. Đăng nhập lại.', code: 'LOGIN' });
      } else if (err instanceof ApiError) {
        const status = err.code === 'NOT_FOUND' ? 404 : err.code === 'FORBIDDEN' ? 403 : 502;
        reply(res, status, { error: clean(err.message), code: err.code });
      } else {
        log.debug(err?.stack || err);
        reply(res, 500, { error: clean(err?.message || String(err)) });
      }
    }
  }

  // The http module does not wait on its handler, so each request runs detached.
  const server = http.createServer((req, res) => detach('request', handleRequest(req, res)));
  server.keepAliveTimeout = 5000;

  /** A download or update runs, or is on its way to running (see startJob). */
  const isBusy = () => Boolean(starting) || job?.status === 'running';

  function scheduleIdleCheck() {
    clearTimeout(idleTimer);
    if (closing || !everConnected || !idleShutdownMs) return;
    idleTimer = setTimeout(() => {
      if (!clients.size && !isBusy() && login.mode !== 'auto') close('không còn cửa sổ giao diện nào mở');
    }, idleShutdownMs);
  }

  /**
   * Stops the server. A running download is cancelled first, and given a few seconds to record
   * what it already wrote, so the next "Cập nhật" picks up where it stopped. A start that has not
   * made its job yet is cancelled too and never makes it (it writes nothing before that).
   * Resolves like `closed`.
   */
  function close(reason = '') {
    if (closing) return closed;
    closing = true;
    clearTimeout(idleTimer);
    clearTimeout(firstConnectTimer);
    resetLogin();
    starting?.abort();
    const running = job?.status === 'running' ? jobRun : null;
    if (running) job.controller.abort();
    Promise.race([running ?? Promise.resolve(), idleWait(running ? SETTLE_MS : 0)])
      .catch(() => {})
      .then(() => {
        for (const res of clients) res.end();
        clients.clear();
        server.close(() => resolveClosed(reason));
        server.closeAllConnections?.();
      });
    return closed;
  }

  return {
    key,
    closed,
    close,
    get port() {
      return port;
    },
    /** True while a download or update is running, or starting (closing now would stop it). */
    get busy() {
      return isBusy();
    },
    listen(wanted = 0, host = '127.0.0.1') {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(wanted, host, () => {
          server.off('error', reject);
          port = server.address().port;
          if (firstConnectMs && !everConnected) {
            firstConnectTimer = setTimeout(() => {
              if (!everConnected) close('không có cửa sổ giao diện nào kết nối');
            }, firstConnectMs);
          }
          resolve(port);
        });
      });
    },
  };
}
