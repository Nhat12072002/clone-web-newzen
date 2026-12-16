// Edge cases for src/paths.mjs: every path that comes from the web must turn into a safe relative path
// (or be refused with a reason), plus the --include/--exclude globs, the download plan and the
// file-system containment guard (links, .git/, .newzen/, 8.3 short names).
// Pure path logic and temp folders only: nothing here reads settings(), NEWZEN_HOME or the network.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  toSafeRelative,
  isShortNameAlias,
  resolveInside,
  containment,
  globToRegExp,
  makeFilter,
  planEntries,
} from '../src/paths.mjs';
import { clean } from '../src/ui.mjs';
import { tmpDir } from './helpers/util.mjs';

const WIN = { platform: 'win32' };
const NIX = { platform: 'linux' };
const PLATFORMS = ['win32', 'linux', 'darwin'];

/** C0/C1 controls and Unicode's Bidi_Control set, written independently of the regex under test. */
const CONTROL_OR_BIDI = /[\p{Cc}\p{Bidi_Control}]/u;
/** ARABIC LETTER MARK: the one Bidi_Control character outside U+200E..U+2069, so the easiest one to leave out. */
const ALM = '\u061c';

const show = (value) => JSON.stringify(value);
const hex = (cp) => `U+${cp.toString(16).toUpperCase().padStart(4, '0')}`;

// ---- toSafeRelative: characters ----

test('toSafeRelative: every C0/C1 control and bidi control is refused, and nothing else is', () => {
  // "_" and "z": no drive letter ("a:b" is refused as absolute), no 8.3 shape ("_~1"), no trailing dot.
  const probe = (ch) => `_${ch}z`;
  // Linux applies only the platform-independent rules: sweep the whole BMP.
  const wrongLinux = [];
  for (let cp = 0; cp <= 0xffff; cp += 1) {
    const ch = String.fromCharCode(cp);
    if (ch === '/' || ch === '\\') continue; // separators split the name
    const r = toSafeRelative(probe(ch), NIX);
    const expectRefused = CONTROL_OR_BIDI.test(ch);
    if (r.ok === expectRefused || (!r.ok && !/điều khiển/.test(r.reason))) wrongLinux.push(hex(cp));
  }
  assert.deepEqual(wrongLinux.slice(0, 20), [], 'linux: wrongly accepted or refused');

  // Windows adds <>:"|?* on top of the controls. Sweep Latin, C1 and the general punctuation block.
  const wrongWin = [];
  for (const [from, to] of [
    [0x0000, 0x02ff],
    [0x2000, 0x206f],
  ]) {
    for (let cp = from; cp <= to; cp += 1) {
      const ch = String.fromCharCode(cp);
      if (ch === '/' || ch === '\\') continue;
      const r = toSafeRelative(probe(ch), WIN);
      const expected = CONTROL_OR_BIDI.test(ch) ? /điều khiển/ : '<>:"|?*'.includes(ch) ? /Windows không cho phép/ : null;
      if (expected ? r.ok || !expected.test(r.reason) : !r.ok) wrongWin.push(hex(cp));
    }
  }
  assert.deepEqual(wrongWin.slice(0, 20), [], 'win32: wrongly accepted or refused');
});

test('toSafeRelative: terminal escapes and Trojan-source names are refused on every platform, in any segment', () => {
  const nasty = [
    'invoice\u202efdp.exe', // RLO: displayed as "invoiceexe.pdf"
    'docs/\u001b[2J\u001b[Hfake.txt', // ESC sequences that clear the terminal
    'a/\u009b31mred.txt', // C1 CSI, the 8-bit form of ESC [
    'x\u0085y.txt', // NEL, a C1 line break
    'two\r\nlines.txt',
    'nul\u0000byte.txt',
    'del\u007f.txt',
    'pages\u2066/index.html', // LRI in a folder name
    'dir/\u200fname.txt', // RLM
    'bell\u0007/', // a folder marker
  ];
  for (const raw of nasty) {
    for (const platform of PLATFORMS) {
      const r = toSafeRelative(raw, { platform });
      assert.equal(r.ok, false, `${platform}: ${show(raw)}`);
      assert.match(r.reason, /điều khiển/, `${platform}: ${show(raw)}`);
    }
  }
});

test('toSafeRelative: U+061C ARABIC LETTER MARK is refused like the other bidi controls, in any segment', () => {
  for (const platform of PLATFORMS) {
    for (const raw of [`report${ALM}2024.pdf`, `docs${ALM}/a.txt`, `a/${ALM}`, `${ALM}/`]) {
      const r = toSafeRelative(raw, { platform });
      assert.equal(r.ok, false, `${platform}: ${show(raw)}`);
      assert.match(r.reason, /điều khiển/, `${platform}: ${show(raw)}`);
    }
  }
});

// ---- toSafeRelative: traversal, separators, absolute paths ----

test('toSafeRelative: ".." is refused as a whole segment anywhere, with either slash; names that only contain dots are kept', () => {
  for (const raw of ['..', '../', '../x', 'a/..', 'a/../', 'a/b/../c', './../x', '..\\..\\Windows\\win.ini', 'a\\..\\..\\b', 'a/..\\b']) {
    for (const platform of PLATFORMS) {
      const r = toSafeRelative(raw, { platform });
      assert.equal(r.ok, false, `${platform}: ${show(raw)}`);
      assert.match(r.reason, /"\.\."/, `${platform}: ${show(raw)}`);
    }
  }
  // Never URL-decoded, so "%2e%2e" is a literal name. "..foo" is not "..": it stays inside the root.
  const root = path.join(os.tmpdir(), 'nz-dots-root');
  for (const raw of ['..foo', 'a/..b/c', '%2e%2e/x', '.%2e/x']) {
    for (const platform of PLATFORMS) {
      assert.deepEqual(toSafeRelative(raw, { platform }), { ok: true, rel: raw, isDir: false }, `${platform}: ${raw}`);
    }
    assert.doesNotThrow(() => resolveInside(root, raw), raw);
  }
  // "..." and "foo.." are ordinary names on Linux/macOS; Windows strips trailing dots, so win32 refuses them.
  for (const raw of ['...', 'foo..', '.../x']) {
    assert.equal(toSafeRelative(raw, NIX).ok, true, raw);
    assert.match(toSafeRelative(raw, WIN).reason, /dấu chấm/, raw);
  }
});

test('toSafeRelative: "." segments and runs of separators collapse; a path of only separators is empty', () => {
  for (const platform of PLATFORMS) {
    const o = { platform };
    assert.deepEqual(toSafeRelative('./a/./b.txt', o), { ok: true, rel: 'a/b.txt', isDir: false });
    assert.deepEqual(toSafeRelative('a//b///c', o), { ok: true, rel: 'a/b/c', isDir: false });
    assert.deepEqual(toSafeRelative('a\\\\b\\/c', o), { ok: true, rel: 'a/b/c', isDir: false });
    assert.deepEqual(toSafeRelative('assets\\img\\', o), { ok: true, rel: 'assets/img', isDir: true });
    assert.deepEqual(toSafeRelative('assets/img/./', o), { ok: true, rel: 'assets/img', isDir: true });
    for (const empty of ['.', './', '/', '\\', './/./', '/./.']) {
      assert.match(toSafeRelative(empty, o).reason ?? '', /rỗng/, `${platform}: ${show(empty)}`);
    }
  }
});

test('toSafeRelative: drive-relative, \\\\?\\ and \\\\.\\ device paths are refused as absolute on every platform', () => {
  const absolute = [
    'C:x', // drive-relative: the current folder of drive C:
    'c:',
    'z:/',
    'D:..\\secret',
    '\\\\?\\C:\\Windows\\win.ini',
    '//?/C:/x',
    '\\\\?\\UNC\\server\\share\\x',
    '\\\\.\\PhysicalDrive0',
    '\\\\.\\pipe\\x',
  ];
  for (const raw of absolute) {
    for (const platform of PLATFORMS) {
      assert.match(toSafeRelative(raw, { platform }).reason ?? '', /tuyệt đối/, `${platform}: ${show(raw)}`);
    }
  }
  // A single leading backslash is the same as a single leading slash: relativized, never outside the root.
  const r = toSafeRelative('\\Windows\\System32\\drivers\\etc\\hosts', WIN);
  assert.deepEqual(r, { ok: true, rel: 'Windows/System32/drivers/etc/hosts', isDir: false });
  const root = path.join(os.tmpdir(), 'nz-abs-root');
  assert.ok(resolveInside(root, r.rel).startsWith(path.resolve(root) + path.sep));
});

// ---- toSafeRelative: Windows names ----

const DEVICES = ['CON', 'PRN', 'AUX', 'NUL', 'CONIN$', 'CONOUT$'];
for (const digit of '0123456789\u00b9\u00b2\u00b3') DEVICES.push(`COM${digit}`, `LPT${digit}`);

test('toSafeRelative win32: every reserved device name is refused in any segment, any case, with any extension', () => {
  for (const name of DEVICES) {
    for (const raw of [name, name.toLowerCase(), `${name}.txt`, `${name.toLowerCase()}.tar.gz`, `pages/${name}/index.html`, `${name}/`]) {
      assert.match(toSafeRelative(raw, WIN).reason ?? '', /dành riêng/, raw);
      assert.equal(toSafeRelative(raw, NIX).ok, true, `${raw} is an ordinary name on Linux`);
    }
  }
  for (const raw of ['console.log', 'con_', 'xcon', 'com10', 'COM', 'lpt', 'CONIN', 'auxiliary.txt', 'nul-file', 'prn2.txt', 'lpt1-a.txt', 'a.con']) {
    assert.equal(toSafeRelative(raw, WIN).ok, true, raw);
  }
});

test('toSafeRelative win32: a trailing dot or space is refused in folder segments too; leading ones are fine', () => {
  for (const raw of ['dir./x.txt', 'dir /x.txt', 'a/b. /c.txt', 'file...', 'name. ', '.git./hooks/pre-commit', '.git /config', '.newzen./x']) {
    assert.match(toSafeRelative(raw, WIN).reason ?? '', /dấu chấm hoặc khoảng trắng/, show(raw));
    assert.equal(toSafeRelative(raw, NIX).ok, true, `${show(raw)} is an ordinary name on Linux`);
  }
  for (const raw of ['.env', '.well-known/security.txt', ' leading.txt', 'a/ b/c', '.htaccess']) {
    assert.equal(toSafeRelative(raw, WIN).ok, true, show(raw));
  }
});

test('toSafeRelative win32: NTFS stream names and stray drive colons are refused; Linux keeps them as plain names', () => {
  for (const raw of ['index.html::$DATA', 'logo.png:hidden', '.git::$INDEX_ALLOCATION/hooks/pre-commit', 'x/C:/y', 'a/C:b']) {
    assert.match(toSafeRelative(raw, WIN).reason ?? '', /Windows không cho phép/, raw);
    assert.equal(toSafeRelative(raw, NIX).ok, true, raw);
  }
});

// ---- toSafeRelative: .git and .newzen ----

test('toSafeRelative: the .git rule does not catch look-alikes (.github, .gitignore, .gitkeep, my.git, .git2, git)', () => {
  for (const raw of ['.github/workflows/ci.yml', '.gitignore', 'a/.gitkeep', '.gitattributes', 'my.git/x', '.git2/x', 'git/x', 'legit/x']) {
    for (const platform of PLATFORMS) {
      assert.deepEqual(toSafeRelative(raw, { platform }), { ok: true, rel: raw, isDir: false }, `${platform}: ${raw}`);
    }
  }
});

test('toSafeRelative: a leading "./", "/" or "\\" does not get around the .git and root .newzen rules', () => {
  const git = ['/.git/config', './.git/hooks/pre-commit', '\\.git\\hooks\\post-checkout', './/.git/x', 'a/./.git/x', 'GIT~12/x', '.git/', '.git'];
  const meta = ['/.newzen/manifest.json', './.newzen/x', '\\.NewZen\\x', '.newzen', '.newzen/', './/.newzen'];
  for (const platform of PLATFORMS) {
    for (const raw of git) assert.match(toSafeRelative(raw, { platform }).reason ?? '', /dành cho git/, `${platform}: ${raw}`);
    for (const raw of meta) assert.match(toSafeRelative(raw, { platform }).reason ?? '', /\.newzen\//, `${platform}: ${raw}`);
  }
});

// ---- isShortNameAlias ----

test('isShortNameAlias: 8.3 shapes are aliases; long names and names without "~<digits>" in the base are not', () => {
  for (const name of ['GIT~1', 'git~1', 'NEWZEN~1', 'GI2837~1', 'file~1.txt', 'FILE~12.TX', 'PROGRA~1', 'NEWZE~10', 'A~1.B']) {
    assert.equal(isShortNameAlias(name), true, name);
  }
  const notAliases = [
    'index.html',
    'README.md',
    '.git',
    '.newzen',
    'git',
    'my~file.txt',
    'backup~',
    'a~1b',
    'x~a',
    'file~1.html', // a 4-letter extension cannot be 8.3
    'NEWZEN~12', // a 9-character base cannot be 8.3
    'TOOLONGNAME~1',
    'a.b~1', // the tilde is in the extension
    'a.b.c~1',
    '~$report.docx',
    'Program Files',
  ];
  for (const name of notAliases) assert.equal(isShortNameAlias(name), false, name);
});

test('toSafeRelative: 8.3-looking segments are refused on win32 only; git~N is refused everywhere', () => {
  for (const raw of ['NEWZEN~1/manifest.json', 'newzen~1/', 'GI2837~1/hooks/pre-commit', 'assets/IMAGES~1/logo.png', 'file~1.txt']) {
    assert.match(toSafeRelative(raw, WIN).reason ?? '', /8\.3/, raw);
    for (const platform of ['linux', 'darwin']) {
      const r = toSafeRelative(raw, { platform });
      assert.equal(r.ok, true, `${platform}: ${raw}`);
      assert.equal(r.rel, raw.replace(/\/$/, ''));
    }
  }
  for (const platform of PLATFORMS) assert.match(toSafeRelative('GIT~1/hooks/x', { platform }).reason, /dành cho git/, platform);
  assert.equal(toSafeRelative('file~1.html', WIN).ok, true, 'cannot be an 8.3 name, so it is kept');
});

// ---- toSafeRelative: properties over many hostile inputs ----

/** Small seeded PRNG (mulberry32): the same inputs on every run and every machine. */
function prng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let x = Math.imul(s ^ (s >>> 15), 1 | s);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

const SAFE_SEGMENTS = ['a', 'Index.html', 'x.png', 'caf\u00e9', 'cafe\u0301', 'Hi\u0300nh \u1ea3nh', '..foo', ' bar', '%2e%2e', '~', 'ok~1.html', 'a.b.c', 'Trang-Chủ'];
const HOSTILE_SEGMENTS = [
  '..', '.', '', ' ', '...', 'foo.', 'foo ', '.git', '.GIT', '.Git', 'git~1', 'GIT~12', 'GI2837~1', 'NEWZEN~1', '.newzen', '.NewZen',
  'con', 'AUX.txt', 'com1', 'LPT\u00b9', 'CONIN$', 'a:b', 'C:', 'c:', '?', '*', '<x>', '"q"', 'p|q', 'x\u0000', '\u0007', 'x\u007f',
  '\u0085', 'rlo\u202e', '\u2066x', '\u200f', 'file~1.txt', 'a\\b',
];
const PREFIXES = ['', '', '', '/', '//', './', '\\', '\\\\', './/', '\\\\?\\', 'C:', 'c:\\'];
const SEPARATORS = ['/', '/', '\\', '//', '/./'];
const SUFFIXES = ['', '', '/', '\\'];
const WIN_DEVICE_BASES = new Set(DEVICES);

test('toSafeRelative: 3000 seeded hostile paths never produce an unsafe rel on any platform', () => {
  const rand = prng(0x5eed);
  const pick = (list) => list[Math.floor(rand() * list.length)];
  const root = path.join(os.tmpdir(), 'nz-fuzz-root');
  const violations = [];
  const accepted = { win32: 0, linux: 0, darwin: 0 };
  const refusedCount = { win32: 0, linux: 0, darwin: 0 };
  const flag = (platform, raw, r, what) => violations.push(`${platform} ${show(raw)} -> ${show(r)}: ${what}`);

  for (let i = 0; i < 3000; i += 1) {
    const count = 1 + Math.floor(rand() * 4);
    let raw = pick(PREFIXES);
    for (let k = 0; k < count; k += 1) raw += (k ? pick(SEPARATORS) : '') + pick(rand() < 0.35 ? HOSTILE_SEGMENTS : SAFE_SEGMENTS);
    raw += pick(SUFFIXES);

    for (const platform of PLATFORMS) {
      const r = toSafeRelative(raw, { platform });
      if (!r.ok) {
        refusedCount[platform] += 1;
        if (typeof r.reason !== 'string' || !r.reason) flag(platform, raw, r, 'refused without a reason');
        continue;
      }
      accepted[platform] += 1;
      const segments = r.rel.split('/');
      if (r.rel !== r.rel.normalize('NFC')) flag(platform, raw, r, 'not NFC');
      if (r.rel.includes('\\')) flag(platform, raw, r, 'backslash left');
      if (segments.some((s) => s === '' || s === '.' || s === '..')) flag(platform, raw, r, 'empty, "." or ".." segment');
      if (CONTROL_OR_BIDI.test(r.rel)) flag(platform, raw, r, 'control character');
      if (segments.some((s) => /^(\.git|git~\d+)$/i.test(s))) flag(platform, raw, r, '.git segment');
      if (segments[0].toLowerCase() === '.newzen') flag(platform, raw, r, 'root .newzen');
      if (r.isDir !== raw.replace(/\\/g, '/').endsWith('/')) flag(platform, raw, r, 'isDir does not match the trailing slash');
      if (platform === 'win32') {
        for (const s of segments) {
          if (/[<>:"|?*]/.test(s)) flag(platform, raw, r, `"${s}" has a character Windows refuses`);
          if (/[. ]$/.test(s)) flag(platform, raw, r, `"${s}" ends in a dot or space`);
          if (WIN_DEVICE_BASES.has(s.split('.')[0].toUpperCase())) flag(platform, raw, r, `"${s}" is a device name`);
          if (isShortNameAlias(s)) flag(platform, raw, r, `"${s}" looks like an 8.3 name`);
        }
      }
      if (platform === process.platform) {
        try {
          const back = path.relative(path.resolve(root), resolveInside(root, r.rel));
          if (!back || back === '..' || back.startsWith(`..${path.sep}`) || path.isAbsolute(back)) flag(platform, raw, r, 'resolves outside root');
        } catch (err) {
          flag(platform, raw, r, `resolveInside threw: ${err.message}`);
        }
      }
      // Re-validating a rel must give it back unchanged: sync.mjs drops manifest keys that do not.
      const again = toSafeRelative(r.rel, { platform });
      if (!again.ok || again.rel !== r.rel || again.isDir) flag(platform, raw, r, `re-validates to ${show(again)}`);
    }
  }
  assert.deepEqual(violations.slice(0, 10), []);
  for (const platform of PLATFORMS) {
    assert.ok(accepted[platform] >= 300, `${platform}: only ${accepted[platform]} accepted, the fuzz is too narrow`);
    assert.ok(refusedCount[platform] >= 300, `${platform}: only ${refusedCount[platform]} refused, the fuzz is too tame`);
  }
});

test('toSafeRelative: an accepted rel is accepted again, unchanged (sync.mjs loadPrevious relies on this)', () => {
  // The checks see what is left once leading "/" and "./" are gone (and the name is NFC), not the raw text.
  const absolute = ['/C:/notes.txt', './C:/x', '\\c:\\x', '/D:', '/\u212a:/x' /* KELVIN SIGN: NFC turns it into "K" */];
  const blank = ['/ ', './ /', '/\u00a0', '/\u3000/', '\\\ufeff'];
  // Accepted, and given back unchanged: blanks between other segments, NFC-only changes ("a<" + U+0338 is "a≮").
  const kept = [' /x', 'a/ /b', '/\u00a0x', 'cafe\u0301/\u212a.txt', 'a<\u0338b'];
  for (const platform of PLATFORMS) {
    for (const raw of absolute) assert.match(toSafeRelative(raw, { platform }).reason ?? '', /tuyệt đối/, `${platform}: ${show(raw)}`);
    for (const raw of blank) assert.match(toSafeRelative(raw, { platform }).reason ?? '', /rỗng/, `${platform}: ${show(raw)}`);
    for (const raw of [...absolute, ...blank, ...kept]) {
      const first = toSafeRelative(raw, { platform });
      if (!first.ok) continue; // refusing it outright is consistent too
      const again = toSafeRelative(first.rel, { platform });
      assert.deepEqual(again, { ok: true, rel: first.rel, isDir: false }, `${platform}: ${show(raw)}`);
    }
  }
  assert.deepEqual(toSafeRelative('cafe\u0301/\u212a.txt', NIX), { ok: true, rel: 'caf\u00e9/K.txt', isDir: false });
  assert.deepEqual(toSafeRelative('a<\u0338b', WIN), { ok: true, rel: 'a\u226eb', isDir: false }, 'checked as written: no "<" is left');
});

// ---- globToRegExp / makeFilter ----

const matches = (glob, rel) => globToRegExp(glob).test(rel);

test('globToRegExp: a leading "/" anchors at the project root; a slash-free pattern without it matches at any depth', () => {
  assert.ok(matches('/robots.txt', 'robots.txt'));
  assert.ok(!matches('/robots.txt', 'public/robots.txt'));
  assert.ok(matches('robots.txt', 'public/robots.txt'));
  assert.ok(matches('//robots.txt', 'robots.txt'), 'several leading slashes anchor the same way');
  assert.ok(!matches('//robots.txt', 'a/robots.txt'));

  assert.ok(matches('/public', 'public'));
  assert.ok(matches('/public', 'public/css/app.css'));
  assert.ok(!matches('/public', 'theme/public/app.css'));
  assert.ok(!matches('/public', 'publicity.txt'));

  assert.ok(matches('/*.html', 'index.html'));
  assert.ok(!matches('/*.html', 'pages/about.html'));
  assert.ok(matches('*.html', 'pages/about.html'));
});

test('globToRegExp: "**" spans any number of folders (none included); "*" and "?" never cross a "/"', () => {
  assert.ok(matches('**/*.map', 'a.map'));
  assert.ok(matches('**/*.map', 'x/y/z/a.js.map'));
  assert.ok(!matches('**/*.map', 'a.mapx'));

  assert.ok(matches('assets/**/logo.png', 'assets/logo.png'));
  assert.ok(matches('assets/**/logo.png', 'assets/a/b/logo.png'));
  assert.ok(!matches('assets/**/logo.png', 'other/assets/logo.png'), 'a pattern with a "/" is anchored at the root');
  assert.ok(!matches('assets/**/logo.png', 'assets/a/xlogo.png'));

  assert.ok(matches('**/node_modules', 'node_modules'));
  assert.ok(matches('**/node_modules', 'a/node_modules/x/y.js'));
  assert.ok(!matches('**/node_modules', 'a/xnode_modules'));

  assert.ok(matches('src/**/test/*.js', 'src/test/a.js'));
  assert.ok(matches('src/**/test/*.js', 'src/a/b/test/a.js'));
  assert.ok(!matches('src/**/test/*.js', 'src/test/x/a.js'));

  assert.ok(matches('src/**.js', 'src/a/b/c.js'), '"**" inside a name still crosses folders');
  assert.ok(!matches('src/*.js', 'src/a/b/c.js'));

  assert.ok(matches('pages/*.html', 'pages/a.html'));
  assert.ok(!matches('pages/*.html', 'pages/sub/a.html'));
  assert.ok(!matches('pages/?.html', 'pages//.html'));
  for (const rel of ['a', 'a/b/c.txt', '.hidden/x']) assert.ok(matches('**', rel), rel);
});

test('globToRegExp: regex metacharacters are literal; "./", backslashes and surrounding spaces are normalized', () => {
  assert.ok(matches('file(1).txt', 'file(1).txt'));
  assert.ok(!matches('file(1).txt', 'file1.txt'));
  assert.ok(matches('[draft].md', '[draft].md'));
  assert.ok(!matches('[draft].md', 'd.md'));
  assert.ok(!matches('a+b.txt', 'aab.txt'));
  assert.ok(!matches('a.b', 'aXb'));
  assert.ok(!matches('{a,b}.js', 'a.js'));
  assert.ok(!matches('a|b', 'a'));
  assert.ok(matches('$x^.js', 'lib/$x^.js'));

  assert.ok(matches('./pages/**', 'pages/a.html'));
  assert.ok(!matches('./pages/**', 'x/pages/a.html'));
  assert.ok(matches('pages\\*.html', 'pages/a.html'));
  assert.ok(!matches('pages\\*.html', 'pages/sub/a.html'));
  assert.ok(matches('  *.png  ', 'img/x.png'));
  assert.ok(matches('README.MD', 'docs/readme.md'), 'matched case-insensitively');
});

test('makeFilter: includes are OR-ed, an exclude always wins, rooted and folder patterns mix', () => {
  const keep = makeFilter(['/pages', '*.css'], ['pages/drafts/', '**/*.bak']);
  const expected = {
    'pages/index.html': true,
    'pages/blog/post.html': true,
    'theme/main.css': true,
    'pages/drafts/x.html': false, // excluded folder inside an included one
    'pages/old.bak': false,
    'theme/old.css.bak': false,
    'x/pages/a.html': false, // "/pages" is the top-level folder only
    'index.html': false,
  };
  for (const [rel, want] of Object.entries(expected)) assert.equal(keep(rel), want, rel);

  const onlyJs = makeFilter(['', null, '*.js'], ['']);
  assert.equal(onlyJs('lib/a.js'), true);
  assert.equal(onlyJs('lib/a.css'), false);
  const noVideo = makeFilter(undefined, ['*.mp4']);
  assert.equal(noVideo('media/intro.MP4'), false);
  assert.equal(noVideo('media/intro.png'), true);
  assert.equal(makeFilter(null, null), null);
});

test('globToRegExp: a glob typed in NFD (e.g. pasted from macOS Finder) matches the NFC names toSafeRelative produces', () => {
  const rel = toSafeRelative('Hi\u0300nh a\u0309nh/logo.png', NIX).rel; // NFD in, NFC out
  assert.equal(rel, 'H\u00ecnh \u1ea3nh/logo.png');
  assert.equal(makeFilter(['Hi\u0300nh a\u0309nh/**'], [])(rel), true);
  assert.equal(makeFilter([], ['*a\u0309nh'])(rel), false, 'an NFD exclude applies too');
  assert.ok(matches('/Hi\u0300nh ?nh/logo.png', rel), '"?" is one character of the NFC name, "\u1ea3" included');
  assert.ok(matches('H\u00ecnh \u1ea3nh/**', rel), 'an NFC glob still matches');
});

// ---- planEntries ----

const entries = (...paths) => paths.map((p) => ({ path: p }));
const rels = (plan) => plan.files.map((f) => f.rel);

test('planEntries: unsafe and malformed entries land in skipped with a reason, their path escaped for the terminal', () => {
  const plan = planEntries(
    [
      { path: 'evil\u202egnp.exe' },
      { path: `evil${ALM}2.exe` },
      { path: '\u001b[2Jx' },
      { path: '../../etc/passwd' },
      { path: '.git/hooks/pre-commit' },
      { path: 'GIT~1/config' },
      { path: '.newzen/manifest.json' },
      { path: 'ok.txt' },
      null,
      { path: 42 },
      {},
    ],
    NIX,
  );
  assert.deepEqual(rels(plan), ['ok.txt']);
  assert.equal(plan.skipped.length, 10);
  for (const s of plan.skipped) {
    assert.equal(typeof s.reason, 'string');
    assert.ok(s.reason.length > 0);
    assert.ok(!CONTROL_OR_BIDI.test(s.path), `raw control character in ${show(s.path)}`);
  }
  const paths = plan.skipped.map((s) => s.path);
  assert.ok(paths.includes('evil\\u202egnp.exe'), show(paths));
  assert.ok(paths.includes('evil\\u061c2.exe'), show(paths));
  assert.ok(paths.includes('\\u001b[2Jx'), show(paths));
  assert.ok(paths.includes('42'));
  assert.equal(paths.filter((p) => p === '').length, 2, 'null and {} are reported with an empty path');

  for (const notAList of [null, undefined, 'x', { path: 'x' }]) {
    assert.deepEqual(planEntries(notAList, NIX), { files: [], dirs: [], skipped: [] });
  }
});

test('clean (shows the skipped paths): escapes exactly the C0/C1 controls and the Bidi_Control characters, U+061C included', () => {
  const wrong = [];
  for (let cp = 0; cp <= 0xffff; cp += 1) {
    const ch = String.fromCharCode(cp);
    const expected = CONTROL_OR_BIDI.test(ch) ? `\\u${cp.toString(16).padStart(4, '0')}` : ch;
    if (clean(`a${ch}b`) !== `a${expected}b`) wrong.push(hex(cp));
  }
  assert.deepEqual(wrong.slice(0, 20), [], 'wrongly escaped or left as is');
  assert.equal(clean(`report${ALM}2024.pdf`), 'report\\u061c2024.pdf');
});

test('planEntries win32: names Windows cannot hold are skipped there and kept on Linux', () => {
  const list = entries('con/', 'pages/aux.js', 'NEWZEN~1/x', 'trail./x', 'notes/draft:v2.txt', 'ok/index.html');
  const win = planEntries(list, WIN);
  assert.deepEqual(rels(win), ['ok/index.html']);
  assert.deepEqual(win.dirs, []);
  assert.deepEqual(win.skipped.map((s) => s.path).sort(), ['NEWZEN~1/x', 'con/', 'notes/draft:v2.txt', 'pages/aux.js', 'trail./x']);
  const nix = planEntries(list, NIX);
  assert.deepEqual(rels(nix).sort(), ['NEWZEN~1/x', 'notes/draft:v2.txt', 'ok/index.html', 'pages/aux.js', 'trail./x']);
  assert.deepEqual(nix.dirs, ['con']);
  assert.deepEqual(nix.skipped, []);
});

test('planEntries: case-only duplicates are dropped on win32 and darwin, kept on linux; the reason names the kept copy', () => {
  const list = entries('Assets/Logo.png', 'assets/logo.PNG', 'ASSETS/other.png', 'Trang-Chủ.html', 'trang-chủ.html', 'CAF\u00c9.TXT', 'cafe\u0301.txt');
  for (const platform of ['win32', 'darwin']) {
    const plan = planEntries(list, { platform });
    assert.deepEqual(rels(plan), ['Assets/Logo.png', 'ASSETS/other.png', 'Trang-Chủ.html', 'CAF\u00c9.TXT'], platform);
    const reasons = Object.fromEntries(plan.skipped.map((s) => [s.path, s.reason]));
    assert.match(reasons['assets/logo.PNG'], /"Assets\/Logo\.png".*hoa\/thường/, platform);
    assert.match(reasons['trang-chủ.html'], /"Trang-Chủ\.html"/, platform);
    assert.match(reasons['cafe\u0301.txt'], /"CAF\u00c9\.TXT"/, `${platform}: NFD and NFC fold to the same key`);
    assert.equal(plan.skipped.length, 3, platform);
  }
  const nix = planEntries(list, NIX);
  assert.equal(nix.files.length, 7);
  assert.deepEqual(nix.skipped, []);
});

test('planEntries: a second remote file whose name differs only in Unicode normalization is reported, not dropped silently', () => {
  for (const platform of PLATFORMS) {
    // The same entry listed twice is still dropped silently; a twin spelled with an extra "./" is still a twin.
    const list = entries('caf\u00e9.txt', 'cafe\u0301.txt', 'caf\u00e9.txt', 'docs/Hi\u0300nh.png', './docs/H\u00ecnh.png');
    const plan = planEntries(list, { platform });
    assert.deepEqual(rels(plan), ['caf\u00e9.txt', 'docs/H\u00ecnh.png'], `${platform}: both map to the same local file, so only one can be written`);
    assert.deepEqual(
      plan.files.map((f) => f.item.path),
      ['caf\u00e9.txt', 'docs/Hi\u0300nh.png'],
      `${platform}: the first one listed is kept`,
    );
    assert.deepEqual(
      plan.skipped.map((s) => s.path),
      ['cafe\u0301.txt', './docs/H\u00ecnh.png'],
      `${platform}: the other one is reported to the user`,
    );
    assert.match(plan.skipped[0].reason, /"caf\u00e9\.txt".*Unicode NFC\/NFD/, platform);
    assert.match(plan.skipped[1].reason, /"docs\/H\u00ecnh\.png".*Unicode NFC\/NFD/, platform);
  }
  const reversed = planEntries(entries('cafe\u0301.txt', 'caf\u00e9.txt'), NIX);
  assert.deepEqual(rels(reversed), ['caf\u00e9.txt'], 'the rel is NFC whichever spelling comes first');
  assert.equal(reversed.files[0].item.path, 'cafe\u0301.txt');
  assert.deepEqual(
    reversed.skipped.map((s) => s.path),
    ['caf\u00e9.txt'],
  );
});

test('planEntries: a file that collides with a folder is dropped in either order, at any depth, case-insensitively on win32/darwin', () => {
  const deep = planEntries(entries('a/b/c/d.txt', 'a/b'), NIX);
  assert.deepEqual(rels(deep), ['a/b/c/d.txt']);
  assert.deepEqual(deep.skipped.map((s) => s.path), ['a/b']);

  const fileLast = planEntries(entries('a/b.txt', 'a'), NIX);
  assert.deepEqual(rels(fileLast), ['a/b.txt']);
  assert.match(fileLast.skipped[0].reason, /thư mục/);

  for (const platform of ['win32', 'darwin']) {
    const plan = planEntries(entries('Docs', 'docs/readme.md'), { platform });
    assert.deepEqual(rels(plan), ['docs/readme.md'], platform);
    assert.deepEqual(plan.skipped.map((s) => s.path), ['Docs'], platform);
    const marker = planEntries(entries('x', 'X/'), { platform });
    assert.deepEqual(rels(marker), [], platform);
    assert.deepEqual(marker.dirs, ['X'], platform);
  }
  assert.equal(planEntries(entries('Docs', 'docs/readme.md'), NIX).files.length, 2, 'different names on Linux');

  const nearMisses = planEntries(entries('ab', 'a/b.txt', 'a.txt', 'a/x', 'a-b/c'), NIX);
  assert.equal(nearMisses.files.length, 5);
  assert.deepEqual(nearMisses.skipped, []);
});

test('planEntries: folder markers are validated like files, the filter applies to them, items are passed through', () => {
  const win = planEntries(entries('.git/', 'con/', 'NEWZEN~1/', 'pages/'), WIN);
  assert.deepEqual(win.dirs, ['pages']);
  assert.deepEqual(win.skipped.map((s) => s.path).sort(), ['.git/', 'NEWZEN~1/', 'con/']);

  const filtered = planEntries(entries('pages/empty/', 'other/empty/', 'pages/a.html', 'other/b.html'), {
    platform: 'linux',
    filter: makeFilter(['pages/**'], []),
  });
  assert.deepEqual(filtered.dirs, ['pages/empty']);
  assert.deepEqual(rels(filtered), ['pages/a.html']);
  assert.deepEqual(filtered.skipped, [], 'out of scope is not "skipped"');

  const item = { path: 'pages\\a.html', size: 12, extras_field: { name: 'a.html' } };
  const plan = planEntries([item], NIX);
  assert.equal(plan.files[0].rel, 'pages/a.html');
  assert.equal(plan.files[0].item, item, 'the download needs the API item itself');
});

// ---- containment ----

const OUTSIDE = /trỏ ra ngoài thư mục project/;
const INTO_META = /\.git\/ hoặc \.newzen\//;
const LINK_REFUSED = new Set(['EPERM', 'EACCES', 'ENOSYS', 'ENOTSUP', 'EOPNOTSUPP', 'EINVAL', 'EXDEV', 'EISDIR', 'UNKNOWN']);

/** base/ holds the project folder and a sibling "outside" folder, so every link stays in one temp dir. */
function layout(t) {
  const base = tmpDir(t, 'newzen-paths-edge-');
  const root = path.join(base, 'project');
  const outside = path.join(base, 'outside');
  fs.mkdirSync(root);
  fs.mkdirSync(outside);
  return { base, root, outside };
}

const at = (root, rel) => path.join(root, ...rel.split('/'));

/** A folder link: a junction on Windows (no admin rights needed), a symlink elsewhere. False if the OS refuses. */
async function linkDir(t, target, link) {
  try {
    await fsp.symlink(target, link, process.platform === 'win32' ? 'junction' : 'dir');
  } catch (err) {
    if (!LINK_REFUSED.has(err?.code)) throw err;
    t.skip(`the OS refused to create a link (${err.code})`);
    return false;
  }
  t.after(() => {
    try {
      fs.unlinkSync(link); // the link only, never what it points to
    } catch {}
  });
  return true;
}

test('containment: paths inside the root are allowed, including folders that do not exist yet', async (t) => {
  const { root } = layout(t);
  fs.mkdirSync(at(root, 'pages/blog'), { recursive: true });
  fs.mkdirSync(at(root, '.github'));
  const guard = await containment(root);
  for (const rel of ['index.html', 'pages/blog/post.html', 'pages/new/deeper/x.html', 'not/yet/created/file.txt', '..foo/x', '.github/ci.yml', '.gitignore']) {
    await assert.doesNotReject(guard(at(root, rel)), rel);
  }
  await assert.doesNotReject(guard(at(root, 'empty-folder/x')), 'sync checks a folder through a child of it');
});

test('containment: the root and the checked path may be spelled differently (8.3 or symlinked temp dir)', async (t) => {
  // os.tmpdir() is often not canonical: C:\Users\LONGNA~1\... on Windows, /var -> /private/var on macOS.
  const { root } = layout(t);
  const realRoot = fs.realpathSync.native(root);
  await assert.doesNotReject((await containment(root))(path.join(realRoot, 'a.txt')));
  await assert.doesNotReject((await containment(realRoot))(at(root, 'sub/a.txt')));
  await assert.doesNotReject((await containment(`${root}${path.sep}`))(at(root, 'b.txt')));
});

test('containment: a root reached through a link is judged by its real location', async (t) => {
  const { base, root, outside } = layout(t);
  const linkedRoot = path.join(base, 'project-link');
  if (!(await linkDir(t, root, linkedRoot))) return;
  const guard = await containment(linkedRoot);
  await assert.doesNotReject(guard(path.join(linkedRoot, 'a.txt')));
  await assert.doesNotReject(guard(at(root, 'b/c.txt')));
  await assert.rejects(guard(path.join(outside, 'x.txt')), OUTSIDE);
});

test('containment: a junction/symlink inside the root that points outside is refused, also below it', async (t) => {
  const { root, outside } = layout(t);
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'outside');
  fs.mkdirSync(at(root, 'deep/er'), { recursive: true });
  if (!(await linkDir(t, outside, at(root, 'escape')))) return;
  if (!(await linkDir(t, outside, at(root, 'deep/er/escape')))) return;
  const guard = await containment(root);
  await assert.rejects(guard(at(root, 'escape/secret.txt')), OUTSIDE);
  await assert.rejects(guard(at(root, 'escape/new/folder/x.txt')), OUTSIDE, 'missing folders below the link are judged by the link');
  await assert.rejects(guard(at(root, 'deep/er/escape/x.txt')), OUTSIDE);
  await assert.doesNotReject(guard(at(root, 'deep/er/x.txt')), 'a sibling of the link is fine');
  assert.equal(fs.readFileSync(path.join(outside, 'secret.txt'), 'utf8'), 'outside', 'the guard only looks');
});

test('containment: a link that leads back into the root is judged by where it lands', async (t) => {
  const { base, root } = layout(t);
  if (!(await linkDir(t, base, at(root, 'up')))) return;
  const guard = await containment(root);
  await assert.doesNotReject(guard(at(root, 'up/project/x.txt')));
  await assert.rejects(guard(at(root, 'up/outside/x.txt')), OUTSIDE);
});

test('containment: a link inside the root that points into .git or .newzen is refused; one to a normal folder is not', async (t) => {
  const { root } = layout(t);
  fs.mkdirSync(at(root, '.git/hooks'), { recursive: true });
  fs.mkdirSync(at(root, '.newzen'));
  fs.mkdirSync(at(root, 'pages'));
  if (!(await linkDir(t, at(root, '.git'), at(root, 'innocent')))) return;
  if (!(await linkDir(t, at(root, '.git/hooks'), at(root, 'hooks')))) return;
  if (!(await linkDir(t, at(root, '.newzen'), at(root, 'meta')))) return;
  if (!(await linkDir(t, at(root, 'pages'), at(root, 'alias')))) return;
  const guard = await containment(root);
  await assert.rejects(guard(at(root, 'innocent/hooks/pre-commit')), INTO_META);
  await assert.rejects(guard(at(root, 'innocent/config')), INTO_META);
  await assert.rejects(guard(at(root, 'hooks/post-checkout')), INTO_META);
  await assert.rejects(guard(at(root, 'meta/manifest.json')), INTO_META);
  await assert.doesNotReject(guard(at(root, 'alias/index.html')));
});

test('containment: paths into .git/ (at any depth) and the root .newzen/ are refused once they exist; nested .newzen is fine', async (t) => {
  const { root } = layout(t);
  for (const dir of ['.git/hooks', '.git/objects', 'vendor/lib/.git', '.newzen/tmp', 'assets/.newzen', '.github/workflows']) {
    fs.mkdirSync(at(root, dir), { recursive: true });
  }
  const guard = await containment(root);
  for (const rel of ['.git/config', '.git/hooks/pre-commit', '.git/objects/ab/new-object', 'vendor/lib/.git/HEAD', '.newzen/manifest.json', '.newzen/tmp/part', '.newzen/new/x']) {
    await assert.rejects(guard(at(root, rel)), INTO_META, rel);
  }
  for (const rel of ['.github/workflows/ci.yml', 'assets/.newzen/x.json', 'vendor/lib/index.js']) {
    await assert.doesNotReject(guard(at(root, rel)), rel);
  }
});

test('containment: other spellings of .git and .newzen are refused where the file system ignores case', async (t) => {
  const { root } = layout(t);
  fs.mkdirSync(at(root, '.git'));
  fs.mkdirSync(at(root, '.newzen'));
  if (!fs.existsSync(at(root, '.GIT'))) {
    t.skip('case-sensitive file system');
    return;
  }
  const guard = await containment(root);
  await assert.rejects(guard(at(root, '.GIT/hooks/pre-commit')), INTO_META);
  await assert.rejects(guard(at(root, '.Git/config')), INTO_META);
  await assert.rejects(guard(at(root, '.NewZen/manifest.json')), INTO_META);
});

test(
  'containment win32: 8.3 short names that resolve to .git or .newzen are refused',
  { skip: process.platform === 'win32' ? false : 'Windows only (NTFS 8.3 short names)' },
  async (t) => {
    const { root } = layout(t);
    fs.mkdirSync(at(root, '.git/hooks'), { recursive: true });
    fs.mkdirSync(at(root, '.newzen'));
    fs.mkdirSync(at(root, 'vendor/.git'), { recursive: true });
    fs.mkdirSync(at(root, 'A very long folder name'));
    const aliases = { 'GIT~1': '.git', 'NEWZEN~1': '.newzen', 'vendor/GIT~1': '.git', 'AVERYL~1': 'A very long folder name' };
    for (const [alias, longName] of Object.entries(aliases)) {
      let real = null;
      try {
        real = fs.realpathSync.native(at(root, alias));
      } catch {}
      if (!real || path.basename(real) !== longName) {
        t.skip(`8.3 short names are not generated on this volume (${alias})`);
        return;
      }
    }
    const guard = await containment(root);
    await assert.rejects(guard(at(root, 'GIT~1/hooks/pre-commit')), INTO_META);
    await assert.rejects(guard(at(root, 'git~1/config')), INTO_META);
    await assert.rejects(guard(at(root, 'GIT~1/new-folder/x')), INTO_META);
    await assert.rejects(guard(at(root, 'NEWZEN~1/manifest.json')), INTO_META);
    await assert.rejects(guard(at(root, 'vendor/GIT~1/HEAD')), INTO_META);
    await assert.doesNotReject(guard(at(root, 'AVERYL~1/x.txt')), 'the alias of an ordinary folder is that folder');
  },
);

test('containment: a path outside the root is refused even without links, including a sibling with the same prefix', async (t) => {
  const { base, root, outside } = layout(t);
  fs.mkdirSync(path.join(base, 'project-sibling'));
  const guard = await containment(root);
  await assert.rejects(guard(path.join(outside, 'x.txt')), OUTSIDE);
  await assert.rejects(guard(path.join(root, '..', 'outside', 'new', 'x.txt')), OUTSIDE);
  await assert.rejects(guard(path.join(base, 'project-sibling', 'x.txt')), OUTSIDE);
});

test('containment: a regular file in the middle of the path is left for the writer to report', async (t) => {
  const { root } = layout(t);
  fs.writeFileSync(at(root, 'file.txt'), 'x');
  const guard = await containment(root);
  await assert.doesNotReject(guard(at(root, 'file.txt/sub/x.txt'))); // ENOTDIR on POSIX, ENOENT on Windows
});

test('containment: a link loop is an error, not a missing folder', async (t) => {
  const { root } = layout(t);
  if (!(await linkDir(t, at(root, 'b'), at(root, 'a')))) return;
  if (!(await linkDir(t, at(root, 'a'), at(root, 'b')))) return;
  const guard = await containment(root);
  await assert.rejects(guard(at(root, 'a/x.txt')), (err) => err.code === 'ELOOP' || OUTSIDE.test(err.message));
});
