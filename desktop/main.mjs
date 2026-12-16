// NewZen Clone — the desktop app (Electron).
//
// It runs the same local server as `newzen ui` inside this process and shows it in a window of its
// own, so nothing else has to be started or kept open. The window only ever shows that local page;
// links to anything else open in the default browser. Through desktop/preload.cjs the page gets a
// few native abilities: the system folder picker, taskbar progress, notifications and whether a
// newer version is out.
import { app, BrowserWindow, Menu, Notification, clipboard, dialog, ipcMain, nativeTheme, net, screen, session, shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createUiServer } from '../src/server.mjs';

// Windows: never run a program found in the current folder by bare name (see bin/newzen.mjs).
if (process.platform === 'win32') process.env.NoDefaultCurrentDirectoryInExePath = '1';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PRODUCT = 'NewZen Clone';
const APP_ID = 'io.github.nhat12072002.newzenclone';
const REPO = 'Nhat12072002/clone-web-newzen';
const LATEST_RELEASE = `https://github.com/${REPO}/releases/latest`;
// The update check never starts sooner than this after the start, so it never slows the start down.
const UPDATE_DELAY_MS = 4000;
const ICON = path.join(HERE, 'icon.png');
const BACKGROUND = '#050912';
// The page's top bar doubles as the title bar: same colour and height as `.is-desktop .topbar`
// in ui/app.css. The window buttons are drawn over its right end (left end on macOS).
const TITLE_BAR = { color: '#070c17', symbolColor: '#cbd5e1', height: 64 };
const MIN_SIZE = { width: 940, height: 620 };
const START = Date.now();
// NEWZEN_DEBUG=1 prints the app's lifecycle with timings (run the .exe from a terminal to see it).
const trace = process.env.NEWZEN_DEBUG ? (...args) => console.log(`[newzen +${Date.now() - START}ms]`, ...args) : () => {};

// A rejection that nothing handles is logged and the app goes on: it must never become an uncaught
// exception, whose error box would block this process (the download, the server and the page).
process.on('unhandledRejection', (reason) => {
  try {
    console.error('[newzen] unhandled rejection:', reason instanceof Error ? reason.message : reason);
    trace('unhandled rejection', reason instanceof Error ? reason.stack : reason);
  } catch {
    // Logging must not throw either (a value that cannot be turned into text): that would be the
    // very uncaught exception this handler is here to prevent.
  }
});

app.setName(PRODUCT);
// Where the window's own data (size, position, browser cache) lives; NEWZEN_USER_DATA moves it.
// The tool's data (login, preferences) follows NEWZEN_HOME, shared with the command line.
if (process.env.NEWZEN_USER_DATA) app.setPath('userData', path.resolve(process.env.NEWZEN_USER_DATA));
if (process.platform === 'win32') app.setAppUserModelId(APP_ID);

if (!app.requestSingleInstanceLock()) app.quit();
else run();

function run() {
  let win = null;
  let ui = null;
  let origin = null;
  let serverStopped = false;
  let stopConfirmed = false; // the user chose "Dừng tải và thoát": closing goes ahead from now on
  let asking = false; // the "Đang tải dở" prompt is open
  let update = null; // this start's update check (see findUpdate)
  const notes = new Set(); // shown notifications, kept alive so their click handlers still run

  const isOurs = (url) => {
    try {
      return origin !== null && new URL(url).origin === origin;
    } catch {
      return false;
    }
  };
  const openOutside = (url) => {
    try {
      const target = new URL(url);
      if (target.protocol === 'https:' || target.protocol === 'http:') shell.openExternal(target.href);
    } catch {}
  };
  const focusWindow = () => {
    if (!win || win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  };

  // Opening the app again just brings this window back.
  app.on('second-instance', focusWindow);

  // Whatever the page does, it cannot open other windows, embed other pages or navigate away.
  app.on('web-contents-created', (_event, contents) => {
    contents.on('will-attach-webview', (event) => event.preventDefault());
    contents.setWindowOpenHandler(({ url }) => {
      openOutside(url);
      return { action: 'deny' };
    });
    contents.on('will-navigate', (event, url) => {
      if (isOurs(url)) return;
      event.preventDefault();
      openOutside(url);
    });
  });

  app.on('window-all-closed', () => {
    trace('window-all-closed');
    app.quit();
  });

  // Quitting stops the server first: a running download is cancelled and given a moment to record
  // what it already wrote (see close() in src/server.mjs), then the app quits for real.
  app.on('before-quit', (event) => {
    trace('before-quit', { serverStopped, busy: ui?.busy });
    if (!ui || serverStopped) return;
    event.preventDefault();
    // macOS: Cmd+Q, the app menu and the Dock quit without closing the window first. During a
    // download the window's own close prompt decides instead (see askToStop).
    if (ui.busy && !stopConfirmed && win && !win.isDestroyed()) {
      if (asking) focusWindow();
      else win.close();
      return;
    }
    ui.close('ứng dụng thoát');
  });
  app.on('will-quit', () => trace('will-quit'));
  app.on('quit', () => trace('quit'));
  process.on('exit', (code) => trace('process exit', code));

  app
    .whenReady()
    .then(start)
    .catch((err) => {
      dialog.showErrorBox(`Không mở được ${PRODUCT}`, String(err?.message || err));
      app.exit(1);
    });

  async function start() {
    nativeTheme.themeSource = 'dark';
    Menu.setApplicationMenu(buildMenu());
    lockDownSession();

    ui = createUiServer({ desktop: true, idleShutdownMs: 0, readClipboard: async () => clipboard.readText() });
    ui.closed.then((reason) => {
      trace('server closed', reason);
      serverStopped = true;
      app.quit();
    });
    const port = await ui.listen(0, '127.0.0.1');
    origin = `http://127.0.0.1:${port}`;
    trace('server listening', port);
    registerIpc();
    win = createWindow(`${origin}/?k=${ui.key}`);
  }

  function createWindow(url) {
    const mac = process.platform === 'darwin';
    const saved = loadWindowState();
    const window = new BrowserWindow({
      ...saved.bounds,
      minWidth: MIN_SIZE.width,
      minHeight: MIN_SIZE.height,
      show: false,
      title: PRODUCT,
      icon: ICON,
      backgroundColor: BACKGROUND,
      titleBarStyle: 'hidden',
      titleBarOverlay: mac ? true : TITLE_BAR,
      ...(mac ? { trafficLightPosition: { x: 18, y: 25 } } : {}),
      webPreferences: {
        preload: path.join(HERE, 'preload.cjs'),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        spellcheck: false,
        // Keeps progress and notifications going while the window is minimised.
        backgroundThrottling: false,
        devTools: !app.isPackaged || process.env.NEWZEN_DEVTOOLS === '1',
      },
    });
    if (saved.maximized) window.maximize();
    window.once('ready-to-show', () => window.show());
    window.on('focus', () => window.flashFrame(false));
    window.on('close', (event) => {
      trace('window close', { busy: ui?.busy, asking, stopConfirmed });
      if (ui?.busy && !serverStopped && !stopConfirmed) {
        // Ask first (once, however often closing is tried meanwhile); askToStop closes the window
        // again if the user chooses to stop.
        event.preventDefault();
        if (!asking) askToStop(window);
        return;
      }
      saveWindowState(window);
    });
    window.on('closed', () => {
      if (win === window) win = null;
    });
    window.webContents.on('render-process-gone', (_event, details) => {
      if (details.reason !== 'clean-exit' && !window.isDestroyed()) window.reload();
    });
    window.loadURL(url);
    return window;
  }

  /**
   * Asks whether to stop the running download and quit, and closes the window again if so. The
   * prompt does not block this process: the download, the server and the page all run here and keep
   * going while it is open.
   */
  async function askToStop(window) {
    asking = true;
    try {
      focusWindow(); // a minimised window would hide its prompt
      const { response } = await dialog.showMessageBox(window, {
        type: 'warning',
        title: PRODUCT,
        message: 'Đang tải dở một project',
        detail: 'Thoát bây giờ sẽ dừng lượt tải. Các file đã tải xong vẫn được giữ, lần sau có thể tải tiếp.',
        buttons: ['Dừng tải và thoát', 'Tiếp tục tải'],
        defaultId: 1,
        cancelId: 1,
        noLink: true,
      });
      trace('stop prompt', { response });
      if (response !== 0 || window.isDestroyed()) return;
      stopConfirmed = true;
      window.close();
    } catch (err) {
      trace('stop prompt failed', err?.stack ?? err);
    } finally {
      asking = false;
    }
  }

  /** Every call from the page is checked: it must come from our own page in our own window. */
  function registerIpc() {
    const fromUi = (event) => Boolean(win) && event.sender === win.webContents && isOurs(event.senderFrame?.url ?? '');

    ipcMain.handle('newzen:pick-folder', async (event, options) => {
      if (!fromUi(event)) return null;
      const wanted = typeof options?.defaultPath === 'string' ? options.defaultPath : '';
      const result = await dialog.showOpenDialog(win, {
        title: String(options?.title ?? 'Chọn thư mục').slice(0, 200),
        defaultPath: path.isAbsolute(wanted) ? wanted : undefined,
        buttonLabel: 'Chọn thư mục này',
        properties: ['openDirectory', 'createDirectory', 'dontAddToRecent'],
      });
      return result.canceled ? null : (result.filePaths[0] ?? null);
    });

    ipcMain.on('newzen:progress', (event, value) => {
      if (!fromUi(event)) return;
      const progress = Number(value);
      if (Number.isFinite(progress)) win.setProgressBar(progress);
    });

    ipcMain.on('newzen:notify', (event, message) => {
      if (!fromUi(event) || win.isFocused()) return;
      if (process.platform === 'win32') win.flashFrame(true);
      notify(String(message?.title ?? PRODUCT).slice(0, 120), String(message?.body ?? '').slice(0, 300), focusWindow);
    });

    // The page asks once per load whether a newer version is out, and shows the notice itself.
    ipcMain.handle('newzen:get-update', (event) => (fromUi(event) ? findUpdate() : null));
  }

  function notify(title, body, onClick) {
    if (!Notification.isSupported()) return;
    const note = new Notification({ title, body, icon: ICON });
    notes.add(note);
    note.on('click', () => onClick?.());
    note.on('close', () => notes.delete(note));
    note.show();
  }

  /**
   * Whether GitHub has a newer release: resolves with { version, url } or null, and never rejects.
   * Checked at most once per start (every later ask gets the same answer), and never sooner than
   * UPDATE_DELAY_MS after the start. Only looks; never downloads anything. Off when running from
   * source and when NEWZEN_NO_UPDATE_CHECK is set; NEWZEN_FAKE_UPDATE=<version> pretends that version
   * is out, without asking GitHub (for testing).
   */
  function findUpdate() {
    update ??= checkForUpdate().then(
      (found) => {
        trace('update check', found);
        return found;
      },
      (err) => {
        trace('update check failed', err?.message ?? err);
        return null;
      },
    );
    return update;
  }

  async function checkForUpdate() {
    const fake = process.env.NEWZEN_FAKE_UPDATE;
    if (!fake && (process.env.NEWZEN_NO_UPDATE_CHECK || !app.isPackaged)) return null;
    await new Promise((resolve) => setTimeout(resolve, START + UPDATE_DELAY_MS - Date.now()));
    if (fake) {
      const version = cleanVersion(fake);
      return version ? { version, url: LATEST_RELEASE } : null;
    }
    const res = await net.fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
      headers: { accept: 'application/vnd.github+json', 'user-agent': `newzen-clone/${app.getVersion()}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return null;
    const release = await res.json();
    const version = cleanVersion(release?.tag_name);
    if (!version || !isNewer(version, app.getVersion())) return null;
    return { version, url: releasePage(release.html_url) };
  }

  function buildMenu() {
    const mac = process.platform === 'darwin';
    const dev = !app.isPackaged || process.env.NEWZEN_DEVTOOLS === '1';
    return Menu.buildFromTemplate([
      ...(mac ? [{ role: 'appMenu' }] : []),
      { role: 'editMenu' },
      {
        label: 'Xem',
        submenu: [
          { role: 'resetZoom', label: 'Cỡ chữ mặc định' },
          { role: 'zoomIn', label: 'Phóng to' },
          { role: 'zoomIn', accelerator: 'CommandOrControl+=', visible: false },
          { role: 'zoomOut', label: 'Thu nhỏ' },
          ...(dev ? [{ type: 'separator' }, { role: 'reload' }, { role: 'toggleDevTools' }] : []),
        ],
      },
      ...(mac ? [{ role: 'windowMenu' }] : []),
    ]);
  }
}

/** The page may copy text to the clipboard; every other permission (camera, location…) is refused. */
function lockDownSession() {
  const allowed = new Set(['clipboard-sanitized-write']);
  session.defaultSession.setPermissionRequestHandler((_contents, permission, callback) => callback(allowed.has(permission)));
  session.defaultSession.setPermissionCheckHandler((_contents, permission) => allowed.has(permission));
}

/** A release version (1.2.0, v1.2.0, 1.2.0-beta.1) without its "v", or null for anything else. */
function cleanVersion(value) {
  const version = String(value ?? '').trim().replace(/^v/i, '');
  return /^\d{1,9}\.\d{1,9}(\.\d{1,9})?(-[0-9A-Za-z.-]{1,40})?$/.test(version) ? version : null;
}

/** The release's own page if it is one of this repository's pages, else the latest release's. */
function releasePage(value) {
  try {
    const url = new URL(String(value));
    if (url.href.startsWith(`https://github.com/${REPO}/`)) return url.href;
  } catch {}
  return LATEST_RELEASE;
}

function isNewer(candidate, current) {
  const parse = (version) => String(version).split('-')[0].split('.').map((part) => Number.parseInt(part, 10));
  const a = parse(candidate);
  const b = parse(current);
  if (a.length < 2 || a.some(Number.isNaN) || b.some(Number.isNaN)) return false;
  for (let i = 0; i < 3; i += 1) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  }
  return false;
}

// ---------- window size and position, remembered between starts ----------

const stateFile = () => path.join(app.getPath('userData'), 'window-state.json');

function loadWindowState() {
  const area = screen.getPrimaryDisplay().workArea;
  const fallback = {
    bounds: { width: Math.min(1320, area.width - 40), height: Math.min(880, area.height - 40) },
    maximized: false,
  };
  try {
    const saved = JSON.parse(fs.readFileSync(stateFile(), 'utf8'));
    const b = saved?.bounds;
    if (!b || ![b.x, b.y, b.width, b.height].every(Number.isFinite)) return fallback;
    const work = screen.getDisplayMatching(b).workArea;
    const width = Math.max(MIN_SIZE.width, Math.min(b.width, work.width));
    const height = Math.max(MIN_SIZE.height, Math.min(b.height, work.height));
    // Only reuse the position if the title bar would still be on a screen.
    const onScreen = b.x < work.x + work.width - 120 && b.x + width > work.x + 120 && b.y >= work.y - 10 && b.y < work.y + work.height - 80;
    return { bounds: onScreen ? { x: b.x, y: b.y, width, height } : { width, height }, maximized: Boolean(saved.maximized) };
  } catch {
    return fallback;
  }
}

function saveWindowState(window) {
  try {
    fs.mkdirSync(app.getPath('userData'), { recursive: true });
    fs.writeFileSync(stateFile(), JSON.stringify({ bounds: window.getNormalBounds(), maximized: window.isMaximized() }));
  } catch {}
}
