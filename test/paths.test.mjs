import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import {
  toSafeRelative,
  resolveInside,
  globToRegExp,
  makeFilter,
  planEntries,
  safeDirName,
  caseInsensitive,
  foldFor,
} from '../src/paths.mjs';

const WIN = { platform: 'win32' };
const NIX = { platform: 'linux' };

// ---- caseInsensitive / foldFor ----

test('caseInsensitive: win32 and darwin fold case, linux does not', () => {
  assert.equal(caseInsensitive('win32'), true);
  assert.equal(caseInsensitive('darwin'), true);
  assert.equal(caseInsensitive('linux'), false);
});

test('foldFor: win32 lowercases, linux keeps case', () => {
  assert.equal(foldFor('win32')('A/B.TS'), 'a/b.ts');
  assert.equal(foldFor('linux')('A/B.TS'), 'A/B.TS');
});

// ---- toSafeRelative ----

test('toSafeRelative: plain nested path is accepted', () => {
  const r = toSafeRelative('a/b/c.ts', NIX);
  assert.deepEqual(r, { ok: true, rel: 'a/b/c.ts', isDir: false });
});

test('toSafeRelative: trailing slash marks a directory', () => {
  const r = toSafeRelative('pages/', NIX);
  assert.equal(r.ok, true);
  assert.equal(r.rel, 'pages');
  assert.equal(r.isDir, true);
});

test('toSafeRelative: backslashes are unified to forward slashes', () => {
  const r = toSafeRelative('a\\b\\c.ts', NIX);
  assert.equal(r.rel, 'a/b/c.ts');
});

test('toSafeRelative: empty / whitespace / non-string refused', () => {
  assert.equal(toSafeRelative('', NIX).ok, false);
  assert.equal(toSafeRelative('   ', NIX).ok, false);
  assert.equal(toSafeRelative(null, NIX).ok, false);
  assert.equal(toSafeRelative(42, NIX).ok, false);
});

test('toSafeRelative: ".." anywhere is refused', () => {
  const r = toSafeRelative('a/../../etc/passwd', NIX);
  assert.equal(r.ok, false);
  assert.match(r.reason, /\.\./);
});

test('toSafeRelative: drive-letter path refused as absolute', () => {
  assert.match(toSafeRelative('C:/Users/x', NIX).reason, /tuyệt đối/);
  assert.match(toSafeRelative('C:\\Users\\x', NIX).reason, /tuyệt đối/);
});

test('toSafeRelative: UNC path refused as absolute', () => {
  assert.match(toSafeRelative('\\\\server\\share\\x', NIX).reason, /tuyệt đối/);
  assert.match(toSafeRelative('//server/share/x', NIX).reason, /tuyệt đối/);
});

test('toSafeRelative: .git anywhere is refused (any case)', () => {
  assert.match(toSafeRelative('.git/config', NIX).reason, /git/i);
  assert.match(toSafeRelative('a/.git/hooks/pre-commit', NIX).reason, /git/i);
  assert.match(toSafeRelative('a/.GIT/x', NIX).reason, /git/i);
});

test('toSafeRelative: git short-name (git~1) is refused (any case)', () => {
  assert.match(toSafeRelative('git~1/x', NIX).reason, /git/i);
  assert.match(toSafeRelative('GIT~9/x', NIX).reason, /git/i);
});

test('toSafeRelative: .newzen at the root is refused', () => {
  assert.match(toSafeRelative('.newzen/manifest.json', NIX).reason, /\.newzen/);
  assert.match(toSafeRelative('.NEWZEN/x', NIX).reason, /\.newzen/);
});

test('toSafeRelative: .newzen NOT at the root is allowed', () => {
  const r = toSafeRelative('assets/.newzen/x', NIX);
  assert.equal(r.ok, true);
  assert.equal(r.rel, 'assets/.newzen/x');
});

test('toSafeRelative: control characters refused', () => {
  assert.match(toSafeRelative('a/\u0001b', NIX).reason, /điều khiển/);
});

test('toSafeRelative win32: reserved device names refused, allowed on linux', () => {
  for (const name of ['con', 'PRN', 'aux', 'nul', 'com1', 'lpt9', 'CON.txt']) {
    assert.equal(toSafeRelative(name, WIN).ok, false, `${name} should be refused on win32`);
    assert.equal(toSafeRelative(name, NIX).ok, true, `${name} should be allowed on linux`);
  }
});

test('toSafeRelative win32: characters invalid on Windows refused, allowed on linux', () => {
  // mid-path colon (not a drive letter)
  assert.match(toSafeRelative('foo/a:b', WIN).reason, /Windows/);
  assert.equal(toSafeRelative('foo/a:b', NIX).ok, true);
  assert.match(toSafeRelative('foo/a?b', WIN).reason, /Windows/);
  assert.match(toSafeRelative('foo/a*b', WIN).reason, /Windows/);
  assert.equal(toSafeRelative('foo/a*b', NIX).ok, true);
});

test('toSafeRelative win32: trailing dot or space refused, allowed on linux', () => {
  assert.match(toSafeRelative('foo/bar.', WIN).reason, /chấm|trắng/);
  assert.match(toSafeRelative('foo/bar ', WIN).reason, /chấm|trắng/);
  assert.equal(toSafeRelative('foo/bar.', NIX).ok, true);
  assert.equal(toSafeRelative('foo/bar ', NIX).ok, true);
});

test('toSafeRelative: a POSIX-absolute (single leading slash) path is relativized, not refused', () => {
  // NOTE: the README (security section) states absolute paths are "refused". That holds for
  // drive-letter and UNC paths, but a single leading slash is silently turned into a relative
  // path instead. It is still SAFE (resolveInside clamps it inside the target, and there is no
  // ".."), so this documents actual behavior rather than a security hole.
  const r = toSafeRelative('/etc/passwd', NIX);
  assert.equal(r.ok, true);
  assert.equal(r.rel, 'etc/passwd');
  // the important invariant: whatever it returns cannot escape the target folder
  assert.doesNotThrow(() => resolveInside(path.join(os.tmpdir(), 'nz-clamp'), r.rel));
});

test('toSafeRelative: result rel is NFC-normalized', () => {
  // "é" as e + combining acute should normalize to single codepoint
  const decomposed = 'cafe\u0301/x.txt';
  const r = toSafeRelative(decomposed, NIX);
  assert.equal(r.ok, true);
  assert.equal(r.rel, 'caf\u00e9/x.txt'.normalize('NFC'));
});

// ---- resolveInside ----

test('resolveInside: resolves a safe relative path under root', () => {
  const root = path.join(os.tmpdir(), 'nz-root');
  const abs = resolveInside(root, 'a/b/c.ts');
  assert.equal(abs, path.resolve(root, 'a', 'b', 'c.ts'));
});

test('resolveInside: throws when the path escapes root', () => {
  const root = path.join(os.tmpdir(), 'nz-root');
  assert.throws(() => resolveInside(root, '../outside'), /ngoài/);
  assert.throws(() => resolveInside(root, 'a/../../outside'), /ngoài/);
});

// ---- globToRegExp / makeFilter ----

test('globToRegExp: "*.png" matches a .png at any depth', () => {
  const re = globToRegExp('*.png');
  assert.ok(re.test('logo.png'));
  assert.ok(re.test('a/b/logo.PNG'));
  assert.ok(!re.test('logo.png.txt'));
  assert.ok(!re.test('logo.jpg'));
});

test('globToRegExp: bare "public" matches that folder at any depth', () => {
  const re = globToRegExp('public');
  assert.ok(re.test('public'));
  assert.ok(re.test('public/app.css'));
  assert.ok(re.test('x/public/y.css'));
  assert.ok(!re.test('publication/x'));
});

test('globToRegExp: "pages/**" matches everything under top-level pages/', () => {
  const re = globToRegExp('pages/**');
  assert.ok(re.test('pages/a.html'));
  assert.ok(re.test('pages/sub/a.html'));
  assert.ok(!re.test('xpages/a.html'));
});

test('globToRegExp: "?" matches exactly one non-slash char', () => {
  const re = globToRegExp('a?c');
  assert.ok(re.test('abc'));
  assert.ok(!re.test('a/c'));
  assert.ok(!re.test('ac'));
});

test('globToRegExp: trailing slash is treated as /**', () => {
  const re = globToRegExp('public/');
  assert.ok(re.test('public/app.css'));
  assert.ok(re.test('public/sub/app.css'));
});

test('makeFilter: null when neither include nor exclude is given', () => {
  assert.equal(makeFilter([], []), null);
  assert.equal(makeFilter(undefined, undefined), null);
  assert.equal(makeFilter(['', null], [null]), null);
});

test('makeFilter: include keeps only matches', () => {
  const f = makeFilter(['pages/**'], []);
  assert.equal(f('pages/a.html'), true);
  assert.equal(f('components/a.js'), false);
});

test('makeFilter: exclude drops matches, keeps the rest', () => {
  const f = makeFilter([], ['*.mp4', 'public']);
  assert.equal(f('a.mp4'), false);
  assert.equal(f('public/x.css'), false);
  assert.equal(f('index.html'), true);
});

test('makeFilter: include + exclude both apply (exclude wins)', () => {
  const f = makeFilter(['pages/**'], ['**/*.map']);
  assert.equal(f('pages/a.html'), true);
  assert.equal(f('pages/a.js.map'), false);
  assert.equal(f('other/a.html'), false);
});

// ---- planEntries ----

const items = (...paths) => paths.map((p) => ({ path: p, extras_field: { name: p, extension: '' } }));

test('planEntries: splits files and folder markers', () => {
  const plan = planEntries(items('index.html', 'css/', 'css/app.css'), NIX);
  assert.deepEqual(
    plan.files.map((f) => f.rel).sort(),
    ['css/app.css', 'index.html'],
  );
  assert.ok(plan.dirs.includes('css'));
});

test('planEntries: unsafe paths go to skipped with reasons', () => {
  const plan = planEntries(items('../evil', 'C:/x', '.git/config', ''), NIX);
  assert.equal(plan.files.length, 0);
  const paths = plan.skipped.map((s) => s.path);
  assert.ok(paths.includes('../evil'));
  assert.ok(paths.includes('C:/x'));
  assert.ok(paths.includes('.git/config'));
});

test('planEntries win32: case-only collision drops the second file', () => {
  const plan = planEntries(items('README.md', 'readme.md'), WIN);
  assert.equal(plan.files.length, 1);
  assert.equal(plan.skipped.length, 1);
  assert.match(plan.skipped[0].reason, /hoa\/thường/);
});

test('planEntries linux: case-only collision keeps both files', () => {
  const plan = planEntries(items('README.md', 'readme.md'), NIX);
  assert.equal(plan.files.length, 2);
  assert.equal(plan.skipped.length, 0);
});

test('planEntries: a file whose name is also a folder is skipped', () => {
  const plan = planEntries(items('a', 'a/b.txt'), NIX);
  assert.deepEqual(
    plan.files.map((f) => f.rel),
    ['a/b.txt'],
  );
  const dropped = plan.skipped.find((s) => s.path === 'a');
  assert.ok(dropped);
  assert.match(dropped.reason, /thư mục/);
});

test('planEntries: an explicit folder marker clashing with a file drops the file', () => {
  const plan = planEntries(items('docs/', 'docs'), NIX);
  assert.ok(plan.dirs.includes('docs'));
  assert.ok(!plan.files.some((f) => f.rel === 'docs'));
  assert.ok(plan.skipped.some((s) => s.path === 'docs' && /thư mục/.test(s.reason)));
});

test('planEntries: exact duplicate paths are de-duplicated silently', () => {
  const plan = planEntries(items('x.txt', 'x.txt'), NIX);
  assert.equal(plan.files.length, 1);
  assert.equal(plan.skipped.length, 0);
});

test('planEntries: filter drops out-of-scope files without marking them skipped', () => {
  const plan = planEntries(items('pages/a.html', 'other/b.js'), { platform: 'linux', filter: makeFilter(['pages/**'], []) });
  assert.deepEqual(
    plan.files.map((f) => f.rel),
    ['pages/a.html'],
  );
  assert.equal(plan.skipped.length, 0);
});

test('planEntries: dirs are returned sorted', () => {
  const plan = planEntries(items('b/', 'a/', 'a/c/'), NIX);
  assert.deepEqual(plan.dirs, ['a', 'a/c', 'b']);
});

// ---- safeDirName ----

test('safeDirName: keeps a clean name', () => {
  assert.equal(safeDirName('My Project'), 'My Project');
});

test('safeDirName: replaces invalid characters with dashes', () => {
  assert.equal(safeDirName('a/b:c*d'), 'a-b-c-d');
});

test('safeDirName: strips leading dots and trailing dot/space', () => {
  assert.equal(safeDirName('...name'), 'name');
  assert.equal(safeDirName('name.  '), 'name');
});

test('safeDirName: reserved name and empties return null', () => {
  assert.equal(safeDirName('con'), null);
  assert.equal(safeDirName(''), null);
  assert.equal(safeDirName(null), null);
  assert.equal(safeDirName('   '), null);
});

test('safeDirName: truncates to 80 characters', () => {
  const out = safeDirName('x'.repeat(200));
  assert.equal(out.length, 80);
});
