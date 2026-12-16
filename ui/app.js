// NewZen Clone — giao diện web. DOM thuần, không framework, không tải gì từ Internet.
// Mọi chuỗi đến từ máy chủ (tên file, tên project, thông báo) đều được chèn dưới dạng text.

const NS = 'http://www.w3.org/2000/svg';
const ICONS = {
  search: ['M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14z', 'M20.5 20.5 16 16'],
  folder: ['M3.5 7.5a2 2 0 0 1 2-2h3.6l2 2h7.4a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z'],
  folderOpen: ['M3.5 17.5v-10a2 2 0 0 1 2-2h3.6l2 2h6.4a2 2 0 0 1 2 2v1', 'M3.5 17.5 5.6 11a2 2 0 0 1 1.9-1.4h12.2a1.2 1.2 0 0 1 1.1 1.6l-2 6.1a2 2 0 0 1-1.9 1.4H5.5a2 2 0 0 1-2-2z'],
  file: ['M13.5 3.5h-6a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2V8.5z', 'M13.5 3.5v5h5'],
  download: ['M12 4v11', 'm7 10.5 5 5 5-5', 'M5 20h14'],
  refresh: ['M20 12a8 8 0 1 1-2.35-5.65', 'M20 4.5V9h-4.5'],
  check: ['m5 12.5 4.5 4.5L19 7.5'],
  x: ['M6.5 6.5l11 11', 'M17.5 6.5l-11 11'],
  alert: ['M12 4 2.8 19.5h18.4z', 'M12 10v4.2', 'M12 17h.01'],
  info: ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z', 'M12 11v5', 'M12 8h.01'],
  external: ['M14 4h6v6', 'M20 4l-9 9', 'M18 14v4.5a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 4 18.5v-11A1.5 1.5 0 0 1 5.5 6H10'],
  chevronDown: ['m6 9 6 6 6-6'],
  chevronRight: ['m9 6 6 6-6 6'],
  logout: ['M14.5 4.5h3a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2h-3', 'M10 16l-4-4 4-4', 'M6 12h10'],
  copy: ['M9 9.5A1.5 1.5 0 0 1 10.5 8h8A1.5 1.5 0 0 1 20 9.5v9a1.5 1.5 0 0 1-1.5 1.5h-8A1.5 1.5 0 0 1 9 18.5z', 'M15 8V5.5A1.5 1.5 0 0 0 13.5 4h-8A1.5 1.5 0 0 0 4 5.5v9A1.5 1.5 0 0 0 5.5 16H9'],
  plus: ['M12 5v14', 'M5 12h14'],
  minus: ['M5 12h14'],
  home: ['M3.5 11 12 4l8.5 7', 'M5.5 9.5v9a1 1 0 0 0 1 1h3.5v-6h4v6h3.5a1 1 0 0 0 1-1v-9'],
  drive: ['M3.5 13.5h17v4a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z', 'M3.5 13.5 6 6.2A1.8 1.8 0 0 1 7.7 5h8.6A1.8 1.8 0 0 1 18 6.2l2.5 7.3', 'M16.5 16.5h.01'],
  git: ['M6 3.5v11', 'M18 9a2.75 2.75 0 1 0 0-5.5A2.75 2.75 0 0 0 18 9z', 'M6 20.5a2.75 2.75 0 1 0 0-5.5 2.75 2.75 0 0 0 0 5.5z', 'M18 9a9 9 0 0 1-9 9'],
  globe: ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z', 'M3.5 9h17', 'M3.5 15h17', 'M12 3a14 14 0 0 1 0 18', 'M12 3a14 14 0 0 0 0 18'],
  key: ['M14.5 14a5 5 0 1 0-4.6-3.1L3.5 17.3v3.2h3.2l.8-.8v-1.9h1.9l1.6-1.6v-1.9l.4-.4A5 5 0 0 0 14.5 14z', 'M16 8.5h.01'],
  clock: ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z', 'M12 7.5V12l3 2'],
  stop: ['M7.5 6.5h9a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1z'],
  eye: ['M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z', 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z'],
  power: ['M12 3.5v8', 'M7 6.5a7.5 7.5 0 1 0 10 0'],
  hash: ['M5 9h14', 'M5 15h14', 'M10 4 8 20', 'M16 4l-2 16'],
  building: ['M4.5 20.5v-14a2 2 0 0 1 2-2h7a2 2 0 0 1 2 2v14', 'M15.5 10.5h2a2 2 0 0 1 2 2v8', 'M3 20.5h18', 'M8.5 8.5h3', 'M8.5 12.5h3', 'M8.5 16.5h3'],
  arrowUp: ['M12 19V5', 'm6 11 6-6 6 6'],
  shield: ['M12 3.5 5 6.5v5c0 4.4 3 7.6 7 9 4-1.4 7-4.6 7-9v-5z'],
};

const CATEGORY_COLORS = {
  pages: '#22d3ee',
  styles: '#a78bfa',
  scripts: '#fbbf24',
  images: '#34d399',
  fonts: '#f472b6',
  media: '#fb923c',
  data: '#60a5fa',
  other: '#64748b',
};

const STATUS = {
  added: { label: 'Mới', icon: 'plus', tone: 'ok' },
  updated: { label: 'Đã cập nhật', icon: 'refresh', tone: 'info' },
  unchanged: { label: 'Không đổi', icon: 'check', tone: 'dim' },
  deleted: { label: 'Đã xoá', icon: 'minus', tone: 'bad' },
  keptLocal: { label: 'Giữ bản ở máy', icon: 'shield', tone: 'warn' },
  deletedLocally: { label: 'Bạn đã xoá', icon: 'minus', tone: 'dim' },
  keptDeleted: { label: 'Web xoá, bạn giữ', icon: 'shield', tone: 'warn' },
  conflict: { label: 'Xung đột', icon: 'alert', tone: 'warn' },
  conflicts: { label: 'Xung đột', icon: 'alert', tone: 'warn' },
  resolved: { label: 'Đã gộp xong', icon: 'check', tone: 'ok' },
  backedUp: { label: 'Đã sao lưu', icon: 'copy', tone: 'dim' },
  failed: { label: 'Lỗi', icon: 'x', tone: 'bad' },
  skipped: { label: 'Bỏ qua', icon: 'eye', tone: 'dim' },
  warnings: { label: 'Cảnh báo', icon: 'alert', tone: 'warn' },
};

const LIST_HINTS = {
  added: 'File mới được tải về.',
  updated: 'File đổi trên web, đã cập nhật ở máy.',
  deleted: 'File đã bị xoá trên web nên đã xoá ở máy.',
  unchanged: 'Giống hệt bản trên web.',
  conflicts: 'Cả máy và web đều đổi: bản ở máy được giữ, bản web nằm trong .newzen/conflicts/. Gộp xong (hoặc xoá bản đó) thì lần cập nhật sau coi như đã xử lý.',
  keptLocal: 'Bạn đã sửa ở máy, web không đổi: giữ nguyên bản của bạn.',
  resolved: 'Xung đột bạn đã tự gộp — giữ bản ở máy.',
  deletedLocally: 'Bạn đã xoá ở máy, web không đổi: vẫn để xoá.',
  keptDeleted: 'Web đã xoá nhưng bạn có sửa ở máy: giữ lại, không còn theo dõi.',
  backedUp: 'Bản ở máy đã được sao lưu vào .newzen/backup/ trước khi lấy bản web.',
  failed: 'Không tải được — bấm “Cập nhật” để thử lại các file này.',
  skipped: 'Tên không ghi an toàn được trên máy này nên được bỏ qua.',
  warnings: 'Cần để ý, nhưng không làm hỏng lượt tải.',
};

// A preview ("Xem trước thay đổi") changes nothing on disk, so its results say what a real update
// would do. Kinds missing here read the same in both.
const DRY_LABELS = {
  added: 'Sẽ tải mới',
  updated: 'Sẽ cập nhật',
  deleted: 'Sẽ xoá',
  conflicts: 'Sẽ xung đột',
  backedUp: 'Sẽ sao lưu',
};

const DRY_HINTS = {
  added: 'File chưa có ở máy — sẽ được tải về.',
  updated: 'File đổi trên web — sẽ được cập nhật ở máy.',
  deleted: 'File đã bị xoá trên web — sẽ bị xoá ở máy.',
  conflicts: 'Cả máy và web đều đổi: bản ở máy sẽ được giữ, bản web sẽ được lưu vào .newzen/conflicts/ để bạn tự gộp.',
  keptDeleted: 'Web đã xoá nhưng bạn có sửa ở máy: sẽ giữ lại và không theo dõi nữa.',
  backedUp: 'Bản ở máy sẽ được sao lưu vào .newzen/backup/ trước khi lấy bản web.',
};

// ---------- helpers ----------

const $ = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Inside the desktop app, desktop/preload.cjs adds a few native abilities (folder picker, taskbar
// progress, notifications). In a normal browser this is null and the page does without them.
const desktop = window.newzenDesktop ?? null;
if (desktop) document.documentElement.classList.add('is-desktop', `os-${desktop.platform}`);

function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [name, value] of Object.entries(props ?? {})) {
    if (value == null || value === false) continue;
    if (name === 'class') el.className = value;
    else if (name === 'text') el.textContent = value;
    else if (name === 'dataset') Object.assign(el.dataset, value);
    else if (name === 'style') for (const [prop, v] of Object.entries(value)) el.style.setProperty(prop, String(v));
    else if (name.startsWith('on') && typeof value === 'function') el.addEventListener(name.slice(2), value);
    else if (value === true) el.setAttribute(name, '');
    else el.setAttribute(name, String(value));
  }
  for (const child of children.flat(Infinity)) {
    if (child == null || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return el;
}

function icon(name, extraClass = '') {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', `icon ${extraClass}`.trim());
  svg.setAttribute('aria-hidden', 'true');
  for (const d of ICONS[name] ?? []) {
    const path = document.createElementNS(NS, 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}

const nf = new Intl.NumberFormat('vi-VN');
const fmtInt = (n) => nf.format(Math.round(n || 0));

function fmtBytes(n) {
  if (!Number.isFinite(n) || n < 1024) return `${fmtInt(Math.max(0, n || 0))} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = n / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toLocaleString('vi-VN', { maximumFractionDigits: value < 10 ? 1 : 0 })} ${units[unit]}`;
}

function fmtDuration(ms) {
  const s = Math.max(0, ms || 0) / 1000;
  if (s < 1) return 'dưới 1 giây';
  if (s < 60) return `${s.toLocaleString('vi-VN', { maximumFractionDigits: s < 10 ? 1 : 0 })} giây`;
  const m = Math.floor(s / 60);
  const rest = Math.round(s % 60);
  if (m < 60) return rest ? `${m} phút ${rest} giây` : `${m} phút`;
  return `${Math.floor(m / 60)} giờ ${m % 60} phút`;
}

function timeAgo(iso) {
  const t = iso ? new Date(iso).getTime() : NaN;
  if (!Number.isFinite(t)) return '';
  const d = (Date.now() - t) / 1000;
  if (d < 45) return 'vừa xong';
  if (d < 3600) return `${Math.max(1, Math.round(d / 60))} phút trước`;
  if (d < 86400) return `${Math.round(d / 3600)} giờ trước`;
  if (d < 2 * 86400) return 'hôm qua';
  if (d < 7 * 86400) return `${Math.floor(d / 86400)} ngày trước`;
  return new Date(t).toLocaleDateString('vi-VN');
}

/** The end of a path, cut at a folder boundary: "…\Sites\my-site". */
function shortPath(text, max) {
  const s = String(text ?? '');
  if (s.length <= max) return s;
  const parts = s.split(/([\\/])/);
  let out = '';
  for (let i = parts.length - 1; i >= 0 && (parts[i] + out).length < max; i -= 1) out = parts[i] + out;
  return `…${out || s.slice(-(max - 1))}`;
}

const initialOf = (text) => (String(text ?? '?').match(/[\p{L}\p{N}]/u)?.[0] ?? '?').toUpperCase();
const byName = (a, b) => a.localeCompare(b, 'vi', { sensitivity: 'base', numeric: true });

function setBusy(button, busy, busyText) {
  if (!button) return;
  if (busy) {
    // Already busy: keep the content saved the first time, not the spinner.
    button._saved ??= [...button.childNodes];
    button.disabled = true;
    button.replaceChildren(h('span', { class: 'spinner' }), busyText ?? '');
  } else if (button._saved) {
    button.replaceChildren(...button._saved);
    button._saved = null;
    button.disabled = false;
  }
}

function fill(button, iconName, text) {
  button.replaceChildren(icon(iconName), h('span', { text }));
}

// ---------- session key & API ----------

const key = (() => {
  const url = new URL(location.href);
  const fromUrl = url.searchParams.get('k');
  if (fromUrl) {
    sessionStorage.setItem('newzen-key', fromUrl);
    url.searchParams.delete('k');
    history.replaceState(null, '', url.pathname + url.search + url.hash);
  }
  return fromUrl || sessionStorage.getItem('newzen-key');
})();

async function call(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: { 'x-newzen-key': key, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store',
  });
  let data = null;
  try {
    data = await res.json();
  } catch {}
  if (!res.ok) {
    const err = new Error(data?.error || `Lỗi ${res.status}`);
    err.status = res.status;
    err.code = data?.code;
    throw err;
  }
  return data;
}
const post = (url, body = {}) => call('POST', url, body);
const get = (url) => call('GET', url);

// ---------- app state ----------

const app = {
  state: null,
  job: null,
  preview: null,
  previewSeq: 0,
  selection: new Set(),
  dest: '',
  folder: null,
  checking: false,
  options: { git: true, commit: true, concurrency: 6, force: false, allowMassDelete: false },
  loginTab: 'copy',
  quitting: false,
};

function handleError(err, fallback) {
  if (err?.code === 'KEY') return showFatal('key');
  if (err?.code === 'LOGIN') {
    toast('bad', 'Phiên đăng nhập đã hết hạn — đăng nhập lại để tiếp tục.');
    refreshState();
    return;
  }
  toast('bad', err?.message || fallback || 'Có lỗi xảy ra.');
}

async function refreshState() {
  try {
    applyState(await get('/api/state'));
  } catch (err) {
    if (err?.code === 'KEY') showFatal('key');
  }
}

// ---------- event stream ----------

function setConn(state) {
  const el = $('conn');
  el.dataset.state = state;
  $('conn-text').textContent = state === 'online' ? 'Đã kết nối' : state === 'offline' ? 'Mất kết nối' : 'Đang kết nối lại…';
}

/**
 * Shows (or hides again) the "Công cụ đã đóng" overlay. While it shows, nothing else on the page can
 * be used: the toasts and the update notice, which sit above the page, are hidden; the folder dialog,
 * which would sit above the overlay, is closed; everything else is made inert (no clicks, no keyboard
 * focus, hidden from screen readers), and focus moves to the overlay. If the connection comes back,
 * the page, its toasts and the update notice come back with it.
 */
function setGone(gone) {
  const overlay = $('gone');
  if (overlay.hidden === !gone) return;
  const dialog = $('folder-dialog');
  if (gone && dialog.open) dialog.close();
  for (const el of document.body.children) if (el !== overlay) el.inert = gone;
  $('toasts').hidden = gone;
  overlay.hidden = !gone;
  if (gone) $('gone-card').focus();
}

async function streamEvents() {
  let failures = 0;
  for (;;) {
    try {
      const res = await fetch('/api/events', { headers: { 'x-newzen-key': key }, cache: 'no-store' });
      if (res.status === 403) {
        showFatal('key');
        return;
      }
      if (!res.ok || !res.body) throw new Error('stream');
      failures = 0;
      setConn('online');
      setGone(false);
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += value;
        let cut;
        while ((cut = buffer.indexOf('\n\n')) >= 0) {
          const block = buffer.slice(0, cut);
          buffer = buffer.slice(cut + 2);
          let event = 'message';
          const data = [];
          for (const line of block.split('\n')) {
            if (line.startsWith('event:')) event = line.slice(6).trim();
            else if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
          }
          if (data.length) {
            try {
              onEvent(event, JSON.parse(data.join('\n')));
            } catch (err) {
              console.error(err);
            }
          }
        }
      }
    } catch {}
    failures += 1;
    setConn(failures > 2 ? 'offline' : 'reconnecting');
    if (failures > 2 || app.quitting) setGone(true);
    await sleep(Math.min(5000, 700 * failures));
  }
}

function onEvent(event, data) {
  if (event === 'state') applyState(data);
  else if (event === 'job') {
    app.job = data;
    renderWork();
  } else if (event === 'toast') toast(data.kind, data.text);
}

function applyState(state) {
  const wasLoggedIn = app.state?.auth?.loggedIn;
  app.state = state;
  app.job = state.job;
  $('version').textContent = `v${state.version}`;
  $('footer-version').textContent = `v${state.version}`;
  $('app-link').href = state.appUrl;
  renderAccount();
  if (!state.auth.loggedIn) {
    showView('login');
    renderLogin();
  } else {
    showView('main');
    if (!wasLoggedIn) setTimeout(() => $('ref').focus(), 60);
    renderRecent();
    renderWork();
  }
}

// ---------- views ----------

function showView(name) {
  for (const view of ['boot', 'fatal', 'login', 'main']) $(`view-${view}`).hidden = view !== name;
}

function showFatal(kind) {
  showView('fatal');
  $('fatal-icon').replaceChildren(icon('key'));
  if (kind === 'key') {
    $('fatal-title').textContent = 'Phiên giao diện này đã cũ';
    $('fatal-text').textContent =
      'Mở lại ứng dụng NewZen Clone (hoặc file “NewZen Clone.cmd”, lệnh newzen ui). Mỗi lần mở có một khoá riêng để chỉ máy bạn điều khiển được công cụ.';
  }
}

// ---------- account ----------

function renderAccount() {
  const auth = app.state?.auth;
  const box = $('account');
  box.hidden = !auth?.loggedIn;
  if (!auth?.loggedIn) return;
  $('avatar').textContent = auth.initials || '?';
  $('account-name').textContent = auth.name || 'Đã đăng nhập';
  $('account-sub').textContent = auth.warning
    ? 'Chưa kiểm tra được'
    : auth.expiresAt
      ? `Phiên đến ${new Date(auth.expiresAt).toLocaleDateString('vi-VN')}`
      : 'Đã kết nối NewZenSite';
  $('account-note').textContent =
    auth.source === 'NEWZEN_TOKEN'
      ? 'Đang dùng token từ biến môi trường NEWZEN_TOKEN.'
      : auth.source === '--token'
        ? 'Đang dùng token truyền bằng --token.'
        : 'Token được lưu trên máy này.';
  $('logout-btn').hidden = auth.source !== 'saved';
}

function bindAccount() {
  const btn = $('account-btn');
  const menu = $('account-menu');
  $('account-caret').replaceChildren(icon('chevronDown'));
  fill($('logout-btn'), 'logout', 'Đăng xuất');
  fill($('quit-btn'), 'power', 'Thoát NewZen Clone');
  // The desktop app quits with its window's close button.
  $('quit-btn').hidden = Boolean(desktop);
  const close = () => {
    menu.hidden = true;
    btn.setAttribute('aria-expanded', 'false');
  };
  btn.addEventListener('click', (event) => {
    event.stopPropagation();
    menu.hidden = !menu.hidden;
    btn.setAttribute('aria-expanded', String(!menu.hidden));
  });
  document.addEventListener('click', (event) => {
    if (!menu.hidden && !menu.contains(event.target)) close();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !menu.hidden) {
      close();
      btn.focus();
    }
  });
  $('logout-btn').addEventListener('click', async () => {
    close();
    try {
      await post('/api/logout');
      app.preview = null;
      toast('info', 'Đã đăng xuất.');
    } catch (err) {
      handleError(err);
    }
  });
  $('quit-btn').addEventListener('click', async () => {
    close();
    if (app.job?.status === 'running' && !confirm('Đang tải dở. Thoát bây giờ sẽ dừng lượt tải (phần đã tải vẫn được giữ). Thoát?')) return;
    app.quitting = true;
    try {
      await post('/api/shutdown');
    } catch {}
    const card = $('gone').querySelector('.gone-card');
    card.querySelector('h2').textContent = 'Đã thoát NewZen Clone';
    card.querySelector('p').textContent = 'Bạn có thể đóng cửa sổ này. Lần sau mở lại bằng ứng dụng NewZen Clone hoặc “NewZen Clone.cmd”.';
    setGone(true);
  });
}

// ---------- login ----------

function selectLoginTab(tab) {
  app.loginTab = tab;
  for (const [name, id] of [
    ['copy', 'tab-copy'],
    ['auto', 'tab-auto'],
  ]) {
    const el = $(id);
    el.setAttribute('aria-selected', String(name === tab));
    el.tabIndex = name === tab ? 0 : -1;
    $(`panel-${name}`).hidden = name !== tab;
  }
}

function renderLogin() {
  const { auth, login } = app.state;
  $('login-lead').textContent = auth.expired
    ? auth.source === 'NEWZEN_TOKEN'
      ? 'Token trong biến môi trường NEWZEN_TOKEN đã bị từ chối. Xoá hoặc cập nhật biến đó rồi mở lại công cụ.'
      : 'Phiên đăng nhập đã hết hạn. Lấy lại phiên để tiếp tục — không cần nhập mật khẩu ở đây.'
    : 'Công cụ dùng phiên đăng nhập của bạn để đọc file project. Không cần nhập mật khẩu ở đây, không vướng captcha.';
  if (login.mode === 'auto' && app.loginTab !== 'auto') selectLoginTab('auto');
  const watching = login.mode === 'clipboard';
  $('watch-status').hidden = !watching;
  $('watch-text').textContent = login.message || '';
  $('btn-watch').disabled = watching;
  const auto = login.mode === 'auto';
  $('auto-status').hidden = !auto;
  $('auto-text').textContent = login.message || '';
  $('btn-auto').disabled = auto;
  const error = $('login-error');
  error.hidden = !login.error;
  error.replaceChildren(icon('alert'), h('span', { text: login.error || '' }));
}

function bindLogin() {
  $('login-icon').replaceChildren(icon('key'));
  fill($('btn-watch'), 'external', 'Mở trang phiên & tự nhận');
  fill($('btn-auto'), 'external', 'Mở cửa sổ đăng nhập');
  $('tab-copy').addEventListener('click', () => selectLoginTab('copy'));
  $('tab-auto').addEventListener('click', () => selectLoginTab('auto'));
  for (const id of ['tab-copy', 'tab-auto']) {
    $(id).addEventListener('keydown', (event) => {
      if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
        const next = app.loginTab === 'copy' ? 'auto' : 'copy';
        selectLoginTab(next);
        $(`tab-${next}`).focus();
      }
    });
  }
  $('btn-watch').addEventListener('click', async () => {
    try {
      await post('/api/login/clipboard', { open: true });
    } catch (err) {
      handleError(err);
    }
  });
  $('btn-watch-cancel').addEventListener('click', () => post('/api/login/cancel').catch(handleError));
  $('btn-auto-cancel').addEventListener('click', () => post('/api/login/cancel').catch(handleError));
  $('btn-auto').addEventListener('click', async () => {
    try {
      await post('/api/login/auto', { fresh: $('auto-fresh').checked });
    } catch (err) {
      handleError(err);
    }
  });
  $('btn-paste').addEventListener('click', async () => {
    const text = $('paste-text').value.trim();
    if (!text) {
      $('paste-text').focus();
      return;
    }
    const button = $('btn-paste');
    setBusy(button, true, 'Đang kiểm tra…');
    try {
      await post('/api/login/paste', { text });
      $('paste-text').value = '';
    } catch (err) {
      handleError(err);
    } finally {
      setBusy(button, false);
    }
  });
}

// ---------- project search & preview ----------

const looksLikeRef = (text) => /^\s*\d+\s*$/.test(text) || /\/projects\/\d+/.test(text);

function bindSearch() {
  $('ref-icon').replaceChildren(icon('search'));
  fill($('btn-preview'), 'eye', 'Xem project');
  const form = $('search-form');
  const input = $('ref');
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const ref = input.value.trim();
    if (!ref) {
      $('ref-wrap').dataset.invalid = 'true';
      input.focus();
      return;
    }
    loadPreview(ref);
  });
  input.addEventListener('input', () => {
    $('ref-wrap').dataset.invalid = 'false';
  });
  input.addEventListener('paste', () => {
    setTimeout(() => {
      // requestSubmit() ignores the disabled submit button, so a preview still loading is checked here.
      if (looksLikeRef(input.value) && app.job?.status !== 'running' && !app.preview?.loading) form.requestSubmit();
    }, 0);
  });
  document.addEventListener('keydown', (event) => {
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName ?? '');
    if (event.key === '/' && !typing && !$('view-main').hidden) {
      event.preventDefault();
      input.focus();
      input.select();
    }
  });
}

function setSearchEnabled(enabled) {
  $('ref').disabled = !enabled;
  $('btn-preview').disabled = !enabled;
}

async function loadPreview(ref) {
  if (app.job && app.job.status !== 'running') await clearJob();
  const seq = ++app.previewSeq;
  app.preview = { loading: true, seq };
  renderWork();
  setBusy($('btn-preview'), true, 'Đang mở…');
  try {
    const data = await post('/api/preview', { ref });
    if (seq !== app.previewSeq) return;
    app.preview = { ...data, seq };
    app.selection = new Set(data.summary.top.map((entry) => entry.name));
    app.dest = data.dir;
    app.folder = data.folder;
    app.options.commit = data.folder?.state === 'clone' ? Boolean(data.folder.repo) : true;
  } catch (err) {
    if (seq !== app.previewSeq) return;
    if (err?.code === 'LOGIN' || err?.code === 'KEY') {
      app.preview = null;
      handleError(err);
    } else {
      app.preview = { error: err.message, seq };
    }
  } finally {
    // An older request that ends late leaves the button to the latest one.
    if (seq === app.previewSeq) {
      setBusy($('btn-preview'), false);
      renderWork();
    }
  }
}

// ---------- work area (preview / destination / job) ----------

let workKey = null;
let jobRefs = null;

// Desktop app only: progress on the taskbar button, and a notification when a run ends while the
// window is in the background (the app itself decides whether the window has focus).
let watchedJob = null;
function syncDesktop(job) {
  if (!desktop) return;
  if (job?.status === 'running') {
    watchedJob = job.id;
    desktop.setProgress(job.total ? Math.min(1, (job.done || 0) / job.total) : 2); // above 1: indeterminate
    return;
  }
  desktop.setProgress(-1);
  if (!job || job.id !== watchedJob) return;
  watchedJob = null;
  const counts = job.result?.counts ?? {};
  const changes = (counts.added ?? 0) + (counts.updated ?? 0) + (counts.deleted ?? 0);
  const failed = counts.failed ?? 0;
  const conflicts = counts.conflicts ?? 0;
  let title = 'Lượt tải bị lỗi';
  let detail = job.error ?? '';
  if (job.status === 'cancelled') title = 'Đã dừng lượt tải';
  else if (job.status === 'done') {
    // In the background this is all the user sees of the run: failures and conflicts come first.
    const conflictText = `${fmtInt(conflicts)} xung đột cần gộp`;
    if (failed) title = failedTitle(job, failed);
    else if (job.action === 'clone') title = 'Đã tải xong';
    else if (job.dryRun) title = 'Đã so sánh xong';
    else title = changes ? 'Đã cập nhật xong' : conflicts ? conflictText : 'Đã là bản mới nhất';
    const facts = [];
    if (job.action === 'clone') facts.push(`${fmtInt(counts.added ?? 0)} file`);
    else if (changes) facts.push(`${fmtInt(changes)} thay đổi`);
    if (conflicts && title !== conflictText) facts.push(conflictText);
    // A preview changed nothing yet: what it found is said in the future, as on its card
    // ("Sẽ có 2 xung đột cần gộp", "Sẽ có 5 thay đổi và 2 xung đột cần gộp").
    if (!facts.length) detail = failed || conflicts ? '' : 'Không có gì thay đổi';
    else detail = job.dryRun ? `Sẽ có ${facts.join(' và ')}` : facts.join(' · ');
  }
  desktop.notify(title, [job.label, detail].filter(Boolean).join(' · '));
}

/** The headline of a run that ended with files it could not download. */
function failedTitle(job, failed) {
  return `${job.dryRun ? 'So sánh xong' : 'Xong'}, ${fmtInt(failed)} file lỗi`;
}

function renderWork() {
  const work = $('work-area');
  const job = app.job;
  syncDesktop(job);
  if (job) {
    const k = `job:${job.id}:${job.status}`;
    if (k !== workKey) {
      workKey = k;
      work.replaceChildren(job.status === 'running' ? buildRunning(job) : buildDone(job));
    }
    if (job.status === 'running') updateRunning(job);
    setSearchEnabled(job.status !== 'running');
    renderRecent();
    return;
  }
  setSearchEnabled(true);
  const p = app.preview;
  let k = 'empty';
  if (p?.loading) k = `loading:${p.seq}`;
  else if (p?.error) k = `error:${p.seq}`;
  else if (p) k = `preview:${p.seq}`;
  if (k !== workKey) {
    workKey = k;
    if (!p) work.replaceChildren();
    else if (p.loading) work.replaceChildren(buildSkeleton());
    else if (p.error) work.replaceChildren(buildPreviewError(p.error));
    else work.replaceChildren(buildPreview(p), buildDest());
  }
  if (p && !p.loading && !p.error) updateDest();
  renderRecent();
}

function buildSkeleton() {
  return h(
    'section',
    { class: 'card enter', 'aria-busy': 'true' },
    h(
      'div',
      { class: 'skeleton' },
      h('div', { class: 'sk sk-title' }),
      h('div', { class: 'sk sk-line' }),
      h('div', { class: 'sk sk-bar' }),
      h('div', { class: 'sk-chips' }, h('div', { class: 'sk sk-chip' }), h('div', { class: 'sk sk-chip' }), h('div', { class: 'sk sk-chip' })),
    ),
  );
}

function buildPreviewError(message) {
  return h('section', { class: 'card enter' }, h('p', { class: 'alert alert-bad', role: 'alert' }, icon('alert'), h('span', { text: message })));
}

function buildPreview(p) {
  const { project, summary } = p;
  const domainHref = project.domain && !/\s/.test(project.domain) ? `https://${project.domain.replace(/^https?:\/\//, '')}` : null;
  const card = h('section', { class: 'card preview enter', 'aria-label': 'Thông tin project' });

  card.append(
    h(
      'header',
      { class: 'preview-head' },
      h('div', { class: 'proj-avatar', text: initialOf(project.name || project.domain || project.id) }),
      h(
        'div',
        { class: 'proj-meta' },
        h('h2', { text: project.name || `Project #${project.id}`, title: project.name || '' }),
        h(
          'div',
          { class: 'chips' },
          h('span', { class: 'chip mono' }, icon('hash'), String(project.id)),
          domainHref && h('a', { class: 'chip', href: domainHref, target: '_blank', rel: 'noopener noreferrer' }, icon('globe'), project.domain),
          project.code && h('span', { class: 'chip mono', title: 'Mã project' }, project.code),
          project.orgId && h('span', { class: 'chip' }, icon('building'), `Tổ chức #${project.orgId}`),
        ),
      ),
      h('a', { class: 'btn btn-secondary btn-sm', href: project.dashboardUrl, target: '_blank', rel: 'noopener noreferrer' }, icon('external'), 'Dashboard'),
    ),
  );

  card.append(
    h(
      'div',
      { class: 'stats' },
      h('div', { class: 'stat' }, h('b', { text: fmtInt(summary.fileCount) }), h('span', { text: 'file' })),
      h('div', { class: 'stat' }, h('b', { text: fmtInt(summary.folderCount) }), h('span', { text: 'thư mục' })),
      h('div', { class: 'stat' }, h('b', { text: fmtInt(summary.top.length) }), h('span', { text: 'mục ở thư mục gốc' })),
    ),
  );

  if (summary.categories.length) {
    card.append(
      h(
        'div',
        { class: 'typebar', role: 'img', 'aria-label': summary.categories.map((cat) => `${cat.label}: ${cat.count}`).join(', ') },
        summary.categories.map((cat, i) =>
          h('i', { title: `${cat.label}: ${fmtInt(cat.count)}`, style: { '--n': cat.count, '--c': CATEGORY_COLORS[cat.key] ?? CATEGORY_COLORS.other, 'animation-delay': `${i * 60}ms` } }),
        ),
      ),
      h(
        'ul',
        { class: 'legend' },
        summary.categories.map((cat) => h('li', {}, h('i', { style: { '--c': CATEGORY_COLORS[cat.key] ?? CATEGORY_COLORS.other } }), cat.label, ' ', h('b', { text: fmtInt(cat.count) }))),
      ),
    );
  }

  if (!summary.fileCount) {
    card.append(h('p', { class: 'alert alert-info' }, icon('info'), h('span', { text: 'Project này chưa có file nào để tải.' })));
    return card;
  }

  const countLabel = h('span', { class: 'count', id: 'sel-count' });
  const entries = h('div', { class: 'entries', id: 'entries', role: 'group', 'aria-label': 'Nội dung cần tải' });
  const refreshEntries = () => {
    for (const label of entries.children) label.classList.toggle('on', app.selection.has(label.dataset.name));
    for (const input of entries.querySelectorAll('input')) input.checked = app.selection.has(input.value);
    countLabel.textContent = `${fmtInt(app.selection.size)}/${fmtInt(summary.top.length)} mục`;
    updateDest();
  };
  for (const entry of summary.top) {
    const input = h('input', { type: 'checkbox', value: entry.name });
    input.addEventListener('change', () => {
      if (input.checked) app.selection.add(entry.name);
      else app.selection.delete(entry.name);
      refreshEntries();
    });
    entries.append(
      h(
        'label',
        { class: 'entry', dataset: { name: entry.name }, title: entry.name },
        input,
        h('span', { class: 'entry-box' }, icon('check')),
        h('span', { class: 'entry-icon' }, icon(entry.type === 'dir' ? 'folder' : 'file')),
        h('span', { class: 'entry-name', text: entry.name }),
        h('span', { class: 'entry-count', text: entry.type === 'dir' ? fmtInt(entry.files) : '' }),
      ),
    );
  }
  const allBtn = h('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: 'Chọn tất cả' });
  const noneBtn = h('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: 'Bỏ chọn' });
  allBtn.addEventListener('click', () => {
    app.selection = new Set(summary.top.map((entry) => entry.name));
    refreshEntries();
  });
  noneBtn.addEventListener('click', () => {
    app.selection = new Set();
    refreshEntries();
  });
  card.append(
    h('div', { class: 'section-title' }, h('span', { text: 'Chọn nội dung cần tải' }), countLabel, h('span', { class: 'spacer' }), allBtn, noneBtn),
    entries,
    h('p', { class: 'help', id: 'entries-note', hidden: true }),
    buildTreeBox(summary),
  );
  if (summary.skipped.length) {
    card.append(
      h(
        'details',
        { class: 'alert alert-warn' },
        h('summary', {}, `${fmtInt(summary.skipped.length)} mục sẽ được bỏ qua vì tên không ghi an toàn được trên máy này`),
        h('ul', {}, summary.skipped.slice(0, 50).map((s) => h('li', {}, h('code', { text: s.path }), ` — ${s.reason}`))),
      ),
    );
  }
  queueMicrotask(refreshEntries);
  return card;
}

function buildTreeBox(summary) {
  const box = h('details', { class: 'tree-box' });
  const tree = h('div', { class: 'tree', role: 'tree' });
  const search = h('input', { type: 'search', placeholder: 'Lọc theo tên file…', 'aria-label': 'Lọc file' });
  let root = null;
  const draw = () => {
    const q = search.value.trim().toLowerCase();
    if (!q) {
      tree.replaceChildren();
      renderNode(root, tree);
      return;
    }
    const hits = summary.paths.filter((p) => p.toLowerCase().includes(q));
    tree.replaceChildren(
      ...hits.slice(0, 300).map((p) => {
        const at = p.toLowerCase().indexOf(q);
        return h('div', { class: 'tree-file' }, icon('file'), h('span', {}, p.slice(0, at), h('mark', { text: p.slice(at, at + q.length) }), p.slice(at + q.length)));
      }),
      hits.length ? null : h('div', { class: 'tree-empty', text: 'Không có file nào khớp.' }),
      hits.length > 300 ? h('div', { class: 'tree-more', text: `… và ${fmtInt(hits.length - 300)} file khác` }) : null,
    );
  };
  let timer = null;
  search.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(draw, 120);
  });
  box.addEventListener('toggle', () => {
    if (box.open && !root) {
      root = buildTree(summary.paths, summary.dirs);
      draw();
    }
  });
  box.append(h('summary', {}, icon('chevronRight'), 'Xem cây thư mục', h('span', { class: 'count', text: ` · ${fmtInt(summary.fileCount)} file` })), h('div', { class: 'tree-tools' }, search), tree);
  return box;
}

function buildTree(paths, dirs) {
  const make = () => ({ dirs: new Map(), files: [], count: 0 });
  const root = make();
  const folder = (parts) => {
    let node = root;
    for (const part of parts) {
      if (!node.dirs.has(part)) node.dirs.set(part, make());
      node = node.dirs.get(part);
    }
    return node;
  };
  for (const d of dirs ?? []) folder(d.split('/'));
  for (const p of paths) {
    const parts = p.split('/');
    const name = parts.pop();
    let node = root;
    node.count += 1;
    for (const part of parts) {
      if (!node.dirs.has(part)) node.dirs.set(part, make());
      node = node.dirs.get(part);
      node.count += 1;
    }
    node.files.push(name);
  }
  return root;
}

function renderNode(node, container) {
  for (const name of [...node.dirs.keys()].sort(byName)) {
    const child = node.dirs.get(name);
    const kids = h('div', { class: 'tree-children', role: 'group' });
    const details = h(
      'details',
      { role: 'treeitem' },
      h('summary', {}, icon('chevronRight', 'chev'), icon('folder', 'folder-icon'), h('span', { text: name }), h('span', { class: 'tree-count', text: fmtInt(child.count) })),
      kids,
    );
    details.addEventListener('toggle', () => {
      if (details.open && !kids.childElementCount) renderNode(child, kids);
    });
    container.append(details);
  }
  const files = [...node.files].sort(byName);
  for (const name of files.slice(0, 500)) container.append(h('div', { class: 'tree-file', role: 'treeitem' }, icon('file'), h('span', { text: name })));
  if (files.length > 500) container.append(h('div', { class: 'tree-more', text: `… và ${fmtInt(files.length - 500)} file khác` }));
}

// ---------- destination ----------

function switchRow({ id, title, desc, checked, onChange, cls }) {
  const input = h('input', { type: 'checkbox', id });
  input.checked = checked;
  input.addEventListener('change', () => onChange(input.checked));
  return h('label', { class: `switch ${cls ?? ''}`.trim(), for: id }, h('span', { class: 'switch-text' }, h('strong', { text: title }), h('span', { text: desc })), input, h('span', { class: 'switch-track' }));
}

function buildDest() {
  const input = h('input', { id: 'dest', type: 'text', spellcheck: 'false', 'aria-label': 'Thư mục lưu' });
  input.value = app.dest;
  let timer = null;
  input.addEventListener('input', () => {
    app.dest = input.value;
    app.checking = true;
    updateDest();
    clearTimeout(timer);
    timer = setTimeout(checkDest, 280);
  });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      $('btn-run')?.click();
    }
  });
  const browse = h('button', { class: 'btn btn-secondary btn-lg', type: 'button' }, icon('folderOpen'), 'Chọn thư mục…');
  browse.addEventListener('click', desktop ? pickFolderNative : openFolderDialog);

  const range = h('input', { type: 'range', min: '1', max: '16', step: '1', id: 'opt-concurrency' });
  range.value = String(app.options.concurrency);
  const rangeValue = h('b', { text: String(app.options.concurrency) });
  range.addEventListener('input', () => {
    app.options.concurrency = Number(range.value);
    rangeValue.textContent = range.value;
  });

  const force = h('input', { type: 'checkbox', id: 'opt-force' });
  force.checked = app.options.force;
  force.addEventListener('change', () => (app.options.force = force.checked));
  const mass = h('input', { type: 'checkbox', id: 'opt-mass' });
  mass.checked = app.options.allowMassDelete;
  mass.addEventListener('change', () => (app.options.allowMassDelete = mass.checked));

  const run = h('button', { class: 'btn btn-primary btn-lg', type: 'button', id: 'btn-run' });
  run.addEventListener('click', () => startRun({ dryRun: false }));
  const dry = h('button', { class: 'btn btn-secondary btn-lg', type: 'button', id: 'btn-dry' }, icon('eye'), 'Xem trước thay đổi');
  dry.addEventListener('click', () => startRun({ dryRun: true }));

  return h(
    'section',
    { class: 'card dest-card enter' },
    h('div', { class: 'label' }, h('span', { class: 'step-dot', text: '2' }), 'Lưu vào'),
    h('div', { class: 'dest-row' }, h('div', { class: 'input-wrap mono' }, h('span', { class: 'input-icon' }, icon('folder')), input), browse),
    h('div', { class: 'dest-status', id: 'dest-status', role: 'status' }),
    h(
      'details',
      { class: 'advanced' },
      h('summary', {}, icon('chevronRight'), 'Tuỳ chọn nâng cao'),
      h(
        'div',
        { class: 'advanced-body' },
        switchRow({
          id: 'opt-git',
          cls: 'only-clone',
          title: 'Tạo git repo và commit đầu tiên',
          desc: app.state?.git ? 'Để xem lại mọi thay đổi về sau bằng git.' : 'Máy chưa cài git — bước này sẽ được bỏ qua.',
          checked: app.options.git && Boolean(app.state?.git),
          onChange: (on) => (app.options.git = on),
        }),
        switchRow({
          id: 'opt-commit',
          cls: 'only-pull',
          title: 'Commit các file vừa cập nhật',
          desc: 'Chỉ commit đúng file kéo về, không đụng file bạn đang sửa.',
          checked: app.options.commit,
          onChange: (on) => (app.options.commit = on),
        }),
        h('div', { class: 'range' }, h('div', { class: 'range-head' }, h('span', { text: 'Số file tải song song' }), rangeValue), range),
        h('label', { class: 'check only-pull' }, force, h('span', { text: 'Lấy bản web cho các xung đột chưa gộp, tải lại file đã xoá ở máy và xoá cả file đã sửa mà web đã xoá (bản ở máy được sao lưu vào .newzen/backup/ trước)' })),
        h('label', { class: 'check only-pull' }, mass, h('span', { text: 'Cho phép xoá hàng loạt khi web đã xoá quá nửa số file' })),
      ),
    ),
    h('div', { class: 'actions' }, run, dry, h('span', { class: 'spacer' }), h('span', { class: 'actions-note', id: 'run-note' })),
  );
}

async function checkDest() {
  const seq = (checkDest.seq = (checkDest.seq ?? 0) + 1);
  try {
    const folder = await post('/api/folder/check', { dir: app.dest.trim(), projectId: app.preview?.project?.id });
    if (seq !== checkDest.seq) return;
    app.folder = folder;
    if (folder.state === 'clone') app.options.commit = Boolean(folder.repo);
  } catch (err) {
    if (seq !== checkDest.seq) return;
    app.folder = { state: 'error', error: err.message };
  } finally {
    if (seq === checkDest.seq) {
      app.checking = false;
      updateDest();
    }
  }
}

function describeFolder(folder) {
  const example = app.state?.platform === 'win32' ? 'D:\\Sites\\ten-project' : '/home/ban/sites/ten-project';
  if (app.checking || !folder) return ['dim', 'clock', 'Đang kiểm tra thư mục…'];
  switch (folder.state) {
    case 'new':
      return ['ok', 'check', 'Thư mục mới — sẽ được tạo khi tải.'];
    case 'empty':
      return ['ok', 'check', 'Thư mục trống — tải vào đây.'];
    case 'clone':
      return [
        'info',
        'refresh',
        `Đã có bản tải của project này${folder.meta?.lastSyncAt ? ` (lần cuối ${timeAgo(folder.meta.lastSyncAt)})` : ''}. “Cập nhật” chỉ kéo phần đổi trên web — file bạn sửa ở máy được giữ nguyên.`,
      ];
    case 'other-clone':
      return ['bad', 'alert', `Thư mục này đang chứa một project khác${folder.meta?.name ? ` (${folder.meta.name})` : ''}. Chọn thư mục khác.`];
    case 'occupied':
      return ['bad', 'alert', `Thư mục đã có ${fmtInt(folder.count)} mục khác. Chọn một thư mục mới hoặc thư mục trống.`];
    case 'file':
      return ['bad', 'alert', 'Đường dẫn này là một file, không phải thư mục.'];
    case 'invalid':
      return ['bad', 'alert', `Nhập đường dẫn đầy đủ, ví dụ ${example}`];
    default:
      return ['bad', 'alert', folder.error || 'Không kiểm tra được thư mục này.'];
  }
}

function updateDest() {
  const status = $('dest-status');
  if (!status) return;
  const folder = app.folder;
  const [tone, iconName, text] = describeFolder(folder);
  status.dataset.tone = tone;
  status.replaceChildren(icon(iconName), h('span', { text }));
  const pull = folder?.state === 'clone';
  for (const el of document.querySelectorAll('.only-clone')) el.hidden = pull;
  for (const el of document.querySelectorAll('.only-pull')) el.hidden = !pull;
  const commit = $('opt-commit');
  if (commit) commit.checked = app.options.commit;
  const ready = !app.checking && ['new', 'empty', 'clone'].includes(folder?.state);
  const nothing = !pull && app.preview?.summary?.top?.length && !app.selection.size;
  const busy = app.job?.status === 'running';
  const run = $('btn-run');
  if (run) {
    fill(run, pull ? 'refresh' : 'download', pull ? 'Cập nhật' : 'Tải về máy');
    run.disabled = !ready || Boolean(nothing) || busy;
  }
  const dry = $('btn-dry');
  if (dry) {
    dry.hidden = !pull;
    dry.disabled = !ready || busy;
  }
  const note = $('run-note');
  if (note) {
    const files = app.preview?.summary?.fileCount ?? 0;
    note.textContent = nothing ? 'Chọn ít nhất một mục để tải.' : pull ? '' : `${fmtInt(selectedFileCount())}/${fmtInt(files)} file`;
  }
  const entriesNote = $('entries-note');
  if (entriesNote) {
    entriesNote.hidden = !pull;
    entriesNote.textContent = pull ? 'Cập nhật dùng đúng lựa chọn đã lưu ở lần tải đầu tiên.' : '';
  }
  const entries = $('entries');
  if (entries) for (const input of entries.querySelectorAll('input')) input.disabled = pull;
}

function selectedFileCount() {
  const top = app.preview?.summary?.top ?? [];
  return top.filter((entry) => app.selection.has(entry.name)).reduce((sum, entry) => sum + entry.files, 0);
}

async function startRun({ dryRun }) {
  const p = app.preview;
  if (!p?.project) return;
  const pull = app.folder?.state === 'clone';
  const body = pull
    ? {
        action: 'pull',
        dir: app.dest.trim(),
        projectId: p.project.id,
        dryRun,
        commit: app.options.commit,
        force: app.options.force,
        allowMassDelete: app.options.allowMassDelete,
        concurrency: app.options.concurrency,
      }
    : {
        action: 'clone',
        dir: app.dest.trim(),
        projectId: p.project.id,
        orgId: p.project.orgId,
        selection: [...app.selection],
        git: app.options.git,
        concurrency: app.options.concurrency,
      };
  await launch(body, dryRun ? $('btn-dry') : $('btn-run'));
}

async function pullDir(dir, extra = {}, button = null, busyText) {
  await launch({ action: 'pull', dir, commit: true, concurrency: app.options.concurrency, ...extra }, button, busyText);
}

// True while a POST /api/jobs is on its way. Every button that starts a run goes through launch(),
// so a double click (or a second button) cannot start a second run before the first one is known.
let starting = false;

// The options of the last run this page started, with its job id. Retrying that run (buildDone)
// uses them again: the options set in the page may have been chosen for another folder (a run
// started from the recent list has none), and a retry must not delete or overwrite more than the
// run it repeats.
let launched = null;

async function launch(body, button, busyText = 'Đang bắt đầu…') {
  if (starting) return;
  starting = true;
  setBusy(button, true, busyText);
  try {
    const job = await post('/api/jobs', body);
    launched = { id: job?.id, commit: body.commit !== false, force: Boolean(body.force), allowMassDelete: Boolean(body.allowMassDelete) };
    app.job = job;
    renderWork();
  } catch (err) {
    handleError(err);
  } finally {
    starting = false;
    // After a start the button is usually gone (the card shows the run); otherwise it works again.
    setBusy(button, false);
  }
}

async function clearJob() {
  try {
    await post('/api/jobs/clear');
  } catch {}
  app.job = null;
  workKey = null;
}

// ---------- running job ----------

let speedSamples = [];
let lastFeedSeq = 0;

function jobStat(label) {
  const value = h('b', { text: '—' });
  return [h('div', { class: 'job-stat' }, value, h('span', { text: label })), value];
}

function buildRunning(job) {
  const [filesBox, files] = jobStat('file');
  const [bytesBox, bytes] = jobStat('đã tải');
  const [speedBox, speed] = jobStat('tốc độ');
  const [etaBox, eta] = jobStat('còn lại');
  const pct = h('div', { class: 'pct' });
  const phase = h('div', { class: 'job-phase' });
  const fillEl = h('div', { class: 'bar-fill' });
  const bar = h('div', { class: 'bar', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100' }, fillEl);
  const feed = h('ul', { class: 'feed', 'aria-label': 'File vừa xử lý' });
  const cancel = h('button', { class: 'btn btn-danger btn-sm', type: 'button' }, icon('stop'), 'Dừng');
  cancel.addEventListener('click', async () => {
    setBusy(cancel, true, 'Đang dừng…');
    try {
      await post('/api/jobs/cancel');
    } catch (err) {
      setBusy(cancel, false);
      handleError(err);
    }
  });
  const verb = job.action === 'clone' ? 'Đang tải' : job.dryRun ? 'Đang so sánh' : 'Đang cập nhật';
  jobRefs = { pct, phase, fill: fillEl, bar, feed, files, bytes, speed, eta };
  speedSamples = [];
  lastFeedSeq = 0;
  return h(
    'section',
    { class: 'card job enter' },
    h(
      'div',
      { class: 'job-head' },
      h('div', { class: 'job-badge' }, h('span', { class: 'spinner' })),
      h('div', { class: 'job-title' }, h('h2', { text: `${verb} ${job.label}` }), h('p', { text: job.dir, title: job.dir })),
      cancel,
    ),
    h('div', { class: 'job-meter' }, pct, phase),
    bar,
    h('div', { class: 'job-stats' }, filesBox, bytesBox, speedBox, etaBox),
    feed,
  );
}

function updateRunning(job) {
  const r = jobRefs;
  if (!r) return;
  const total = job.total || 0;
  const done = job.done || 0;
  const ratio = total ? Math.min(1, done / total) : 0;
  r.bar.dataset.indeterminate = String(!total);
  r.bar.setAttribute('aria-valuenow', String(Math.floor(ratio * 100)));
  r.fill.style.setProperty('--p', String(ratio));
  r.pct.replaceChildren(String(Math.floor(ratio * 100)), h('small', { text: '%' }));
  r.phase.textContent = total ? `${fmtInt(done)} / ${fmtInt(total)} file` : 'Đang lấy danh sách file…';

  const elapsed = Math.max(1, job.now - job.startedAt);
  speedSamples.push({ t: job.now, b: job.bytes });
  speedSamples = speedSamples.filter((s) => job.now - s.t <= 5000);
  const first = speedSamples[0];
  const span = (job.now - first.t) / 1000;
  const rate = span >= 1 ? (job.bytes - first.b) / span : job.bytes / (elapsed / 1000);
  r.files.textContent = total ? `${fmtInt(done)}/${fmtInt(total)}` : '—';
  r.bytes.textContent = fmtBytes(job.bytes);
  r.speed.textContent = `${fmtBytes(rate)}/s`;
  r.eta.textContent = done && total ? (done >= total ? 'sắp xong' : `~${fmtDuration((elapsed / done) * (total - done))}`) : '—';

  for (const item of job.feed ?? []) {
    if (item.seq <= lastFeedSeq) continue;
    lastFeedSeq = item.seq;
    const meta = STATUS[item.status] ?? STATUS.added;
    r.feed.prepend(
      h(
        'li',
        { title: item.error || item.path },
        h('span', { class: `tone-${meta.tone}` }, icon(meta.icon)),
        h('span', { class: 'feed-path', text: item.path }),
        h('span', { class: 'feed-size', text: item.error ? 'lỗi' : item.status === 'deleted' ? (job.dryRun ? 'sẽ xoá' : 'đã xoá') : fmtBytes(item.bytes) }),
      ),
    );
  }
  while (r.feed.childElementCount > 14) r.feed.lastElementChild.remove();
}

// ---------- finished job ----------

const TILE_ORDER = ['added', 'updated', 'deleted', 'conflicts', 'failed', 'keptLocal', 'resolved', 'deletedLocally', 'keptDeleted', 'backedUp', 'unchanged', 'skipped', 'warnings'];

function buildDone(job) {
  jobRefs = null;
  const res = job.result;
  const counts = res?.counts ?? {};
  const failed = counts.failed ?? 0;
  const conflicts = counts.conflicts ?? 0;
  const problems = failed + conflicts;
  const tone = job.status === 'failed' ? 'bad' : job.status === 'cancelled' || problems ? 'warn' : 'ok';
  const changes = (counts.added ?? 0) + (counts.updated ?? 0) + (counts.deleted ?? 0);
  let title;
  if (job.status === 'failed') title = job.dryRun ? 'Chưa so sánh xong' : 'Chưa tải xong';
  else if (job.status === 'cancelled') title = 'Đã dừng giữa chừng';
  else if (failed) title = failedTitle(job, failed);
  else if (job.action === 'clone') title = 'Đã tải xong';
  else if (job.dryRun) title = changes ? `Sẽ có ${fmtInt(changes)} thay đổi` : conflicts ? `Sẽ có ${fmtInt(conflicts)} xung đột cần gộp` : 'Không có gì thay đổi';
  else title = changes ? 'Đã cập nhật xong' : conflicts ? `${fmtInt(conflicts)} xung đột cần gộp` : 'Đã là bản mới nhất';

  // The run offered again. A preview is retried as a preview, never as a real update, and every
  // retry runs with the options of the run it repeats ("Commit các file vừa cập nhật" included).
  let retry = null;
  if (job.dryRun && (job.status !== 'done' || failed)) retry = { text: 'Xem trước lại', icon: 'eye', dryRun: true };
  else if (job.status !== 'done') retry = { text: 'Tải tiếp', icon: 'refresh', dryRun: false };
  else if (failed) retry = { text: 'Thử lại các file lỗi', icon: 'refresh', dryRun: false };
  const rerun = (dryRun, button) => {
    // A run this page did not start (it was reloaded since, or another tab started it): the commit
    // switch as set now, and neither "force" nor mass deletion, which nothing shows it ran with.
    const options = launched?.id === job.id ? launched : { commit: app.options.commit, force: false, allowMassDelete: false };
    return pullDir(job.dir, { dryRun, commit: options.commit, force: options.force, allowMassDelete: options.allowMassDelete }, button);
  };
  const hintFor = (kind) => {
    if (kind === 'failed' && retry) {
      return retry.dryRun ? `Không tải được nên chưa so sánh được — bấm “${retry.text}” để thử lại.` : `Không tải được — bấm “${retry.text}” để tải lại các file này.`;
    }
    return (job.dryRun && DRY_HINTS[kind]) || LIST_HINTS[kind] || '';
  };

  const parts = [job.label];
  if (res) {
    if (job.action === 'clone') parts.push(`${fmtInt(counts.added ?? 0)} file`);
    parts.push(fmtBytes(res.bytes), fmtDuration(res.durationMs));
  }

  const mark = document.createElementNS(NS, 'svg');
  mark.setAttribute('viewBox', '0 0 64 64');
  mark.setAttribute('class', `done-mark ${tone === 'ok' ? '' : tone}`.trim());
  mark.setAttribute('aria-hidden', 'true');
  const circle = document.createElementNS(NS, 'circle');
  circle.setAttribute('cx', '32');
  circle.setAttribute('cy', '32');
  circle.setAttribute('r', '28');
  const path = document.createElementNS(NS, 'path');
  path.setAttribute('d', tone === 'ok' ? 'M20 33l8 8 16-17' : tone === 'warn' ? 'M32 19v17M32 44.5v.5' : 'M23 23l18 18M41 23 23 41');
  mark.append(circle, path);

  const card = h(
    'section',
    { class: 'card job enter' },
    h('div', { class: 'done-hero' }, mark, h('div', {}, h('h2', { text: title }), h('p', { text: parts.join(' · ') }))),
  );
  if (job.error) card.append(h('p', { class: 'alert alert-bad', role: 'alert', style: { 'margin-top': '18px' } }, icon('alert'), h('span', { text: job.error })));
  if (job.dryRun && (job.status !== 'done' || changes || problems)) {
    const note = job.status === 'done' ? 'Chưa thay đổi gì ở máy — bấm “Áp dụng thay đổi” để thực hiện.' : 'Chưa thay đổi gì ở máy — đây chỉ là bản xem trước.';
    card.append(h('p', { class: 'alert alert-info', style: { 'margin-top': '18px' } }, icon('eye'), h('span', { text: note })));
  }

  if (res) {
    const tiles = h('div', { class: 'tiles', role: 'group', 'aria-label': 'Kết quả' });
    const detail = h('div', { class: 'detail' });
    const kinds = TILE_ORDER.filter((kind) => counts[kind] > 0 && !(kind === 'unchanged' && res.mode === 'clone'));
    const show = (kind) => {
      for (const tile of tiles.children) tile.setAttribute('aria-pressed', String(tile.dataset.kind === kind));
      const list = res.lists[kind] ?? [];
      detail.replaceChildren(
        h('div', { class: 'detail-head', text: hintFor(kind) }),
        list.length
          ? h(
              'ul',
              {},
              list.map((item) =>
                typeof item === 'string'
                  ? h('li', { text: item })
                  : h('li', {}, item.path, h('small', { text: item.error ?? item.reason ?? '' })),
              ),
              counts[kind] > list.length ? h('li', {}, h('small', { text: `… và ${fmtInt(counts[kind] - list.length)} mục khác` })) : null,
            )
          : h('ul', {}, h('li', {}, h('small', { text: 'Danh sách chi tiết không được lưu cho mục này.' }))),
      );
      detail.hidden = false;
    };
    for (const kind of kinds) {
      const meta = STATUS[kind];
      const label = job.dryRun ? (DRY_LABELS[kind] ?? meta.label) : kind === 'added' && res.mode === 'clone' ? 'Đã tải' : meta.label;
      const tile = h('button', { class: 'tile', type: 'button', dataset: { kind, tone: meta.tone }, 'aria-pressed': 'false' }, h('b', { text: fmtInt(counts[kind]) }), h('span', { text: label }));
      tile.addEventListener('click', () => show(kind));
      tiles.append(tile);
    }
    if (kinds.length) {
      detail.hidden = true;
      card.append(tiles, detail);
      const first = ['failed', 'conflicts', 'warnings'].find((kind) => kinds.includes(kind)) ?? (res.mode === 'pull' ? kinds.find((kind) => kind !== 'unchanged') : null);
      if (first) show(first);
    }
  }

  if (job.git) {
    card.append(
      h(
        'div',
        { class: 'git-line' },
        icon('git'),
        !job.git.ok
          ? h('span', { text: `git: ${job.git.reason}` })
          : job.git.committed
            ? h('span', {}, 'git: đã commit ', h('code', { text: job.git.hash }))
            : job.git.committed === false
              ? h('span', { text: 'git: không có gì mới để commit' })
              : h('span', { text: 'git: đã tạo repo — commit đầu tiên được tạo khi tải xong (bấm “Tải tiếp”)' }),
      ),
    );
  }

  const actions = h('div', { class: 'actions' });
  const add = (cls, iconName, text, onClick) => {
    const button = h('button', { class: `btn ${cls}`, type: 'button' }, icon(iconName), text);
    button.addEventListener('click', () => onClick(button));
    actions.append(button);
    return button;
  };
  if (job.dryRun && job.status === 'done') add('btn-primary btn-lg', 'check', 'Áp dụng thay đổi', (button) => rerun(false, button));
  if (retry) add(actions.childElementCount ? 'btn-secondary btn-lg' : 'btn-primary btn-lg', retry.icon, retry.text, (button) => rerun(retry.dryRun, button));
  add('btn-secondary btn-lg', 'folderOpen', 'Mở thư mục', () => openDir(job.dir));
  add('btn-ghost btn-lg', 'copy', 'Copy đường dẫn', async () => {
    try {
      await navigator.clipboard.writeText(job.dir);
      toast('ok', 'Đã copy đường dẫn.');
    } catch {
      toast('bad', 'Không copy được — hãy copy thủ công.');
    }
  });
  actions.append(h('span', { class: 'spacer' }));
  add('btn-ghost btn-lg', 'search', 'Tải project khác', async () => {
    await clearJob();
    app.preview = null;
    renderWork();
    $('ref').value = '';
    $('ref').focus();
  });
  card.append(actions);
  return card;
}

// ---------- recent ----------

async function openDir(dir) {
  try {
    await post('/api/open', { dir });
  } catch (err) {
    handleError(err);
  }
}

function iconButton(name, label, onClick, disabled = false) {
  const button = h('button', { class: 'icon-btn', type: 'button', title: label, 'aria-label': label }, icon(name));
  button.disabled = disabled;
  button.addEventListener('click', (event) => {
    event.stopPropagation();
    onClick();
  });
  return button;
}

let recentKey = null;

function renderRecent() {
  const list = app.state?.recent ?? [];
  const running = app.job?.status === 'running';
  // Rebuilt only when what it shows changes. During a run a job event comes every ~120 ms, and
  // replacing the buttons that often swallows clicks on them and drops keyboard focus.
  const k = JSON.stringify([running, list, list.map((entry) => timeAgo(entry.at))]);
  if (k === recentKey) return;
  recentKey = k;
  $('recent-count').textContent = list.length ? fmtInt(list.length) : '';
  $('recent-empty').hidden = list.length > 0;
  $('recent-list').replaceChildren(
    ...list.map((entry) => {
      const title = entry.name || `Project #${entry.projectId}`;
      const sub = entry.exists ? `${entry.at ? `${timeAgo(entry.at)} · ` : ''}${shortPath(entry.dir, 30)}` : `Thư mục không còn: ${shortPath(entry.dir, 24)}`;
      const main = h('div', { class: 'recent-main', title: entry.dir }, h('b', { text: title }), h('span', { text: sub }));
      const update = entry.exists ? iconButton('refresh', 'Cập nhật', () => pullDir(entry.dir, {}, update, ''), running) : null;
      const item = h(
        'li',
        { class: `recent${entry.exists ? '' : ' missing'}` },
        h('div', { class: 'recent-avatar', text: initialOf(entry.name || entry.domain || entry.projectId) }),
        main,
        h(
          'div',
          { class: 'recent-actions' },
          update,
          entry.exists ? iconButton('folderOpen', 'Mở thư mục', () => openDir(entry.dir)) : null,
          iconButton('x', 'Bỏ khỏi danh sách', () => post('/api/recent/forget', { dir: entry.dir }).catch(handleError)),
        ),
      );
      if (entry.exists && !running) {
        main.style.setProperty('cursor', 'pointer');
        main.addEventListener('click', () => {
          if (app.preview?.loading) return; // one preview at a time: a double click would start two
          $('ref').value = String(entry.projectId);
          loadPreview(String(entry.projectId));
        });
      }
      return item;
    }),
  );
}

// ---------- folder picker ----------

// data: the folder the dialog shows. seq: counts navigations, so only the latest one renders.
const fd = { data: null, seq: 0 };

function joinPath(parent, name) {
  const sep = app.state?.sep ?? '\\';
  return `${parent.replace(/[\\/]+$/, '')}${sep}${name}`;
}

function parentOf(p) {
  const trimmed = String(p ?? '').replace(/[\\/]+$/, '');
  const cut = Math.max(trimmed.lastIndexOf('\\'), trimmed.lastIndexOf('/'));
  return cut > 0 ? trimmed.slice(0, cut + (/^[A-Za-z]:$/.test(trimmed.slice(0, cut)) ? 1 : 0)) : null;
}

function crumbsOf(p) {
  if ((app.state?.sep ?? '\\') === '\\') {
    const parts = p.split(/[\\/]+/).filter(Boolean);
    let acc = '';
    return parts.map((part, i) => {
      acc = i === 0 ? `${part}\\` : `${acc.replace(/\\$/, '')}\\${part}`;
      return { label: part, path: acc };
    });
  }
  const out = [{ label: '/', path: '/' }];
  let acc = '';
  for (const part of p.split('/').filter(Boolean)) {
    acc += `/${part}`;
    out.push({ label: part, path: acc });
  }
  return out;
}

/**
 * Where a chosen folder puts the project: the folder itself when it already holds this project's
 * copy or is empty (made for it), otherwise a new sub-folder named after the project.
 */
async function applyChosenFolder(chosen) {
  let target = joinPath(chosen, app.preview?.project?.dirName ?? 'project');
  try {
    const here = await post('/api/folder/check', { dir: chosen, projectId: app.preview?.project?.id });
    if (here.state === 'clone' || here.state === 'empty') target = chosen;
  } catch {}
  app.dest = target;
  const input = $('dest');
  if (input) input.value = target;
  app.checking = true;
  updateDest();
  checkDest();
}

/** The desktop app's own (native) folder picker. */
async function pickFolderNative() {
  const dirName = app.preview?.project?.dirName ?? 'project';
  let chosen = null;
  try {
    chosen = await desktop.pickFolder({
      defaultPath: parentOf(app.dest) || app.state?.cloneRoot || undefined,
      title: `Chọn nơi lưu project — thư mục trống được dùng luôn, thư mục có sẵn dữ liệu thì tạo thư mục con “${dirName}”`,
    });
  } catch (err) {
    handleError(err, 'Không mở được hộp chọn thư mục.');
  }
  if (chosen) await applyChosenFolder(chosen);
}

async function openFolderDialog() {
  const dialog = $('folder-dialog');
  const dirName = app.preview?.project?.dirName ?? 'project';
  $('fd-sub').textContent = `Project sẽ nằm trong thư mục con “${dirName}” (hoặc ngay trong thư mục bạn chọn nếu nó đang trống). Chọn thư mục đã có bản tải của project để cập nhật nó.`;
  fdError(null);
  if (!dialog.open) dialog.showModal();
  const start = parentOf(app.dest) || app.state?.cloneRoot || '';
  await fdLoad(start);
}

/**
 * Shows (or, with null, clears) an error inside the folder dialog. A toast would sit under the
 * modal dialog's backdrop, where it cannot be read.
 */
function fdError(message) {
  const el = $('fd-error');
  el.hidden = !message;
  el.replaceChildren(...(message ? [icon('alert'), h('span', { text: message })] : []));
}

/**
 * Opens a folder in the dialog. A folder that cannot be read shows the quick places instead, with
 * the reason. Only the latest navigation shows its list or its error: a click made while an earlier
 * folder (or that fallback) is still loading wins over it, whichever answer comes back last.
 */
async function fdLoad(target) {
  const seq = ++fd.seq;
  const list = $('fd-list');
  const read = (dir) => get(`/api/folders?path=${encodeURIComponent(dir ?? '')}`).then((data) => ({ data }), (error) => ({ error }));
  fdError(null);
  list.replaceChildren(h('li', { class: 'note', text: 'Đang mở…' }));
  let shown = await read(target);
  if (seq !== fd.seq) return;
  const unreadable = target ? shown.error : null;
  if (unreadable) {
    shown = await read('');
    if (seq !== fd.seq) return;
  }
  if (shown.data) {
    fd.data = shown.data;
    renderFolders();
  } else list.replaceChildren(h('li', { class: 'note', text: shown.error.message }));
  if (unreadable) fdError(unreadable.message);
}

function renderFolders() {
  const data = fd.data;
  const places = $('fd-places');
  places.replaceChildren();
  let lastKind = null;
  for (const place of data.roots) {
    if (lastKind && place.kind !== lastKind) places.append(h('div', { class: 'places-sep' }));
    lastKind = place.kind;
    const button = h(
      'button',
      { class: 'place', type: 'button', 'aria-current': String(data.path === place.path) },
      icon(place.kind === 'drive' ? 'drive' : place.label.startsWith('Thư mục cá nhân') ? 'home' : 'folder'),
      place.label,
    );
    button.addEventListener('click', () => fdLoad(place.path));
    places.append(button);
  }
  const crumbs = $('fd-crumbs');
  crumbs.replaceChildren();
  if (data.path) {
    crumbsOf(data.path).forEach((crumb, i) => {
      if (i) crumbs.append(h('span', { class: 'crumb-sep' }, icon('chevronRight')));
      const button = h('button', { class: 'crumb', type: 'button', text: crumb.label });
      button.addEventListener('click', () => fdLoad(crumb.path));
      crumbs.append(button);
    });
  } else crumbs.append(h('span', { class: 'muted', text: 'Chọn một vị trí bên trái' }));

  const list = $('fd-list');
  list.replaceChildren();
  if (data.parent) {
    const up = h('button', { class: 'folder-row', type: 'button' }, icon('arrowUp'), h('span', { text: 'Thư mục cha' }));
    up.addEventListener('click', () => fdLoad(data.parent));
    list.append(h('li', {}, up));
  }
  for (const entry of data.entries) {
    const row = h('button', { class: 'folder-row', type: 'button', title: entry.path }, icon('folder'), h('span', { text: entry.name }), h('span', { class: 'go' }, icon('chevronRight')));
    row.addEventListener('click', () => fdLoad(entry.path));
    list.append(h('li', {}, row));
  }
  if (data.path && !data.entries.length) list.append(h('li', { class: 'note', text: 'Không có thư mục con.' }));
  $('fd-choose').disabled = !data.path;
}

function bindFolderDialog() {
  const dialog = $('folder-dialog');
  $('fd-close').replaceChildren(icon('x'));
  fill($('fd-create'), 'plus', 'Tạo');
  const close = () => dialog.close();
  $('fd-close').addEventListener('click', close);
  $('fd-cancel').addEventListener('click', close);
  // A click on the backdrop closes the dialog. The press must start and end there: a click that
  // starts inside (selecting text in the name box, say) and ends over the backdrop, or the other way
  // round, also targets the dialog itself.
  let pressedBackdrop = false;
  let releasedBackdrop = false;
  dialog.addEventListener('pointerdown', (event) => {
    pressedBackdrop = event.target === dialog;
  });
  dialog.addEventListener('pointerup', (event) => {
    releasedBackdrop = event.target === dialog;
  });
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog && pressedBackdrop && releasedBackdrop) close();
    pressedBackdrop = false;
    releasedBackdrop = false;
  });
  $('fd-choose').addEventListener('click', async () => {
    const chosen = fd.data?.path;
    if (!chosen) return;
    close();
    await applyChosenFolder(chosen);
  });
  const create = async () => {
    fdError(null);
    const name = $('fd-new').value.trim();
    if (!name || !fd.data?.path) {
      $('fd-new').focus();
      return;
    }
    try {
      const made = await post('/api/folders/create', { parent: fd.data.path, name });
      $('fd-new').value = '';
      await fdLoad(made.path);
    } catch (err) {
      if (err?.code === 'KEY' || err?.code === 'LOGIN') {
        close();
        handleError(err);
      } else {
        fdError(err?.message || 'Không tạo được thư mục.');
        $('fd-new').focus();
      }
    }
  };
  $('fd-create').addEventListener('click', create);
  $('fd-new').addEventListener('input', () => fdError(null));
  $('fd-new').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      create();
    }
  });
}

// ---------- toasts ----------

function toast(kind, text, ms = 4200) {
  const el = h(
    'div',
    { class: 'toast', dataset: { kind }, role: kind === 'bad' ? 'alert' : 'status' },
    icon(kind === 'ok' ? 'check' : kind === 'bad' ? 'alert' : 'info'),
    h('span', { text }),
  );
  $('toasts').append(el);
  setTimeout(() => {
    el.classList.add('leaving');
    setTimeout(() => el.remove(), 300);
  }, ms);
}

// ---------- update notice (desktop app) ----------

/**
 * Desktop app only: asks the app, once per page load, whether a newer release exists (the answer
 * can take a few seconds) and if so shows a notice that stays until the user closes it.
 * Builds of the app without getUpdate(), and a normal browser, show nothing.
 */
async function checkForUpdate() {
  if (typeof desktop?.getUpdate !== 'function') return;
  let info = null;
  try {
    info = await desktop.getUpdate();
  } catch {
    return;
  }
  // Only the project's release pages: the link opens in the default browser.
  const url = typeof info?.url === 'string' ? info.url : '';
  if (!url.startsWith('https://github.com/')) return;
  const version = typeof info.version === 'string' ? info.version.trim().slice(0, 40) : '';
  showUpdateNotice(version, url);
}

function showUpdateNotice(version, url) {
  const download = h('button', { class: 'btn btn-primary btn-sm', type: 'button' }, icon('download'), h('span', { text: 'Tải bản mới' }));
  download.addEventListener('click', () => window.open(url, '_blank', 'noopener,noreferrer'));
  const close = h('button', { class: 'icon-btn', type: 'button', title: 'Đóng', 'aria-label': 'Đóng thông báo' }, icon('x'));
  const note = h(
    'div',
    { class: 'toast toast-update', role: 'status' },
    h('span', { class: 'update-icon' }, icon('arrowUp')),
    h(
      'div',
      { class: 'update-body' },
      h('strong', { class: 'update-title', text: version ? `Đã có NewZen Clone ${version}` : 'Đã có bản NewZen Clone mới' }),
      app.state?.version ? h('span', { class: 'update-sub', text: `Bạn đang dùng bản ${app.state.version}.` }) : null,
      h('div', { class: 'update-actions' }, download),
    ),
    close,
  );
  close.addEventListener('click', () => {
    note.classList.add('leaving');
    setTimeout(() => note.remove(), 300);
  });
  $('toasts').prepend(note);
}

// ---------- start ----------

$('gone-icon').replaceChildren(icon('power'));
if (!key) {
  showFatal('key');
} else {
  bindAccount();
  bindLogin();
  bindSearch();
  bindFolderDialog();
  setInterval(() => {
    if (!$('view-main').hidden && !app.job) renderRecent();
  }, 60_000);
  streamEvents();
  checkForUpdate();
}
