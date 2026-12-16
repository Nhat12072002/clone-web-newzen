// NewZen Clone — the desktop app (Electron).
//
// It runs the same local server as `newzen ui` inside this process and shows it in a window of its
// own, so nothing else has to be started or kept open. The window only ever shows that local page;
// links to anything else open in the default browser. Through desktop/preload.cjs the page gets a
// few native abilities: the system folder picker, taskbar progress and notifications.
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
const ICON = path.join(HERE, 'icon.png');
const BACKGROUND = '#050912';
// The page's top bar doubles as the title bar: same colour and height as `.is-desktop .topbar`
// in ui/app.css. The window buttons are drawn over its right end (left end on macOS).
const TITLE_BAR = { color: '#070c17', symbolColor: '#cbd5e1', height: 64 };
const MIN_SIZE = { width: 940, height: 620 };
const START = Date.now();
// NEWZEN_DEBUG=1 prints the app's lifecycle with timings (run the .exe from a terminal to see it).
const trace = process.env.NEWZEN_DEBUG ? (...args) => console.log(`[newzen +${Date.now() - START}ms]`, ...args) : () => {};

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
    trace('before-quit', { serverStopped });
    if (!ui || serverStopped) return;
    event.preventDefault();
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
    if (app.isPackaged && !process.env.NEWZEN_NO_UPDATE_CHECK) setTimeout(checkForUpdate, 5000);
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
      trace('window close', { busy: ui?.busy });
      if (ui?.busy && !serverStopped && !confirmStop(window)) {
        event.preventDefault();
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

  function confirmStop(window) {
    const choice = dialog.showMessageBoxSync(window, {
      type: 'warning',
      title: PRODUCT,
      message: 'Đang tải dở một project',
      detail: 'Thoát bây giờ sẽ dừng lượt tải. Phần đã tải vẫn được giữ — lần sau bấm “Cập nhật” để tải nốt.',
      buttons: ['Dừng tải và thoát', 'Tiếp tục tải'],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    });
    return choice === 0;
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
  }

  function notify(title, body, onClick) {
    if (!Notification.isSupported()) return;
    const note = new Notification({ title, body, icon: ICON });
    notes.add(note);
    note.on('click', () => onClick?.());
    note.on('close', () => notes.delete(note));
    note.show();
  }

  /** Tells the user, once per start, when GitHub has a newer release. Never downloads anything. */
  async function checkForUpdate() {
    try {
      const res = await net.fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
        headers: { accept: 'application/vnd.github+json', 'user-agent': `newzen-clone/${app.getVersion()}` },
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) return;
      const release = await res.json();
      const latest = String(release?.tag_name ?? '').replace(/^v/i, '');
      if (!isNewer(latest, app.getVersion())) return;
      const page =
        typeof release.html_url === 'string' && release.html_url.startsWith(`https://github.com/${REPO}/`)
          ? release.html_url
          : `https://github.com/${REPO}/releases/latest`;
      notify(`Đã có ${PRODUCT} ${latest}`, 'Bấm để mở trang tải bản mới.', () => shell.openExternal(page));
    } catch {}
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
