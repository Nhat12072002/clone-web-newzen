import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { hasGit, initRepo, isRepoRoot, hasCommits, commitAll, commitPaths } from '../src/git.mjs';
import { findOnPath } from '../src/exec.mjs';
import { caseInsensitive } from '../src/paths.mjs';
import { tmpDir, writeFileDeep, readIfExists } from './helpers/util.mjs';

// ---- setup ----

const GIT_EXE = findOnPath('git');
const NO_GIT = hasGit() ? false : 'git is not installed';
const GIT_VERSION = (() => {
  if (NO_GIT) return [0, 0];
  const out = spawnSync(GIT_EXE, ['--version'], { encoding: 'utf8', windowsHide: true }).stdout || '';
  const m = /(\d+)\.(\d+)/.exec(out);
  return m ? [Number(m[1]), Number(m[2])] : [0, 0];
})();
// commitPaths feeds its paths through --pathspec-from-file, which git has since 2.26.
const NO_PATHSPEC_FILE =
  NO_GIT || (GIT_VERSION[0] > 2 || (GIT_VERSION[0] === 2 && GIT_VERSION[1] >= 26) ? false : 'commitPaths needs git 2.26+');

const IDENTITY = {
  GIT_AUTHOR_NAME: 'Newzen Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Newzen Test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
};
const NOT_FOUND = { ok: false, reason: 'không tìm thấy git trong PATH' };
const nfc = (text) => text.normalize('NFC');
const VI_DIR = nfc('thư mục');

/**
 * A temp folder, plus a git environment that ignores the machine's own git setup for the test:
 * a private empty global config (no system config), no repository above the temp folder, a fixed
 * committer identity, git messages in English (C locale), and none of the GIT_* variables a git
 * hook may have exported (GIT_DIR, GIT_INDEX_FILE...), which would point every git command at
 * another repository.
 * src/git.mjs passes process.env through to git, so this reaches it too. Restored when the test ends.
 */
function sandbox(t) {
  const root = tmpDir(t, 'newzen-git-');
  // A second, more patient try: on a busy Windows machine a virus scanner can hold a file
  // under .git for a moment, and the helper's cleanup gives up quietly.
  t.after(() => {
    try {
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    } catch {}
  });
  const home = path.join(root, 'home');
  fs.mkdirSync(path.join(home, '.config'), { recursive: true });
  const globalConfig = path.join(home, '.gitconfig');
  fs.writeFileSync(globalConfig, '');
  const set = {
    HOME: home, // git older than 2.32 has no GIT_CONFIG_GLOBAL and reads $HOME/.gitconfig: the same file
    XDG_CONFIG_HOME: path.join(home, '.config'),
    GIT_CONFIG_GLOBAL: globalConfig,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CEILING_DIRECTORIES: path.dirname(root),
    LC_ALL: 'C',
    NEWZEN_HOME: path.join(root, 'newzen-home'),
    ...IDENTITY,
  };
  const keys = new Set([...Object.keys(process.env).filter((key) => /^GIT_/i.test(key)), ...Object.keys(set), 'EMAIL']);
  const saved = new Map([...keys].map((key) => [key, process.env[key]]));
  t.after(() => {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  for (const key of keys) delete process.env[key];
  Object.assign(process.env, set);
  return { root, globalConfig };
}

/** Writes a file below `dir` ("a/b.txt" style path), creating folders. */
function put(dir, rel, content) {
  writeFileDeep(path.join(dir, ...rel.split('/')), Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8'));
}

/** Runs git in `cwd` and returns its stdout. Throws when git fails. */
function run(cwd, args) {
  const res = spawnSync(GIT_EXE, args, { cwd, encoding: 'utf8', windowsHide: true });
  if (res.error) throw res.error;
  if (res.status !== 0) throw new Error(`git ${args.join(' ')} exited with ${res.status}: ${res.stderr}`);
  return res.stdout;
}

/** Exit code of a git command whose failure is the answer. */
function exitCode(cwd, args) {
  return spawnSync(GIT_EXE, args, { cwd, stdio: 'ignore', windowsHide: true }).status;
}

/** A local config value of the repository at `dir`, or null when it is not set there. */
function localConfig(dir, key) {
  const res = spawnSync(GIT_EXE, ['config', '--local', '--get', key], { cwd: dir, encoding: 'utf8', windowsHide: true });
  return res.status === 0 ? res.stdout.trim() : null;
}

/** { path: "XY" } for every staged, modified or untracked file, from git status -z. */
function statusOf(dir) {
  const fields = run(dir, ['status', '--porcelain=v1', '-z', '--untracked-files=all']).split('\0');
  const out = {};
  for (let i = 0; i < fields.length; i += 1) {
    if (!fields[i]) continue;
    const xy = fields[i].slice(0, 2);
    out[fields[i].slice(3)] = xy;
    if (/[RC]/.test(xy)) i += 1; // a rename/copy is followed by its source path
  }
  return out;
}

const lsFiles = (dir) => run(dir, ['ls-files', '-z']).split('\0').filter(Boolean).sort();
const head = (dir, rev = 'HEAD') => run(dir, ['rev-parse', rev]).trim();
const shortHead = (dir) => run(dir, ['rev-parse', '--short', 'HEAD']).trim();
const message = (dir) => run(dir, ['log', '-1', '--format=%B']).trim();
const hasCommit = (dir) => exitCode(dir, ['rev-parse', '--verify', '-q', 'HEAD']) === 0;

/** "<A|M|D> <path>" for every file the HEAD commit changed, sorted. */
function headChanges(dir) {
  const fields = run(dir, ['diff-tree', '--root', '-r', '--no-commit-id', '--name-status', '-z', 'HEAD']).split('\0').filter(Boolean);
  const out = [];
  for (let i = 0; i + 1 < fields.length; i += 2) out.push(`${fields[i]} ${fields[i + 1]}`);
  return out.sort();
}

/** The committed bytes of `paths` at HEAD, read with a single git cat-file --batch. */
function headBlobs(dir, paths) {
  const input = paths.map((rel) => `HEAD:${rel}\n`).join('');
  const res = spawnSync(GIT_EXE, ['cat-file', '--batch'], { cwd: dir, input, windowsHide: true });
  if (res.status !== 0) throw new Error(`git cat-file --batch exited with ${res.status}: ${res.stderr}`);
  const out = res.stdout;
  const blobs = {};
  let at = 0;
  for (const rel of paths) {
    const eol = out.indexOf(0x0a, at);
    const [, type, size] = out.subarray(at, eol).toString('utf8').split(' '); // "<id> blob <size>" or "<name> missing"
    assert.equal(type, 'blob', `HEAD:${rel} is not committed`);
    blobs[rel] = out.subarray(eol + 1, eol + 1 + Number(size));
    at = eol + 1 + Number(size) + 1;
  }
  return blobs;
}

/** A repository the way a user would make one: plain git init, `files` committed as "base". */
function userRepo(dir, files = {}) {
  fs.mkdirSync(dir, { recursive: true });
  for (const [rel, content] of Object.entries(files)) put(dir, rel, content);
  run(dir, ['init', '-q']);
  if (Object.keys(files).length) {
    run(dir, ['add', '-A']);
    run(dir, ['commit', '-q', '-m', 'base']);
  }
  return dir;
}

// ---- no git ----

test('without git on PATH: hasGit() is false and every call says so, leaving the folder alone', async (t) => {
  const dir = tmpDir(t);
  put(dir, 'index.html', '<h1>Home</h1>');
  const savedPath = process.env.PATH;
  process.env.PATH = '';
  try {
    // A fresh copy of the module, so it looks for git again (the shared copy has already found it).
    const fresh = await import(new URL('../src/git.mjs?without-git', import.meta.url).href);
    assert.equal(fresh.hasGit(), false);
    assert.equal(fresh.isRepoRoot(dir), false);
    assert.equal(fresh.hasCommits(dir), false);
    assert.deepEqual(await fresh.initRepo(dir), NOT_FOUND);
    assert.deepEqual(await fresh.commitAll(dir, 'chore: clone'), NOT_FOUND);
    assert.deepEqual(await fresh.commitPaths(dir, ['index.html'], 'chore: pull'), NOT_FOUND);
  } finally {
    if (savedPath === undefined) delete process.env.PATH;
    else process.env.PATH = savedPath;
  }
  assert.deepEqual(fs.readdirSync(dir), ['index.html']);
});

// ---- initRepo ----

test('initRepo: a new repository keeps bytes as they are (autocrlf/safecrlf off) and ignores .newzen/', { skip: NO_GIT }, async (t) => {
  const { root } = sandbox(t);
  const dir = path.join(root, 'site');
  put(dir, '.newzen/project.json', '{"projectId":7}');
  put(dir, 'index.html', '<h1>Home</h1>');

  assert.deepEqual(await initRepo(dir), { ok: true, created: true });
  assert.ok(fs.statSync(path.join(dir, '.git')).isDirectory());
  assert.equal(localConfig(dir, 'core.autocrlf'), 'false');
  assert.equal(localConfig(dir, 'core.safecrlf'), 'false');
  const excludeFile = path.join(dir, '.git', 'info', 'exclude');
  const exclude = fs.readFileSync(excludeFile, 'utf8');
  assert.ok(exclude.split(/\r?\n/).includes('/.newzen/'), exclude);
  // the tool's folder is invisible to git; the project's files are not
  assert.deepEqual(statusOf(dir), { 'index.html': '??' });
  // a repository root from now on, even before anything is committed
  assert.equal(isRepoRoot(dir), true);

  // a second run finds the repository and changes nothing
  assert.deepEqual(await initRepo(dir), { ok: true, created: false });
  assert.equal(fs.readFileSync(excludeFile, 'utf8'), exclude);
});

test('initRepo: an existing repository keeps its own config; the exclude line is appended once', { skip: NO_GIT }, async (t) => {
  const { root } = sandbox(t);
  const dir = userRepo(path.join(root, 'mine'));
  run(dir, ['config', 'core.autocrlf', 'input']);
  const excludeFile = path.join(dir, '.git', 'info', 'exclude');
  fs.writeFileSync(excludeFile, '# mine\n*.log'); // no newline at the end

  assert.deepEqual(await initRepo(dir), { ok: true, created: false });
  assert.equal(localConfig(dir, 'core.autocrlf'), 'input', 'the user setting stays');
  assert.equal(localConfig(dir, 'core.safecrlf'), null, 'nothing is added to an existing repository');
  assert.equal(fs.readFileSync(excludeFile, 'utf8'), '# mine\n*.log\n# newzen-clone\n/.newzen/\n');

  // the line is recognised in a file with Windows line endings too
  fs.writeFileSync(excludeFile, '# mine\r\n/.newzen/\r\n');
  assert.deepEqual(await initRepo(dir), { ok: true, created: false });
  assert.equal(fs.readFileSync(excludeFile, 'utf8'), '# mine\r\n/.newzen/\r\n');
});

test('initRepo: recreates a missing .git/info folder for the exclude file', { skip: NO_GIT }, async (t) => {
  const { root } = sandbox(t);
  const dir = userRepo(path.join(root, 'no-info'));
  fs.rmSync(path.join(dir, '.git', 'info'), { recursive: true, force: true });

  assert.deepEqual(await initRepo(dir), { ok: true, created: false });
  assert.equal(fs.readFileSync(path.join(dir, '.git', 'info', 'exclude'), 'utf8'), '# newzen-clone\n/.newzen/\n');
  put(dir, '.newzen/manifest.json', '{}');
  assert.deepEqual(statusOf(dir), {});
});

test('initRepo: an exclude file that cannot be written is reported, and commitAll stops there', { skip: NO_GIT }, async (t) => {
  const { root } = sandbox(t);
  const dir = userRepo(path.join(root, 'broken'));
  const excludeFile = path.join(dir, '.git', 'info', 'exclude');
  fs.rmSync(excludeFile, { force: true });
  fs.mkdirSync(excludeFile); // a folder where the file should be
  put(dir, 'index.html', 'x');

  const r = await initRepo(dir);
  assert.equal(r.ok, false);
  assert.match(r.reason, /^không ghi được danh sách loại trừ của git: /);
  assert.deepEqual(await commitAll(dir, 'chore: clone'), r);
  assert.equal(hasCommit(dir), false);
});

test('initRepo / commitAll / commitPaths: refuse a folder nested inside another repository', { skip: NO_GIT }, async (t) => {
  const { root } = sandbox(t);
  const outer = userRepo(path.join(root, 'outer'));
  const excludeFile = path.join(outer, '.git', 'info', 'exclude');
  const excludeBefore = readIfExists(excludeFile);
  const inner = path.join(outer, 'packages', 'site');
  put(inner, 'index.html', '<h1>Home</h1>');

  const refused = await initRepo(inner);
  assert.equal(refused.ok, false);
  assert.match(refused.reason, /git repo khác/);
  assert.equal(fs.existsSync(path.join(inner, '.git')), false, 'no repository inside the other one');
  assert.deepEqual(readIfExists(excludeFile), excludeBefore, "the outer repository's exclude file is not touched");

  assert.deepEqual(await commitAll(inner, 'chore: clone'), refused);

  const p = await commitPaths(inner, ['index.html'], 'chore: pull');
  assert.equal(p.ok, false);
  assert.match(p.reason, /chưa phải git repo/);

  assert.equal(hasCommit(outer), false, 'nothing committed in the outer repository');
  assert.deepEqual(lsFiles(outer), [], 'nothing staged in the outer repository');
});

// ---- isRepoRoot ----

test('isRepoRoot: true only for the top folder of a work tree', { skip: NO_GIT }, async (t) => {
  const { root } = sandbox(t);
  const repo = userRepo(path.join(root, 'repo'));
  const sub = path.join(repo, 'a', 'b');
  fs.mkdirSync(sub, { recursive: true });
  const plain = path.join(root, 'plain');
  fs.mkdirSync(plain);

  assert.equal(isRepoRoot(repo), true);
  assert.equal(isRepoRoot(sub), false, 'nested in a repository');
  assert.equal(isRepoRoot(plain), false, 'not in any repository');
  assert.equal(isRepoRoot(path.join(root, 'missing')), false, 'does not exist');
});

/** A user repository and a bare one, each with an empty folder made inside its git folder. */
function gitFolders(root) {
  const repo = userRepo(path.join(root, 'repo'));
  const bare = path.join(root, 'bare.git');
  fs.mkdirSync(bare);
  run(bare, ['init', '-q', '--bare']);
  fs.mkdirSync(path.join(repo, '.git', 'site'));
  fs.mkdirSync(path.join(bare, 'site'));
  return { repo, bare };
}

test('isRepoRoot: a .git folder or a bare repository is not the top of a work tree', { skip: NO_GIT }, async (t) => {
  const { root } = sandbox(t);
  const { repo, bare } = gitFolders(root);

  // Outside a work tree, rev-parse --show-cdup succeeds with an empty output, as at the top of one.
  assert.equal(isRepoRoot(path.join(repo, '.git')), false, 'the .git folder');
  assert.equal(isRepoRoot(path.join(repo, '.git', 'site')), false, 'a folder inside the .git folder');
  assert.equal(isRepoRoot(bare), false, 'a bare repository');
  assert.equal(isRepoRoot(path.join(bare, 'site')), false, 'a folder inside a bare repository');
  assert.equal(isRepoRoot(repo), true, 'the work tree itself still is');
});

test('initRepo / commitAll / commitPaths: refuse a .git folder, a bare repository and a folder inside one', { skip: NO_GIT }, async (t) => {
  const { root } = sandbox(t);
  const { repo, bare } = gitFolders(root);
  const excludeFiles = [path.join(repo, '.git', 'info', 'exclude'), path.join(bare, 'info', 'exclude')];
  const excludesBefore = excludeFiles.map(readIfExists);

  for (const dir of [path.join(repo, '.git'), path.join(repo, '.git', 'site'), bare, path.join(bare, 'site')]) {
    const refused = await initRepo(dir);
    assert.equal(refused.ok, false, `initRepo must not claim success in ${dir}`);
    assert.match(refused.reason, /git repo khác/);
    assert.deepEqual(await commitAll(dir, 'chore: clone'), refused);
    const p = await commitPaths(dir, ['index.html'], 'chore: pull');
    assert.equal(p.ok, false);
    assert.match(p.reason, /chưa phải git repo/);
  }
  assert.deepEqual(excludeFiles.map(readIfExists), excludesBefore, 'no exclude file gets the .newzen/ line');
  assert.equal(fs.existsSync(path.join(repo, '.git', 'site', '.git')), false, 'no repository inside the .git folder');
  assert.equal(fs.existsSync(path.join(bare, 'site', '.git')), false, 'no repository inside the bare one');
  assert.equal(hasCommit(repo), false);
  assert.equal(hasCommit(bare), false);
});

// ---- hasCommits ----

test('hasCommits: false for a folder that is not a repository and for a new one, true once it has a commit', { skip: NO_GIT }, async (t) => {
  const { root } = sandbox(t);
  const dir = path.join(root, 'site');
  put(dir, 'index.html', '<h1>Home</h1>');

  assert.equal(hasCommits(dir), false, 'not a repository');
  assert.equal(hasCommits(path.join(root, 'missing')), false, 'does not exist');
  assert.deepEqual(await initRepo(dir), { ok: true, created: true });
  assert.equal(hasCommits(dir), false, 'what a clone leaves when it stops before its first commit');
  assert.equal((await commitAll(dir, 'chore: clone')).committed, true);
  assert.equal(hasCommits(dir), true);
});

// ---- commitAll ----

test('commitAll: creates the repository, commits every file but .newzen/, returns the short hash', { skip: NO_GIT }, async (t) => {
  const { root } = sandbox(t);
  const dir = path.join(root, 'site');
  put(dir, 'index.html', '<h1>Home</h1>');
  put(dir, 'css/site.css', 'body{color:red}');
  put(dir, `${VI_DIR}/${nfc('xin chào.txt')}`, nfc('Xin chào — ăâđêôơư'));
  put(dir, '.newzen/manifest.json', '{}');
  put(dir, '.newzen/project.json', '{}');

  const msg = 'chore: clone NewZenSite project 7 (Demo)';
  const first = await commitAll(dir, msg);
  assert.equal(first.ok, true, first.reason);
  assert.equal(first.committed, true);
  assert.match(first.hash, /^[0-9a-f]{4,}$/);
  assert.equal(first.hash, shortHead(dir));
  assert.equal(message(dir), msg);
  assert.deepEqual(lsFiles(dir), ['css/site.css', 'index.html', `${VI_DIR}/${nfc('xin chào.txt')}`].sort());
  assert.deepEqual(statusOf(dir), {});

  // nothing new: no empty commit
  assert.deepEqual(await commitAll(dir, 'again'), { ok: true, committed: false });
  assert.equal(shortHead(dir), first.hash);
});

test('commitAll: commits modified, deleted and new files on top of the existing history', { skip: NO_GIT }, async (t) => {
  const { root } = sandbox(t);
  const dir = userRepo(path.join(root, 'site'), { 'a.txt': 'a1', 'b.txt': 'b1', 'keep.txt': 'keep' });
  const base = head(dir);
  put(dir, 'a.txt', 'a2');
  fs.rmSync(path.join(dir, 'b.txt'));
  put(dir, 'sub/c.txt', 'c1');

  const r = await commitAll(dir, 'chore: sync');
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.committed, true);
  assert.equal(head(dir, 'HEAD~1'), base);
  assert.deepEqual(headChanges(dir), ['A sub/c.txt', 'D b.txt', 'M a.txt']);
  assert.deepEqual(statusOf(dir), {});
});

test('commitAll: keeps the bytes and never aborts on line endings, even with autocrlf/safecrlf=true globally', { skip: NO_GIT }, async (t) => {
  const { root, globalConfig } = sandbox(t);
  // a common Windows setup; git would rewrite CRLF and refuse the mixed file with it
  fs.writeFileSync(globalConfig, '[core]\n\tautocrlf = true\n\tsafecrlf = true\n');
  const dir = path.join(root, 'site');
  const exact = {
    'crlf.txt': Buffer.from('one\r\ntwo\r\n'),
    'lf.txt': Buffer.from('one\ntwo\n'),
    'mixed.txt': Buffer.from('one\r\ntwo\n'),
    'logo.bin': Buffer.from([0x89, 0x0d, 0x0a, 0x00, 0x0a, 0xff]),
  };
  for (const [rel, bytes] of Object.entries(exact)) put(dir, rel, bytes);
  // a folder whose own .gitattributes asks git to normalize: git converts there, without aborting
  put(dir, 'norm/.gitattributes', '* text=auto\n');
  put(dir, 'norm/mixed.txt', 'one\r\ntwo\n');

  const r = await commitAll(dir, 'chore: clone');
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.committed, true);
  const committed = headBlobs(dir, Object.keys(exact));
  for (const [rel, bytes] of Object.entries(exact)) assert.deepEqual(committed[rel], bytes, rel);
  assert.ok(lsFiles(dir).includes('norm/mixed.txt'));
  assert.deepEqual(readIfExists(path.join(dir, 'norm', 'mixed.txt')), Buffer.from('one\r\ntwo\n'), 'the working copy is not rewritten');
});

// ---- commitPaths ----

test('commitPaths: commits exactly the pulled paths and leaves the user\'s own work as it was', { skip: NO_PATHSPEC_FILE }, async (t) => {
  const { root } = sandbox(t);
  const dir = userRepo(path.join(root, 'site'), {
    'keep.txt': 'keep',
    'mod.txt': 'v1',
    'del.txt': 'to be deleted',
    'user-mod.txt': 'base',
    'staged.txt': 'base',
  });
  const base = head(dir);
  const pulledNew = `${VI_DIR}/${nfc('tệp mới.txt')}`;

  // what a pull changed
  put(dir, 'new file.txt', 'from the web');
  put(dir, pulledNew, nfc('tệp từ web'));
  put(dir, 'mod.txt', 'v2');
  fs.rmSync(path.join(dir, 'del.txt'));
  // the user's own work
  put(dir, 'user-mod.txt', 'my edit');
  put(dir, 'user-untracked.txt', 'scratch');
  put(dir, `${VI_DIR}/${nfc('ghi chú.txt')}`, nfc('ghi chú của tôi'));
  put(dir, 'staged.txt', 'staged edit');
  put(dir, 'user-new-staged.txt', 'new and staged');
  run(dir, ['add', '--', 'staged.txt', 'user-new-staged.txt']);

  const msg = 'chore: pull NewZenSite project 7 (+2 ~1 -1)';
  const r = await commitPaths(dir, ['new file.txt', pulledNew, 'mod.txt', 'del.txt', 'keep.txt', 'not-there.txt'], msg);
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.committed, true);
  assert.match(r.hash, /^[0-9a-f]{4,}$/);
  assert.equal(r.hash, shortHead(dir));
  assert.equal(head(dir, 'HEAD~1'), base, 'one commit on top of the previous one');
  assert.equal(message(dir), msg);
  assert.deepEqual(headChanges(dir), ['A new file.txt', `A ${pulledNew}`, 'D del.txt', 'M mod.txt'].sort());

  assert.deepEqual(statusOf(dir), {
    'staged.txt': 'M ',
    'user-new-staged.txt': 'A ',
    'user-mod.txt': ' M',
    'user-untracked.txt': '??',
    [`${VI_DIR}/${nfc('ghi chú.txt')}`]: '??',
  });
  assert.equal(run(dir, ['cat-file', 'blob', ':staged.txt']), 'staged edit', 'the staged version is still staged');
  assert.equal(fs.readFileSync(path.join(dir, 'user-mod.txt'), 'utf8'), 'my edit');
});

test('commitPaths: nothing to commit when no listed path changed; the user\'s staged work is not committed', { skip: NO_PATHSPEC_FILE }, async (t) => {
  const { root } = sandbox(t);
  const dir = userRepo(path.join(root, 'site'), { 'keep.txt': 'keep', 'staged.txt': 'base', 'sub/x.txt': 'x1' });
  const before = head(dir);
  put(dir, 'staged.txt', 'staged edit');
  run(dir, ['add', '--', 'staged.txt']);
  put(dir, 'sub/x.txt', 'x2'); // changed, but only "sub" is listed: paths match whole names only
  put(dir, 'untracked.txt', 'mine');
  const statusBefore = statusOf(dir);

  const listed = ['keep.txt', 'not-there.txt', 'sub', 'sub/'];
  assert.deepEqual(await commitPaths(dir, listed, 'chore: pull'), { ok: true, committed: false });
  assert.deepEqual(await commitPaths(dir, [], 'chore: pull'), { ok: true, committed: false });
  assert.equal(head(dir), before);
  assert.deepEqual(statusOf(dir), statusBefore);
  assert.deepEqual(statusBefore, { 'staged.txt': 'M ', 'sub/x.txt': ' M', 'untracked.txt': '??' });
});

test('commitPaths: file names with glob characters or a leading dash are taken literally', { skip: NO_PATHSPEC_FILE }, async (t) => {
  const { root } = sandbox(t);
  const dir = userRepo(path.join(root, 'site'), { 'pages/index.vue': '<template/>', 'pages/[id].vue': '<template>id</template>' });
  // Nuxt route files from the web: two new ones, one deleted...
  put(dir, 'pages/[slug].vue', '<template>slug</template>');
  put(dir, 'pages/[...all].vue', '<template>all</template>');
  fs.rmSync(path.join(dir, 'pages', '[id].vue'));
  put(dir, '-n.txt', 'dash');
  // ...and user files those names match as globs: [slug] matches "s", [...all] "a", [id] "i".
  // Git matches an existing file by its exact name anyway; a deleted one is where a glob would
  // reach the user's files.
  put(dir, 'pages/s.vue', 'mine');
  put(dir, 'pages/a.vue', 'mine');
  put(dir, 'pages/i.vue', 'mine');

  const r = await commitPaths(dir, ['pages/[slug].vue', 'pages/[...all].vue', 'pages/[id].vue', '-n.txt'], 'chore: pull');
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.committed, true);
  assert.deepEqual(headChanges(dir), ['A -n.txt', 'A pages/[...all].vue', 'A pages/[slug].vue', 'D pages/[id].vue']);
  assert.deepEqual(statusOf(dir), { 'pages/a.vue': '??', 'pages/i.vue': '??', 'pages/s.vue': '??' });
});

test('commitPaths: a path in another letter case names the same file only on Windows and macOS', { skip: NO_PATHSPEC_FILE }, async (t) => {
  const { root } = sandbox(t);
  const dir = userRepo(path.join(root, 'site'), { 'Docs/Read Me.md': 'v1' });
  const before = head(dir);
  put(dir, 'Docs/Read Me.md', 'v2');

  const r = await commitPaths(dir, ['docs/READ ME.MD'], 'chore: pull');
  if (caseInsensitive()) {
    assert.equal(r.ok, true, r.reason);
    assert.equal(r.committed, true);
    assert.deepEqual(headChanges(dir), ['M Docs/Read Me.md'], 'committed under the name git knows');
    assert.deepEqual(statusOf(dir), {});
  } else {
    assert.deepEqual(r, { ok: true, committed: false });
    assert.equal(head(dir), before);
    assert.deepEqual(statusOf(dir), { 'Docs/Read Me.md': ' M' });
  }
});

// ---- failures ----

test('commitAll / commitPaths: a failing git command is reported by its fatal line (stale index.lock)', { skip: NO_PATHSPEC_FILE }, async (t) => {
  const { root } = sandbox(t);
  const dir = userRepo(path.join(root, 'site'));
  put(dir, 'index.html', 'x');
  fs.writeFileSync(path.join(dir, '.git', 'index.lock'), '');

  // git explains this over several lines; the fatal: line is the one that says what is wrong
  const all = await commitAll(dir, 'chore: clone');
  assert.equal(all.ok, false);
  assert.match(all.reason, /^fatal: .*index\.lock/);
  assert.doesNotMatch(all.reason, /\n|Another git process/, 'just the fatal: line');

  const some = await commitPaths(dir, ['index.html'], 'chore: pull');
  assert.equal(some.ok, false);
  assert.match(some.reason, /^fatal: .*index\.lock/);
  assert.doesNotMatch(some.reason, /\n|Another git process/);
  assert.equal(hasCommit(dir), false);
});

test('commitAll / commitPaths: a missing user.name/user.email becomes a how-to-fix message', { skip: NO_PATHSPEC_FILE }, async (t) => {
  const { root, globalConfig } = sandbox(t);
  const dir = userRepo(path.join(root, 'site'));
  put(dir, 'index.html', 'x');
  // No identity anywhere: none configured, none in the environment, and git may not guess one
  // from the user and host names (that guess works on some machines and not on others).
  fs.writeFileSync(globalConfig, '[user]\n\tuseConfigOnly = true\n');
  for (const key of [...Object.keys(IDENTITY), 'EMAIL']) delete process.env[key];

  const r = await commitAll(dir, 'chore: clone');
  assert.equal(r.ok, false);
  assert.match(r.reason, /git config --global user\.name/);
  assert.match(r.reason, /git config --global user\.email/);
  assert.doesNotMatch(r.reason, /fatal|tell me who you are/i, "git's own text is replaced");

  assert.deepEqual(await commitPaths(dir, ['index.html'], 'chore: pull'), r);
  assert.equal(hasCommit(dir), false);
});
