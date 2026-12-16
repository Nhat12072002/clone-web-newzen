import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { META_DIR } from './config.mjs';
import { findOnPath } from './exec.mjs';
import { caseInsensitive } from './paths.mjs';

let gitPath;
/** git by absolute path (never a git.exe that sits in the project folder). */
const gitExe = () => (gitPath === undefined ? (gitPath = findOnPath('git')) : gitPath);

function git(dir, args, { input } = {}) {
  const exe = gitExe();
  if (!exe) return { status: null, error: new Error('không tìm thấy git trong PATH') };
  return spawnSync(exe, ['-c', 'core.safecrlf=false', '-c', 'core.quotepath=false', ...args], {
    cwd: dir,
    input,
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 256 * 1024 * 1024,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });
}

/** The most useful line of a failed git run: its fatal:/error: line, else the first one. */
function failure(res) {
  if (res.error) return { ok: false, reason: res.error.message };
  const lines = `${res.stderr || ''}\n${res.stdout || ''}`
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.some((line) => /tell me who you are|user\.email|user\.name/i.test(line))) {
    return { ok: false, reason: 'git chưa có tên/email người commit. Chạy: git config --global user.name "Tên" và git config --global user.email "email"' };
  }
  return { ok: false, reason: lines.find((line) => /^(fatal|error):/i.test(line)) || lines[0] || `git thoát với mã ${res.status}` };
}

export function hasGit() {
  const exe = gitExe();
  return Boolean(exe) && spawnSync(exe, ['--version'], { encoding: 'utf8', windowsHide: true }).status === 0;
}

/**
 * { inRepo, top }: whether `dir` is in a git repository, and whether it is the top folder of a work tree.
 * A .git folder or a bare repository (or a folder inside one) is in a repository but in no work tree,
 * so it is never a top: there rev-parse --show-cdup succeeds with empty output, hence --is-inside-work-tree.
 */
function repoState(dir) {
  const res = git(dir, ['rev-parse', '--is-inside-work-tree', '--show-cdup']);
  if (res.status !== 0) return { inRepo: false, top: false };
  const [inside, cdup = ''] = res.stdout.split(/\r?\n/);
  return { inRepo: true, top: inside.trim() === 'true' && cdup.trim() === '' };
}

export function isRepoRoot(dir) {
  return hasGit() && repoState(path.resolve(dir)).top;
}

/** Whether the repository at `dir` has a commit yet (a repository made by initRepo has none at first). */
export function hasCommits(dir) {
  return git(path.resolve(dir), ['rev-parse', '--verify', '-q', 'HEAD']).status === 0;
}

/** Keeps the tool's .newzen/ folder out of commits without touching the project's own .gitignore. */
async function excludeMetaDir(dir) {
  const res = git(dir, ['rev-parse', '--git-path', 'info/exclude']);
  if (res.status !== 0) throw new Error(failure(res).reason);
  const file = path.resolve(dir, res.stdout.trim());
  let text = '';
  try {
    text = await fs.readFile(file, 'utf8');
  } catch {}
  const line = `/${META_DIR}/`;
  if (text.split(/\r?\n/).includes(line)) return;
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.appendFile(file, `${text && !text.endsWith('\n') ? '\n' : ''}# newzen-clone\n${line}\n`);
}

/**
 * Makes `dir` a git repository (unless it already is one) and keeps .newzen/ out of it.
 * Called before a clone downloads anything, so .git exists before any file from the web.
 * A repository created here keeps the server's bytes as they are (core.autocrlf=false).
 * Refuses to work inside a repository that `dir` is merely nested in.
 * Returns { ok, created } or { ok: false, reason }.
 */
export async function initRepo(dir) {
  const root = path.resolve(dir);
  if (!hasGit()) return { ok: false, reason: 'không tìm thấy git trong PATH' };
  const state = repoState(root);
  if (state.inRepo && !state.top) return { ok: false, reason: 'thư mục nằm trong một git repo khác, bỏ qua bước git' };
  if (!state.inRepo) {
    const res = git(root, ['init', '-q']);
    if (res.status !== 0) return failure(res);
    git(root, ['config', 'core.autocrlf', 'false']);
    git(root, ['config', 'core.safecrlf', 'false']);
  }
  try {
    await excludeMetaDir(root);
  } catch (err) {
    return { ok: false, reason: `không ghi được danh sách loại trừ của git: ${err.message}` };
  }
  return { ok: true, created: !state.inRepo };
}

function commit(dir, message, { pathspecs = null } = {}) {
  const args = pathspecs
    ? ['--literal-pathspecs', 'commit', '-q', '-m', message, '--pathspec-from-file=-', '--pathspec-file-nul']
    : ['commit', '-q', '-m', message];
  const res = git(dir, args, { input: pathspecs ?? undefined });
  if (res.status !== 0) {
    if (/nothing to commit|no changes added/i.test(`${res.stdout}${res.stderr}`)) return { ok: true, committed: false };
    return failure(res);
  }
  const head = git(dir, ['rev-parse', '--short', 'HEAD']);
  return { ok: true, committed: true, hash: head.stdout.trim() };
}

/** Commits everything in the repository at `dir` (used right after a clone). */
export async function commitAll(dir, message) {
  const root = path.resolve(dir);
  const ready = await initRepo(root);
  if (!ready.ok) return ready;
  let res = git(root, ['add', '-A']);
  if (res.status !== 0) return failure(res);
  res = git(root, ['diff', '--cached', '--quiet']);
  if (res.status === 0) return { ok: true, committed: false };
  return commit(root, message);
}

/** Paths that git status reports as changed (staged, unstaged or untracked), from `status -z`. */
function changedPaths(dir) {
  const res = git(dir, ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
  if (res.status !== 0) return null;
  const out = [];
  const fields = res.stdout.split('\0');
  for (let i = 0; i < fields.length; i += 1) {
    const field = fields[i];
    if (field.length < 4) continue;
    out.push(field.slice(3));
    if (/[RC]/.test(field.slice(0, 2))) i += 1; // a rename/copy is followed by its source path
  }
  return out;
}

/**
 * Commits only `paths` (what a pull changed), never the user's own edits or staged work.
 * Paths git does not see as changed are left out. Needs git 2.26+ (--pathspec-from-file).
 */
export async function commitPaths(dir, paths, message) {
  const root = path.resolve(dir);
  if (!hasGit()) return { ok: false, reason: 'không tìm thấy git trong PATH' };
  if (!repoState(root).top) return { ok: false, reason: 'thư mục chưa phải git repo (hoặc nằm trong repo khác)' };
  const changed = changedPaths(root);
  if (!changed) return { ok: false, reason: 'không đọc được git status' };
  const fold = caseInsensitive() ? (p) => p.toLowerCase() : (p) => p;
  const wanted = new Set(paths.map(fold));
  const list = [...new Set(changed.filter((p) => wanted.has(fold(p))))];
  if (!list.length) return { ok: true, committed: false };
  const input = list.join('\0');
  const res = git(root, ['--literal-pathspecs', 'add', '-A', '--pathspec-from-file=-', '--pathspec-file-nul'], { input });
  if (res.status !== 0) return failure(res);
  return commit(root, message, { pathspecs: input });
}
