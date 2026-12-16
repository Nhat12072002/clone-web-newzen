import path from 'node:path';
import fs from 'node:fs/promises';
import readline from 'node:readline';
import { settings, VERSION, META_DIR } from './config.mjs';
import { NewzenApi } from './api.mjs';
import { UsageError } from './errors.mjs';
import { saveAuth, loadAuth, clearAuth, tokenExpiry, keepAuthCookies, normalizeToken, extractToken, refreshFromCookies } from './auth.mjs';
import { browserLogin } from './browser-login.mjs';
import { readClipboard } from './clipboard.mjs';
import { openExternal } from './exec.mjs';
import { createPrompter } from './prompt.mjs';
import { loadPrefs, defaultCloneRoot } from './prefs.mjs';
import { parseProjectRef } from './url.mjs';
import { makeFilter, planEntries } from './paths.mjs';
import { readProject } from './sync.mjs';
import { displayName, describeProject, fetchProject, connect, inspectFolder, runClone, runPull } from './service.mjs';
import { log, c, clean, formatBytes, formatDuration, isDebug } from './ui.mjs';

export { describeProject };

export const HELP = `${c.bold(`newzen-clone v${VERSION}`)} — tải toàn bộ file/folder của một project NewZenSite về máy

${c.bold('Cách dùng')}
  newzen ui                         Mở giao diện trong cửa sổ trình duyệt (--background: không giữ terminal)
  newzen                            Chế độ hỏi-đáp trong terminal: nhập ID project rồi tải về
  newzen login                      Lấy phiên đăng nhập từ trình duyệt bạn đang dùng (Ctrl+A, Ctrl+C)
  newzen login --paste              Dán token vào terminal (không mở trình duyệt, không tự đọc clipboard)
  newzen login --auto               Đăng nhập trong cửa sổ trình duyệt riêng; về sau tự gia hạn phiên
  newzen clone <project> [thư-mục]  Tải toàn bộ file của project về máy
  newzen pull [thư-mục]             Kéo thay đổi mới trên web về (chạy trong thư mục đã clone)
  newzen ls <project>               Xem cây thư mục trên web, không tải gì
  newzen whoami                     Xem đang đăng nhập bằng tài khoản nào
  newzen logout                     Xoá token đã lưu (--all: xoá cả hồ sơ trình duyệt)

  <project> là URL bất kỳ của project trên dashboard, ví dụ
  https://apps.newzensite.com/organization-12/projects/1234/files, hoặc chỉ ID: 1234

${c.bold('Tuỳ chọn')}
  --include <glob>     Chỉ lấy file khớp mẫu (dùng nhiều lần được), vd --include "pages/**"
  --exclude <glob>     Bỏ qua file khớp mẫu, vd --exclude public --exclude "*.mp4"
  -j, --concurrency N  Số file tải song song (mặc định 6, tối đa 16)
  -f, --force          clone: cho phép ghi vào thư mục đã có dữ liệu (phải ghi rõ thư mục)
                       pull:  lấy bản web cho các xung đột chưa gộp, tải lại file đã xoá ở máy và
                              xoá cả file đã sửa mà web đã xoá; bản ở máy được sao lưu vào ${META_DIR}/backup/
  --allow-mass-delete  pull: cho phép xoá hàng loạt khi web xoá quá nửa số file (hoặc trả về danh sách rỗng)
  -n, --dry-run        pull: chỉ báo sẽ thay đổi gì, không ghi file
  --no-git             clone: không tạo git repo và commit đầu tiên
  --commit             pull: commit đúng các file vừa kéo về (không đụng file bạn đang sửa)
  --no-open            login, ui: không tự mở trình duyệt
  --browser <tên>      login --auto, ui: chrome | edge | coccoc | đường dẫn file chạy
  --fresh              login --auto: bỏ qua phiên cũ, đăng nhập lại
  --port <số>          ui: cổng cố định (mặc định: tự chọn)
  --background         ui: chạy nền rồi trả lại terminal; tự tắt khi đóng cửa sổ giao diện
  --token <token>      Dùng token này (hoặc đặt biến môi trường NEWZEN_TOKEN)
  --json               ls: in danh sách gốc dạng JSON
  --depth N            ls: chỉ mở cây tới độ sâu N
  --debug              In chi tiết từng request để gỡ lỗi
  -v, --version        In phiên bản

${c.bold('Ví dụ')}
  newzen ui
  newzen clone 1234
  newzen clone https://apps.newzensite.com/organization-12/projects/1234/files D:\\sites\\my-site --exclude "public/**"
  newzen pull D:\\sites\\my-site --dry-run`;

// The core's messages name no command (the UI shows them too); the command line adds its own.
/** Ends the UNAUTHORIZED error of a saved login. */
const LOGIN_HINT = 'Chạy lại: newzen login';
/** Follows the mass-delete guard's warning (MASS_DELETE) and error (EMPTY_LISTING). */
const MASS_DELETE_HINT = 'Chạy lại với --allow-mass-delete nếu đúng là web đã xoá chúng.';
/** Ends an unreadable listing whose body --debug shows (`bodyLogged`), where no --debug hint follows it (the interactive mode). */
const BAD_RESPONSE_HINT = 'Chạy lại với --debug để xem.';

/** Ends an error of the separate login window (browser-login.mjs), by its code; '' for any other error. */
function autoLoginHint(err) {
  switch (err?.code) {
    case 'NO_BROWSER':
      return err.wanted ? 'Thử --browser edge, hoặc dùng: newzen login (không có --auto)' : 'Dùng: newzen login (không có --auto)';
    case 'BROWSER_BUSY':
      return 'Đóng nó rồi chạy lại, hoặc dùng: newzen login (không có --auto)';
    case 'CDP_BLOCKED':
      return 'Dùng: newzen login (không có --auto)';
    case 'LOGIN_TIMEOUT':
      return 'Chạy lại: newzen login --auto';
    case 'NO_SESSION':
      return 'Hoặc dùng: newzen login (không có --auto)';
    default:
      return '';
  }
}

/** Calls /me with the token. Throws if the API rejects it; returns null if /me itself is unusable. */
export async function verifyToken(token) {
  const api = new NewzenApi({ token, apiUrl: settings().apiUrl });
  try {
    return (await api.me()) ?? null;
  } catch (err) {
    if (err?.code === 'UNAUTHORIZED') throw new UsageError('Token không hợp lệ hoặc đã hết hạn.');
    log.warn(`Không kiểm tra được token qua /me (${err.message}) — vẫn lưu lại.`);
    return null;
  }
}

/**
 * Takes the session from the browser the user is already signed in with, so no captcha is involved.
 * Opens /api/auth/session, then waits for that page's JSON on the clipboard (Ctrl+A, Ctrl+C) or for
 * a token pasted into the terminal, whichever comes first.
 * `watch: false` (--paste, or no terminal at all) reads only what is typed or piped into stdin.
 * Returns { token, me, via }.
 */
function copyLogin({ open = true, watch = true, timeoutMs = 10 * 60_000 } = {}) {
  const { appUrl } = settings();
  const sessionUrl = `${appUrl}/api/auth/session`;
  const tty = Boolean(process.stdin.isTTY);
  log.plain(
    [
      c.bold('Lấy phiên đăng nhập từ trình duyệt bạn đang dùng (không phải đăng nhập lại, không có captcha):'),
      `  1. Mở ${c.cyan(sessionUrl)}${open ? c.dim('  (đã tự mở trên trình duyệt mặc định)') : ''}`,
      '     trên trình duyệt đang đăng nhập NewZenSite. Nếu trang chỉ hiện {} là chưa đăng nhập:',
      `     vào ${appUrl}, đăng nhập, rồi tải lại trang trên.`,
      watch
        ? `  2. Trên trang đó nhấn ${c.bold('Ctrl+A')} rồi ${c.bold('Ctrl+C')}. Công cụ tự nhận từ clipboard.`
        : '  2. Copy token (hoặc cả nội dung trang) rồi dán vào đây, nhấn Enter.',
      watch && tty ? c.dim('     Hoặc dán token vào đây rồi nhấn Enter.') : null,
    ]
      .filter(Boolean)
      .join('\n'),
  );
  if (open) openExternal(sessionUrl);
  if (watch) log.info(c.dim('Đang chờ token...'));

  return new Promise((resolve, reject) => {
    const tried = new Set();
    let settled = false;
    let lastClip = null;
    let polling = false;
    let interval = null;
    let deadline = null;
    let lines = Promise.resolve();
    const rl = readline.createInterface({ input: process.stdin, terminal: false });

    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      clearInterval(interval);
      clearTimeout(deadline);
      rl.close();
      if (err) reject(err);
      else resolve(value);
    };

    const tryToken = async (token, via) => {
      if (!token || settled) return;
      if (tried.has(token)) {
        if (via === 'paste') log.warn('Token này vừa thử rồi, không dùng được.');
        return;
      }
      tried.add(token);
      try {
        const me = await verifyToken(token);
        finish(null, { token, me, via });
      } catch (err) {
        log.warn(`${via === 'clipboard' ? 'Phiên trong clipboard' : 'Token vừa dán'} không dùng được: ${err.message}`);
      }
    };

    const onLine = async (line) => {
      if (settled) return;
      let text = line.trim();
      let strict = false;
      if (!text && tty) {
        // An empty Enter reads the clipboard, which may hold any secret: accept only session JSON from it.
        text = (await readClipboard()) ?? '';
        strict = true;
      }
      if (!text) return;
      const token = extractToken(text, { strict });
      if (!token) {
        log.warn('Không thấy token trong nội dung đó. Copy lại cả trang /api/auth/session (Ctrl+A, Ctrl+C) hoặc chỉ giá trị "token".');
        return;
      }
      await tryToken(token, 'paste');
    };

    rl.on('line', (line) => {
      lines = lines.then(() => onLine(line));
    });
    rl.on('close', () => {
      lines.then(() => {
        if (!watch && !settled) finish(new UsageError('Không nhận được token.'));
      });
    });

    if (watch) {
      const poll = async () => {
        if (polling || settled) return;
        polling = true;
        try {
          const text = await readClipboard();
          if (text != null && text !== lastClip) {
            lastClip = text;
            await tryToken(extractToken(text, { strict: true }), 'clipboard');
          }
        } finally {
          polling = false;
        }
      };
      interval = setInterval(poll, 1500);
      poll();
    }
    deadline = setTimeout(
      () => finish(new Error(`Hết thời gian chờ (${Math.round(timeoutMs / 60_000)} phút). Chạy lại: newzen login`)),
      timeoutMs,
    );
  });
}

export async function cmdLogin(opts) {
  const s = settings();
  let token;
  let me = null;
  let record;
  if (process.env.NEWZEN_TOKEN && !opts.token) {
    log.warn('Biến môi trường NEWZEN_TOKEN đang được đặt: nó được dùng trước token sắp lưu. Xoá biến đó nếu muốn dùng lần đăng nhập này.');
  }

  if (opts.token) {
    token = normalizeToken(opts.token);
    if (!token) throw new UsageError('Token trống hoặc không hợp lệ.');
    me = await verifyToken(token);
    record = { method: 'token', cookies: [] };
  } else if (opts.auto) {
    if (!opts.fresh) {
      const fresh = await refreshFromCookies({ authFile: s.authFile, appUrl: s.appUrl }).catch(() => null);
      const who = fresh ? await verifyToken(fresh).catch(() => undefined) : undefined;
      if (who !== undefined) {
        log.ok(`Phiên đăng nhập vẫn còn hiệu lực${who ? ` — ${c.bold(displayName(who))}` : ''}`);
        return 0;
      }
    }
    let session;
    try {
      session = await browserLogin({ browser: opts.browser, fresh: Boolean(opts.fresh), verify: verifyToken, appUrl: s.appUrl, profileDir: s.profileDir });
    } catch (err) {
      const hint = autoLoginHint(err);
      throw new UsageError(`${hint ? `${err.message} ${hint}` : err.message}\nThử: newzen login --auto --fresh, hoặc newzen login (lấy phiên từ trình duyệt đang dùng).`);
    }
    token = session.token;
    me = await verifyToken(token);
    record = { method: 'browser', user: session.user, sessionExpires: session.sessionExpires, cookies: keepAuthCookies(session.cookies) };
  } else {
    // With no terminal at all (a script, CI), never open a browser or watch the clipboard: read stdin only.
    const interactive = Boolean(process.stdin.isTTY || process.stdout.isTTY);
    const watch = !opts.paste && interactive;
    const open = watch && !opts['no-open'] && !process.env.NEWZEN_NO_OPEN;
    const got = await copyLogin({ open, watch });
    token = got.token;
    me = got.me;
    record = { method: got.via, cookies: [] };
  }

  await saveAuth({ ...record, token, user: me ? { name: displayName(me) || null } : (record.user ?? null) }, s.authFile);
  const expiry = tokenExpiry(token);
  log.ok(`Đăng nhập thành công${me && displayName(me) ? ` — ${c.bold(displayName(me))}` : ''}`);
  log.plain(c.dim(`  Token lưu tại ${s.authFile}${expiry ? ` · hết hạn ${expiry.toLocaleString('vi-VN')}` : ''}`));
  return 0;
}

export async function cmdLogout(opts) {
  const s = settings();
  await clearAuth(s.authFile);
  if (opts.all) await fs.rm(s.profileDir, { recursive: true, force: true });
  log.ok(opts.all ? 'Đã xoá token và hồ sơ trình duyệt đăng nhập.' : 'Đã xoá token đã lưu.');
  return 0;
}

/**
 * Builds an API client. Order: --token, NEWZEN_TOKEN, saved login (refreshed from the saved
 * browser session when expired). With nothing usable and a terminal attached, starts the login.
 */
async function makeApi(opts, { interactive = true } = {}) {
  let session = await connect({ flagToken: opts.token, loginHint: LOGIN_HINT });
  if (!session) {
    if (!interactive || !process.stdout.isTTY) {
      throw new UsageError('Chưa đăng nhập hoặc phiên đã hết hạn. Chạy: newzen login   (hoặc dùng --token / biến NEWZEN_TOKEN)');
    }
    log.info('Chưa đăng nhập.');
    await cmdLogin({});
    session = await connect({ loginHint: LOGIN_HINT });
    if (!session) throw new UsageError('Đăng nhập chưa xong. Chạy: newzen login');
  }
  log.debug('token from', session.auth.source);
  return session.api;
}

export async function cmdWhoami(opts) {
  const api = await makeApi(opts, { interactive: false });
  const me = await api.me();
  const expiry = tokenExpiry(api.token);
  log.ok(`Đang đăng nhập: ${c.bold(displayName(me) || '(không rõ tên)')}`);
  const saved = await loadAuth().catch(() => null);
  const source = opts.token ? '--token' : process.env.NEWZEN_TOKEN ? 'NEWZEN_TOKEN' : settings().authFile;
  log.plain(
    c.dim(
      `  Token từ ${source}${expiry ? ` · hết hạn ${expiry.toLocaleString('vi-VN')}` : ''}${saved?.savedAt ? ` · lưu lúc ${new Date(saved.savedAt).toLocaleString('vi-VN')}` : ''}`,
    ),
  );
  return 0;
}

function parseConcurrency(value) {
  if (value === undefined) return 6;
  const n = Number.parseInt(String(value), 10);
  if (!Number.isFinite(n) || n < 1) throw new UsageError('--concurrency phải là số nguyên ≥ 1');
  return Math.min(n, 16);
}

function buildTree(files, dirs) {
  const root = { dirs: new Map(), files: [] };
  const folder = (parts) => {
    let node = root;
    for (const part of parts) {
      if (!node.dirs.has(part)) node.dirs.set(part, { dirs: new Map(), files: [] });
      node = node.dirs.get(part);
    }
    return node;
  };
  for (const d of dirs) folder(d.split('/'));
  for (const f of files) {
    const parts = f.split('/');
    const name = parts.pop();
    folder(parts).files.push(name);
  }
  return root;
}

const countFiles = (node) => node.files.length + [...node.dirs.values()].reduce((sum, child) => sum + countFiles(child), 0);

function renderTree(node, { prefix = '', depth = 1, maxDepth = Infinity, lines = [] } = {}) {
  const byName = (a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' });
  const entries = [
    ...[...node.dirs.keys()].sort(byName).map((name) => ({ name, dir: node.dirs.get(name) })),
    ...[...node.files].sort(byName).map((name) => ({ name })),
  ];
  entries.forEach((entry, i) => {
    const last = i === entries.length - 1;
    const branch = last ? '└── ' : '├── ';
    if (entry.dir) {
      lines.push(`${prefix}${branch}${c.cyan(c.bold(`${entry.name}/`))} ${c.dim(`(${countFiles(entry.dir)} file)`)}`);
      if (depth < maxDepth) renderTree(entry.dir, { prefix: prefix + (last ? '    ' : '│   '), depth: depth + 1, maxDepth, lines });
    } else {
      lines.push(`${prefix}${branch}${entry.name}`);
    }
  });
  return lines;
}

function printList(items, { mark = '•', paint = (s) => s, max = 30 } = {}) {
  for (const item of items.slice(0, max)) log.plain(`  ${paint(mark)} ${clean(item)}`);
  if (items.length > max) log.plain(c.dim(`  … và ${items.length - max} mục khác`));
}

export async function cmdLs(ref, opts) {
  const target = parseProjectRef(ref);
  const api = await makeApi(opts);
  const items = await api.listFiles(target.projectId);
  if (opts.json) {
    process.stdout.write(`${JSON.stringify(items, null, 2)}\n`);
    return 0;
  }
  const plan = planEntries(items, { filter: makeFilter(opts.include, opts.exclude) });
  const tree = buildTree(
    plan.files.map((f) => f.rel),
    plan.dirs,
  );
  const maxDepth = opts.depth ? Math.max(1, Number.parseInt(opts.depth, 10) || 1) : Infinity;
  log.plain(c.bold(`Project ${target.projectId}`));
  for (const line of renderTree(tree, { maxDepth })) log.plain(line);
  log.plain(c.dim(`\n${plan.files.length} file`));
  if (plan.skipped.length) {
    log.warn(`${plan.skipped.length} mục sẽ bị bỏ qua khi clone:`);
    printList(plan.skipped.map((s) => `${s.path} — ${s.reason}`));
  }
  return 0;
}

function report(result) {
  const { added, updated, deleted, unchanged, conflicts, keptLocal, deletedLocally, keptDeleted, resolved, backedUp, failed, skipped, warnings } = result;
  const took = formatDuration(result.durationMs);
  if (result.mode === 'clone') {
    log.ok(`Đã tải ${c.bold(added.length)} file (${formatBytes(result.bytes)}) trong ${took}`);
  } else {
    const head = result.dryRun ? 'Xem trước (chưa ghi gì)' : 'Đồng bộ xong';
    log.ok(
      `${head} trong ${took}: ${c.green(`+${added.length} mới`)} · ${c.yellow(`~${updated.length} sửa`)} · ${c.red(`-${deleted.length} xoá`)} · ${unchanged.length} không đổi`,
    );
    printList(added, { mark: '+', paint: c.green });
    printList(updated, { mark: '~', paint: c.yellow });
    printList(deleted, { mark: '-', paint: c.red });
  }
  if (keptLocal.length) {
    log.warn(`${keptLocal.length} file bạn sửa ở máy được giữ nguyên:`);
    printList(keptLocal);
  }
  if (deletedLocally.length) {
    log.warn(`${deletedLocally.length} file bạn đã xoá ở máy (web không đổi) — vẫn để xoá. Dùng --force để tải lại:`);
    printList(deletedLocally);
  }
  if (keptDeleted.length) {
    log.warn(`${keptDeleted.length} file đã bị xoá trên web nhưng bạn đã sửa ở máy — giữ lại, không còn theo dõi:`);
    printList(keptDeleted);
  }
  if (resolved.length) {
    log.ok(`${resolved.length} xung đột đã được bạn xử lý — giữ bản ở máy:`);
    printList(resolved);
  }
  if (backedUp.length) {
    log.info(`${backedUp.length} file ở máy được sao lưu vào ${META_DIR}/backup/ trước khi lấy bản web:`);
    printList(backedUp);
  }
  if (conflicts.length) {
    log.warn(
      `${conflicts.length} file xung đột (cả máy và web đều đổi) — giữ bản ở máy; bản trên web lưu ở ${META_DIR}/conflicts/. Gộp xong (hoặc xoá bản đó) thì lần pull sau coi như đã xử lý; --force để lấy bản web:`,
    );
    printList(conflicts, { mark: '!', paint: c.yellow });
  }
  if (skipped.length) {
    log.warn(`Bỏ qua ${skipped.length} mục không ghi an toàn được:`);
    printList(skipped.map((s) => `${s.path} — ${s.reason}`));
  }
  if (warnings.length) {
    log.warn(`${warnings.length} cảnh báo:`);
    printList(warnings.map((text) => (text === result.massDelete?.warning ? `${text} ${MASS_DELETE_HINT}` : text)));
  }
  if (failed.length) {
    log.error(`${failed.length} file lỗi:`);
    printList(
      failed.map((f) => `${f.path} — ${f.error}`),
      { mark: '✖', paint: c.red },
    );
    log.plain(c.dim('  Chạy "newzen pull" để thử lại các file lỗi.'));
  }
}

function reportGit(git, { created = false } = {}) {
  if (!git) return;
  if (git.ok && git.committed) log.ok(`git: ${created ? 'đã tạo repo và ' : ''}commit ${c.bold(git.hash)}`);
  else if (!git.ok) log.warn(`git: ${git.reason}`);
}

/** First Ctrl+C stops after the files in flight (progress is saved); the second one quits at once. */
function interruptible() {
  const controller = new AbortController();
  let hits = 0;
  const onSignal = () => {
    hits += 1;
    if (hits === 1) {
      log.warn('Đang dừng... (Ctrl+C lần nữa để thoát ngay)');
      controller.abort();
    } else {
      process.exit(130);
    }
  };
  process.on('SIGINT', onSignal);
  return { signal: controller.signal, dispose: () => process.off('SIGINT', onSignal) };
}

/** Clones into `dir` (which must be empty or new, unless --force). Returns the exit code. */
async function cloneProject({ api, target, project, dir, opts, items = null }) {
  const info = describeProject(project, target);
  log.info(`Clone ${c.bold(info.label)} → ${c.bold(dir)}`);
  const stop = interruptible();
  let outcome;
  try {
    outcome = await runClone({
      api,
      target,
      project,
      dir,
      include: opts.include ?? [],
      exclude: opts.exclude ?? [],
      git: !opts['no-git'],
      concurrency: parseConcurrency(opts.concurrency),
      force: Boolean(opts.force),
      signal: stop.signal,
      items,
    });
  } finally {
    stop.dispose();
  }
  const { result } = outcome;
  report(result);
  if (result.unauthorized) throw result.unauthorized;
  if (result.aborted) {
    log.warn(`Đã dừng giữa chừng. Để tải tiếp: newzen pull "${dir}"`);
    return 130;
  }
  reportGit(outcome.git, { created: true });
  return result.failed.length ? 1 : 0;
}

/** Pulls web changes into an existing clone. Returns the exit code. */
async function pullProject({ api, dir, meta, opts, items = null }) {
  const dryRun = Boolean(opts['dry-run']);
  const name = clean(meta.name || `project #${meta.projectId}`);
  const oneOff = opts.include?.length || opts.exclude?.length;
  const saved = meta.filters?.include?.length || meta.filters?.exclude?.length;
  log.info(`Kéo thay đổi của ${c.bold(name)} → ${c.bold(dir)}${dryRun ? c.dim(' (dry-run)') : ''}`);
  if (oneOff || saved) {
    const shown = oneOff ? { include: opts.include ?? [], exclude: opts.exclude ?? [] } : meta.filters;
    log.plain(
      c.dim(
        `  Bộ lọc${oneOff ? ' (chỉ lần này)' : ' (lưu lúc clone)'}: ${[...shown.include.map((g) => `+${g}`), ...shown.exclude.map((g) => `-${g}`)].join(' ') || '—'}`,
      ),
    );
  }
  const stop = interruptible();
  let outcome;
  try {
    outcome = await runPull({
      api,
      dir,
      meta,
      include: opts.include ?? [],
      exclude: opts.exclude ?? [],
      force: Boolean(opts.force),
      allowMassDelete: Boolean(opts['allow-mass-delete']),
      dryRun,
      concurrency: parseConcurrency(opts.concurrency),
      commit: Boolean(opts.commit),
      signal: stop.signal,
      items,
    });
  } catch (err) {
    if (err?.code === 'EMPTY_LISTING') err.message = `${err.message} ${MASS_DELETE_HINT}`;
    throw err;
  } finally {
    stop.dispose();
  }
  const { result } = outcome;
  report(result);
  if (result.unauthorized) throw result.unauthorized;
  if (result.aborted) return 130;
  reportGit(outcome.git);
  return result.failed.length || result.conflicts.length ? 1 : 0;
}

export async function cmdClone(ref, dirArg, opts) {
  const target = parseProjectRef(ref);
  parseConcurrency(opts.concurrency);
  const api = await makeApi(opts);
  const project = await fetchProject(api, target.projectId);
  const dirName = dirArg || describeProject(project, target).dirName;
  const dir = path.resolve(dirName);

  const where = await inspectFolder(dir, target.projectId);
  if (where.state === 'clone') {
    throw new UsageError(`${dir} đã là bản clone của project này. Để cập nhật: newzen pull "${dirName}"`);
  }
  if (where.state === 'file') throw new UsageError(`${dir} là một file, không phải thư mục.`);
  if (where.state === 'error') throw new UsageError(`Không mở được ${dir}: ${where.error}`);
  if (where.state === 'other-clone' || where.state === 'occupied') {
    if (!opts.force) {
      throw new UsageError(`Thư mục ${dir} đã có dữ liệu. Chọn thư mục khác (newzen clone <project> <thư-mục>) hoặc thêm --force.`);
    }
    // The default folder name comes from the server: --force must never point it at a folder by itself.
    if (!dirArg) throw new UsageError(`Thư mục ${dir} đã có dữ liệu. Với --force, hãy ghi rõ thư mục: newzen clone ${target.projectId} "<thư-mục>" --force`);
  }

  const code = await cloneProject({ api, target, project, dir, opts });
  if (code !== 130) {
    log.plain(`\n${c.bold('Tiếp theo')}\n  cd "${path.relative(process.cwd(), dir) || '.'}"\n  newzen pull        ${c.dim('# kéo thay đổi mới trên web về')}`);
  }
  return code;
}

export async function cmdPull(dirArg, opts) {
  const dir = path.resolve(dirArg || '.');
  const meta = await readProject(dir);
  if (!meta?.projectId) {
    throw new UsageError(`${dir} không phải thư mục đã clone (thiếu ${META_DIR}/project.json). Dùng: newzen clone <project>`);
  }
  parseConcurrency(opts.concurrency);
  const api = await makeApi(opts);
  return pullProject({ api, dir, meta, opts });
}

export async function cmdUi(opts) {
  const { startUi } = await import('./server.mjs');
  return startUi({ open: !opts['no-open'], port: opts.port, browser: opts.browser, flagToken: opts.token, background: Boolean(opts.background) });
}

const stripQuotes = (text) => text.replace(/^["']+|["']+$/g, '').trim();

/**
 * Interactive mode (`newzen` with no command, or `newzen start`):
 * asks for a project ID, shows what it is, asks where to put it (Enter = suggested folder), clones,
 * then asks for the next ID. An ID whose folder already holds a clone of it is offered a pull instead.
 */
export async function cmdStart(opts) {
  log.plain(`${c.bold(`NewZenSite Clone v${VERSION}`)} ${c.dim('— nhập ID project để tải toàn bộ file về máy')}`);
  const canLogin = Boolean(process.stdin.isTTY && process.stdout.isTTY);
  let api = await makeApi(opts);
  let prompter = null;

  const relogin = async () => {
    if (!canLogin || opts.token || process.env.NEWZEN_TOKEN) return false;
    prompter?.close();
    log.warn('Phiên đăng nhập đã hết hạn, cần đăng nhập lại.');
    await cmdLogin({});
    api = await makeApi(opts);
    prompter = createPrompter();
    return true;
  };

  try {
    const me = await api.me();
    log.ok(`Đăng nhập: ${c.bold(displayName(me) || 'OK')}`);
  } catch (err) {
    if (err?.code !== 'UNAUTHORIZED' || !(await relogin())) throw err;
  }

  let root = defaultCloneRoot(await loadPrefs());
  prompter ??= createPrompter();
  try {
    for (;;) {
      const answer = await prompter.ask(`\n${c.bold('Nhập ID project')} ${c.dim('(hoặc dán URL; Enter để thoát)')}: `);
      if (answer === null || !answer.trim()) break;
      let target;
      try {
        target = parseProjectRef(stripQuotes(answer.trim()));
      } catch (err) {
        log.warn(err.message);
        continue;
      }

      let project;
      let items;
      try {
        project = await fetchProject(api, target.projectId);
        items = await api.listFiles(target.projectId);
      } catch (err) {
        if (err?.code === 'UNAUTHORIZED' && (await relogin())) continue;
        if (err?.code === 'UNAUTHORIZED') throw err;
        // The loop goes on, so the hint about --debug that ends a failed command is not printed here.
        const hint = err?.bodyLogged && !isDebug() ? ` ${BAD_RESPONSE_HINT}` : '';
        log.warn(`Không mở được project ${target.projectId}: ${err.message}${hint}`);
        continue;
      }
      const info = describeProject(project, target);
      log.info(`${c.bold(info.label)} — ${items.length} file`);
      if (!items.length) {
        log.warn('Project này không có file nào để tải.');
        continue;
      }

      const suggested = path.join(root, info.dirName);
      let dir = null;
      let pullInto = null;
      for (;;) {
        const raw = await prompter.ask(`Lưu vào ${c.dim(`[${suggested}]`)}: `);
        if (raw === null) return 0;
        const chosen = raw.trim() ? path.resolve(root, stripQuotes(raw.trim())) : suggested;
        const where = await inspectFolder(chosen, target.projectId);
        if (where.state === 'new' || where.state === 'empty') {
          dir = chosen;
          break;
        }
        if (where.state === 'clone') {
          const yes = await prompter.ask(`Thư mục này đã có bản clone của project. Kéo bản mới nhất về? ${c.dim('[Y/n]')}: `);
          if (yes === null) return 0;
          if (!/^n/i.test(yes.trim())) pullInto = { dir: chosen, meta: where.meta };
          break;
        }
        log.warn(`${chosen} đã có dữ liệu khác. Nhập tên thư mục khác (hoặc đường dẫn đầy đủ).`);
      }
      if (!dir && !pullInto) continue;

      try {
        if (pullInto) await pullProject({ api, dir: pullInto.dir, meta: pullInto.meta, opts, items });
        else {
          const code = await cloneProject({ api, target, project, dir, opts, items });
          if (code !== 130) log.ok(`Xong: ${c.bold(dir)}`);
        }
        root = path.dirname(dir ?? pullInto.dir);
      } catch (err) {
        if (err?.code === 'UNAUTHORIZED' && (await relogin())) continue;
        if (err?.code === 'UNAUTHORIZED') throw err;
        log.error(err?.message || String(err));
      }
    }
  } finally {
    prompter?.close();
  }
  log.plain(c.dim('Tạm biệt!'));
  return 0;
}
