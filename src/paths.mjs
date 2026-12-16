import fsp from 'node:fs/promises';
import path from 'node:path';
import { clean } from './ui.mjs';

const WIN_RESERVED = /^(con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i;
const WIN_INVALID = /[<>:"|?*\u0000-\u001f]/;
/** Control characters, plus bidi overrides that make a name display differently from what it is (all of Bidi_Control). */
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/;
/** Never written from remote data: a planted .git/hooks file would run on the next git command. */
const PROTECTED_SEGMENT = /^(\.git|git~\d+)$/i;

/**
 * An NTFS 8.3 short name such as GIT~1 or NEWZEN~1. Windows resolves these to the long name, so
 * "GIT~1/hooks/x" would land in .git/hooks/x: on Windows any segment of that shape is refused.
 */
export function isShortNameAlias(segment) {
  const match = /^([^.]{1,8})(?:\.([^.]{0,3}))?$/.exec(segment);
  return Boolean(match && /~\d+$/.test(match[1]));
}

/** Windows and macOS file systems ignore case by default, so "Logo.png" and "logo.png" are one file there. */
export const caseInsensitive = (platform = process.platform) => platform === 'win32' || platform === 'darwin';

/** Key under which two paths name the same file on this platform. */
export function foldFor(platform = process.platform) {
  return caseInsensitive(platform) ? (rel) => rel.normalize('NFC').toLowerCase() : (rel) => rel.normalize('NFC');
}

/**
 * Turns a path from the API into a safe relative path ("a/b/c.ts"), or explains why it is refused:
 * absolute paths, "..", .git folders, the project's own .newzen folder, and names Windows cannot store.
 * The rel is NFC, and passing it through here again gives it back unchanged (sync.mjs relies on that).
 */
export function toSafeRelative(remotePath, { platform = process.platform } = {}) {
  if (typeof remotePath !== 'string') return { ok: false, reason: 'đường dẫn rỗng' };
  const unified = remotePath.normalize('NFC').replace(/\\/g, '/');
  // A UNC or device path ("//server/x", "\\?\C:\x") shows only in its leading slashes, so it is checked before they are dropped.
  if (unified.startsWith('//')) return { ok: false, reason: 'đường dẫn tuyệt đối' };
  const isDir = unified.endsWith('/');
  const parts = unified.split('/').filter((segment) => segment !== '' && segment !== '.');
  const rel = parts.join('/');
  // Every other check looks at the result, not the input: "/C:/x" gives the drive path "C:/x", "/ " a blank name.
  if (!rel.trim()) return { ok: false, reason: 'đường dẫn rỗng' };
  if (/^[a-zA-Z]:/.test(rel)) return { ok: false, reason: 'đường dẫn tuyệt đối' };

  for (const segment of parts) {
    if (segment === '..') return { ok: false, reason: 'chứa ".." (trỏ ra ngoài thư mục project)' };
    if (CONTROL.test(segment)) return { ok: false, reason: 'chứa ký tự điều khiển' };
    if (PROTECTED_SEGMENT.test(segment)) return { ok: false, reason: `không ghi vào thư mục ${segment}/ (dành cho git)` };
    if (platform === 'win32') {
      if (WIN_INVALID.test(segment)) return { ok: false, reason: `"${segment}" có ký tự Windows không cho phép` };
      if (WIN_RESERVED.test(segment)) return { ok: false, reason: `"${segment}" là tên dành riêng của Windows` };
      if (/[. ]$/.test(segment)) return { ok: false, reason: `"${segment}" kết thúc bằng dấu chấm hoặc khoảng trắng` };
      if (isShortNameAlias(segment)) return { ok: false, reason: `"${segment}" trông như tên rút gọn 8.3 của Windows` };
    }
  }
  if (parts[0].toLowerCase() === '.newzen') return { ok: false, reason: 'trùng thư mục .newzen/ của công cụ' };
  return { ok: true, rel, isDir };
}

/** Absolute path of `rel` under `root`; throws if it would land outside `root`. */
export function resolveInside(root, rel) {
  const base = path.resolve(root);
  const abs = path.resolve(base, ...String(rel).split('/'));
  const back = path.relative(base, abs);
  if (!back || back === '..' || back.startsWith(`..${path.sep}`) || path.isAbsolute(back)) {
    throw new Error(`Đường dẫn "${rel}" nằm ngoài thư mục đích`);
  }
  return abs;
}

/**
 * Containment check that follows the file system, not just the text of the path: the deepest
 * existing folder on the way to `abs` must really be inside `root` (a junction or symlink that
 * points elsewhere is refused), and must not be inside .git or the tool's own .newzen folder
 * (which an 8.3 alias could otherwise reach). Returns an async (abs) => void that throws.
 */
export async function containment(root) {
  const realRoot = await fsp.realpath(path.resolve(root));
  const inside = (real) => {
    const back = path.relative(realRoot, real);
    if (back === '') return [];
    if (back === '..' || back.startsWith(`..${path.sep}`) || path.isAbsolute(back)) return null;
    return back.split(path.sep);
  };
  return async (abs) => {
    let probe = path.dirname(path.resolve(abs));
    for (;;) {
      let real;
      try {
        real = await fsp.realpath(probe);
      } catch (err) {
        if (err.code !== 'ENOENT' && err.code !== 'ENOTDIR') throw err;
        const parent = path.dirname(probe);
        if (parent === probe) return;
        probe = parent;
        continue;
      }
      const parts = inside(real);
      if (!parts) throw new Error('đường dẫn đi qua một liên kết (junction/symlink) trỏ ra ngoài thư mục project');
      if (parts.some((part) => part.toLowerCase() === '.git') || parts[0]?.toLowerCase() === '.newzen') {
        throw new Error('đường dẫn trỏ vào thư mục .git/ hoặc .newzen/');
      }
      return;
    }
  };
}

/**
 * Glob → RegExp, matched case-insensitively against "a/b/c.ext":
 *   "*.png"      any .png at any depth
 *   "public"     the public folder (and everything in it), at any depth
 *   "pages/**"   everything under top-level pages/
 *   "/robots.txt" a leading "/" anchors the pattern at the project root
 *   "?"          one character, "*" anything but "/", "**" anything
 * The glob is NFC-normalized like every rel it is matched against, so "ả" typed as a + U+0309 still matches.
 */
export function globToRegExp(glob) {
  let g = String(glob).normalize('NFC').trim().replace(/\\/g, '/').replace(/^\.\//, '');
  const rooted = g.startsWith('/');
  g = g.replace(/^\/+/, '');
  if (g.endsWith('/')) g += '**';
  let re = '';
  for (let i = 0; i < g.length; i += 1) {
    const ch = g[i];
    if (ch === '*') {
      if (g[i + 1] === '*') {
        if (g[i + 2] === '/') {
          re += '(?:.*/)?';
          i += 2;
        } else {
          re += '.*';
          i += 1;
        }
      } else {
        re += '[^/]*';
      }
    } else if (ch === '?') {
      re += '[^/]';
    } else {
      re += ch.replace(/[\\^$+.()|{}[\]]/g, '\\$&');
    }
  }
  const anchored = rooted || g.includes('/') ? `^${re}` : `(?:^|/)${re}`;
  return new RegExp(`${anchored}(?:/.*)?$`, 'i');
}

/** (rel) => boolean for --include / --exclude, or null when neither is given. */
export function makeFilter(include = [], exclude = []) {
  const inc = (include ?? []).filter(Boolean).map(globToRegExp);
  const exc = (exclude ?? []).filter(Boolean).map(globToRegExp);
  if (!inc.length && !exc.length) return null;
  return (rel) => (inc.length === 0 || inc.some((re) => re.test(rel))) && !exc.some((re) => re.test(rel));
}

/**
 * Splits the API listing into files to download and folders to create, and drops what cannot be
 * written safely: unsafe paths, two names that differ only in case (on Windows/macOS) or only in
 * Unicode normalization (NFC/NFD, everywhere), and a file whose name is also used by a folder.
 */
export function planEntries(items, { filter = null, platform = process.platform } = {}) {
  const fold = foldFor(platform);
  const files = [];
  const dirs = new Set();
  const skipped = [];
  const byKey = new Map();
  /** A remote path as spelled, before NFC: two spellings of one rel are an NFC/NFD twin, one spelling is a repeated entry. */
  const spelling = (raw) => raw.replace(/\\/g, '/').split('/').filter((segment) => segment !== '' && segment !== '.').join('/');

  for (const item of Array.isArray(items) ? items : []) {
    const raw = item?.path;
    const safe = toSafeRelative(raw, { platform });
    if (!safe.ok) {
      skipped.push({ path: clean(raw ?? ''), reason: safe.reason });
      continue;
    }
    if (filter && !filter(safe.rel)) continue;
    if (safe.isDir) {
      dirs.add(safe.rel);
      continue;
    }
    const key = fold(safe.rel);
    const existing = byKey.get(key);
    if (existing) {
      if (existing.rel !== safe.rel) skipped.push({ path: clean(raw), reason: `trùng tên với "${existing.rel}" (chỉ khác hoa/thường)` });
      else if (spelling(existing.item.path) !== spelling(raw)) {
        skipped.push({ path: clean(raw), reason: `trùng tên với "${existing.rel}" (chỉ khác dạng Unicode NFC/NFD)` });
      }
      continue;
    }
    const entry = { rel: safe.rel, item };
    byKey.set(key, entry);
    files.push(entry);
  }

  const folderKeys = new Set();
  const addFolders = (rel, includeSelf) => {
    const parts = rel.split('/');
    const end = includeSelf ? parts.length : parts.length - 1;
    for (let i = 1; i <= end; i += 1) folderKeys.add(fold(parts.slice(0, i).join('/')));
  };
  for (const f of files) addFolders(f.rel, false);
  for (const d of dirs) addFolders(d, true);

  const kept = files.filter((f) => {
    if (!folderKeys.has(fold(f.rel))) return true;
    skipped.push({ path: clean(f.item.path), reason: 'trùng tên với một thư mục' });
    return false;
  });

  return { files: kept, dirs: [...dirs].sort(), skipped };
}

/** A folder name made from a project name/slug, or null if nothing usable is left. */
export function safeDirName(name) {
  if (typeof name !== 'string' && typeof name !== 'number') return null;
  const cleaned = String(name)
    .normalize('NFC')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-')
    .trim()
    .replace(/^\.+/, '')
    .replace(/[. ]+$/, '')
    .slice(0, 80)
    .trim();
  if (!cleaned || WIN_RESERVED.test(cleaned)) return null;
  return cleaned;
}
