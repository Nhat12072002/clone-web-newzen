// What cloning and pulling mean, shared by the command line and the web UI. Nothing here prints,
// except the progress bar syncProject draws on stderr unless showProgress is false.
import fs from 'node:fs/promises';
import path from 'node:path';
import { settings, VERSION } from './config.mjs';
import { NewzenApi } from './api.mjs';
import { resolveToken, isExpired, refreshFromCookies } from './auth.mjs';
import { makeFilter, planEntries, safeDirName } from './paths.mjs';
import { extOf } from './content.mjs';
import { syncProject, readProject, writeProject } from './sync.mjs';
import { initRepo, commitAll, commitPaths, hasCommits } from './git.mjs';
import { loadPrefs, savePrefs } from './prefs.mjs';
import { clean } from './ui.mjs';
import { UsageError } from './errors.mjs';

/** Name to show for the user object of /me ({username, email, user_profile:{firstname, lastname}}). */
export function displayName(user) {
  const profile = user?.user_profile;
  const fullName = [profile?.firstname, profile?.lastname].filter((part) => typeof part === 'string' && part.trim()).join(' ');
  const handle = user?.username || user?.name || user?.email || '';
  return clean(fullName && handle ? `${fullName} (${handle})` : fullName || handle);
}

const textOf = (value) => ((typeof value === 'string' || typeof value === 'number') && String(value).trim() ? clean(String(value).trim()) : null);

/** Display label, default folder name and organization of a project from /project/site/view. */
export function describeProject(project, target) {
  const name = textOf(project?.name);
  const code = textOf(project?.code);
  const domain = textOf(project?.domain_stable) ?? textOf(project?.domain);
  return {
    name,
    code,
    domain,
    label: [name, domain].filter(Boolean).join(' · ') || `project #${target.projectId}`,
    dirName: safeDirName(textOf(project?.slug)) || safeDirName(code) || safeDirName(name) || `project-${target.projectId}`,
    orgId: target.orgId ?? project?.organization?.id ?? project?.organization_id ?? null,
  };
}

/** Project details, or null when the API will not say (only an expired login is an error here). */
export async function fetchProject(api, projectId) {
  try {
    return await api.viewProject(projectId);
  } catch (err) {
    if (err?.code === 'UNAUTHORIZED') throw err;
    return null;
  }
}

/**
 * An API client for the current login: --token, then NEWZEN_TOKEN, then the saved login (renewed
 * from the saved browser session when it has expired). Returns { api, auth } or null.
 * `loginHint` ends the message of an UNAUTHORIZED error for the saved login: the command line passes
 * its own command; without one the message names no way to log in again (the UI words its own).
 */
export async function connect({ flagToken, loginHint = '' } = {}) {
  const s = settings();
  let auth = await resolveToken({ flagToken, authFile: s.authFile });
  if (auth?.stored && isExpired(auth.token)) {
    const fresh = await refreshFromCookies({ authFile: s.authFile, appUrl: s.appUrl }).catch(() => null);
    auth = fresh && !isExpired(fresh) ? { token: fresh, source: s.authFile, stored: true } : null;
  }
  if (!auth) return null;
  const hint =
    auth.source === '--token'
      ? 'Token truyền bằng --token bị từ chối.'
      : auth.source === 'NEWZEN_TOKEN'
        ? 'Token trong biến môi trường NEWZEN_TOKEN bị từ chối — xoá hoặc cập nhật biến này (nó được dùng trước token đã lưu).'
        : loginHint;
  const api = new NewzenApi({
    token: auth.token,
    apiUrl: s.apiUrl,
    unauthorizedHint: hint,
    onUnauthorized: auth.stored ? () => refreshFromCookies({ authFile: s.authFile, appUrl: s.appUrl }) : null,
  });
  return { api, auth };
}

/**
 * What is at `dir`, for deciding where a project goes:
 *   new | empty        → clone into it
 *   clone              → already a clone of this project: pull instead
 *   other-clone        → a clone of another project
 *   occupied | file    → something else is there
 */
export async function inspectFolder(dir, projectId) {
  const abs = path.resolve(dir);
  let stat;
  try {
    stat = await fs.stat(abs);
  } catch (err) {
    if (err.code === 'ENOENT') return { state: 'new', dir: abs };
    return { state: 'error', dir: abs, error: err.message };
  }
  if (!stat.isDirectory()) return { state: 'file', dir: abs };
  let entries;
  try {
    entries = await fs.readdir(abs);
  } catch (err) {
    return { state: 'error', dir: abs, error: err.message };
  }
  if (!entries.length) return { state: 'empty', dir: abs };
  const meta = await readProject(abs).catch(() => null);
  if (meta?.projectId) return { state: Number(meta.projectId) === Number(projectId) ? 'clone' : 'other-clone', dir: abs, meta };
  return { state: 'occupied', dir: abs, count: entries.length };
}

const CATEGORIES = [
  ['pages', 'Trang & component', ['html', 'htm', 'vue', 'jsx', 'tsx', 'svelte', 'astro', 'php', 'twig', 'liquid', 'hbs', 'ejs', 'pug', 'njk']],
  ['styles', 'CSS', ['css', 'scss', 'sass', 'less', 'styl', 'pcss']],
  ['scripts', 'JavaScript', ['js', 'mjs', 'cjs', 'ts', 'mts', 'cts']],
  ['images', 'Ảnh', ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'ico', 'avif', 'bmp', 'tif', 'tiff', 'heic']],
  ['fonts', 'Font', ['woff', 'woff2', 'ttf', 'otf', 'eot']],
  ['media', 'Video & âm thanh', ['mp4', 'webm', 'mov', 'm4v', 'mkv', 'mp3', 'wav', 'ogg', 'm4a']],
  ['data', 'Dữ liệu & cấu hình', ['json', 'yml', 'yaml', 'xml', 'md', 'txt', 'csv', 'toml', 'ini', 'lock', 'env', 'map']],
];

/** Counts per kind of file, the top-level entries, and the list of paths, for previews. */
export function summarizeListing(items) {
  const plan = planEntries(items);
  const byExt = new Map(CATEGORIES.flatMap(([key, , exts]) => exts.map((ext) => [ext, key])));
  const counts = new Map();
  const top = new Map();
  for (const { rel } of plan.files) {
    const key = byExt.get(extOf(rel)) ?? 'other';
    counts.set(key, (counts.get(key) ?? 0) + 1);
    const [first, ...rest] = rel.split('/');
    const entry = top.get(first) ?? { name: first, type: rest.length ? 'dir' : 'file', files: 0 };
    entry.files += 1;
    top.set(first, entry);
  }
  for (const folder of plan.dirs) {
    const first = folder.split('/')[0];
    if (!top.has(first)) top.set(first, { name: first, type: 'dir', files: 0 });
  }
  const labels = Object.fromEntries(CATEGORIES.map(([key, label]) => [key, label]));
  const folders = new Set(plan.dirs);
  for (const { rel } of plan.files) {
    const parts = rel.split('/');
    for (let i = 1; i < parts.length; i += 1) folders.add(parts.slice(0, i).join('/'));
  }
  return {
    fileCount: plan.files.length,
    folderCount: folders.size,
    categories: [...CATEGORIES.map(([key]) => key), 'other']
      .filter((key) => counts.get(key))
      .map((key) => ({ key, label: labels[key] ?? 'Khác', count: counts.get(key) })),
    top: [...top.values()].sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }) : a.type === 'dir' ? -1 : 1)),
    paths: plan.files.map((f) => f.rel).slice(0, 20_000),
    dirs: plan.dirs,
    skipped: plan.skipped,
  };
}

/**
 * Include patterns for a choice of top-level entries (folders and root files), or [] for "everything".
 * A leading "/" anchors a root file, so picking index.html does not also pick pages/index.html.
 * "/name" matches a folder itself as well as everything in it, so a picked empty folder is created too.
 * globToRegExp trims a pattern, so "/name" would lose the space a name ends in (a no-break space is a
 * valid last character even on Windows) and pick the folder without it: such a folder keeps "/name/**",
 * which picks everything in it, though not the folder itself when it is empty.
 * A pick that names none of the entries (all gone from the web since the preview) is refused: [] would
 * download the whole project.
 */
export function selectionToInclude(top, chosen) {
  const picked = new Set(chosen);
  const entries = top.filter((entry) => picked.has(entry.name));
  if (picked.size && !entries.length) {
    throw new UsageError('Các mục bạn chọn không còn trên web. Bấm “Xem project” để tải lại danh sách.');
  }
  if (top.every((entry) => picked.has(entry.name))) return [];
  return entries.map((entry) => (entry.type === 'dir' && entry.name !== entry.name.trimEnd() ? `/${entry.name}/**` : `/${entry.name}`));
}

/** Clones a project into `dir`. Returns { result, git, meta, info }. Prints only the progress bar. */
export async function runClone({
  api,
  target,
  project,
  dir,
  include = [],
  exclude = [],
  git = true,
  concurrency = 6,
  force = false,
  signal = null,
  items = null,
  onEvent = null,
  showProgress = true,
}) {
  const s = settings();
  const info = describeProject(project, target);
  const root = path.resolve(dir);
  const meta = {
    projectId: target.projectId,
    orgId: info.orgId,
    name: info.name,
    code: info.code,
    domain: info.domain,
    sourceUrl: target.url ?? (info.orgId ? `${s.appUrl}/organization-${info.orgId}/projects/${target.projectId}/files` : null),
    appUrl: s.appUrl,
    apiUrl: s.apiUrl,
    filters: { include, exclude },
    git: Boolean(git),
    clonedAt: new Date().toISOString(),
    tool: `newzen-clone@${VERSION}`,
  };
  await writeProject(root, meta);

  // The repository comes first, so .git exists before any file from the web is written.
  let gitResult = null;
  if (git) {
    gitResult = await initRepo(root);
    if (!gitResult.ok) {
      meta.git = false;
      await writeProject(root, meta);
    }
  }

  const result = await syncProject({
    api,
    projectId: target.projectId,
    dir: root,
    mode: 'clone',
    force,
    concurrency,
    filter: makeFilter(include, exclude),
    signal,
    items,
    onEvent,
    showProgress,
  });
  await writeProject(root, { ...meta, lastSyncAt: new Date().toISOString() });
  if (!result.unauthorized && !result.aborted && gitResult?.ok) {
    gitResult = await commitAll(root, `chore: clone NewZenSite project ${target.projectId}${info.name ? ` (${info.name})` : ''}`);
  }
  if (!result.unauthorized) await rememberRecent({ projectId: target.projectId, name: info.name, domain: info.domain, dir: root });
  return { result, git: gitResult, meta, info };
}

/** Pulls web changes into an existing clone. Returns { result, git, filters }. Prints only the progress bar. */
export async function runPull({
  api,
  dir,
  meta,
  include = [],
  exclude = [],
  force = false,
  allowMassDelete = false,
  dryRun = false,
  concurrency = 6,
  commit = false,
  signal = null,
  items = null,
  onEvent = null,
  showProgress = true,
}) {
  const root = path.resolve(dir);
  // Filters given now apply to this pull only; the ones saved at clone time stay the default.
  const filters = {
    include: include?.length ? include : (meta.filters?.include ?? []),
    exclude: exclude?.length ? exclude : (meta.filters?.exclude ?? []),
  };
  const result = await syncProject({
    api,
    projectId: meta.projectId,
    dir: root,
    mode: 'pull',
    force,
    allowMassDelete,
    dryRun,
    concurrency,
    filter: makeFilter(filters.include, filters.exclude),
    signal,
    items,
    onEvent,
    showProgress,
  });
  if (!dryRun) await writeProject(root, { ...meta, lastSyncAt: new Date().toISOString() });

  let gitResult = null;
  if (!dryRun && !result.unauthorized && !result.aborted) {
    if (meta.git && !hasCommits(root)) {
      // The clone stopped before its first commit: finish what it started.
      // runClone makes the repository before it downloads, so the repository is there, with no commit yet.
      // This pull finished the download, so it makes the clone's commit of every file, as runClone does
      // once its download ends: also when some files failed (a later pull retries them).
      gitResult = await commitAll(root, `chore: clone NewZenSite project ${meta.projectId}${meta.name ? ` (${meta.name})` : ''}`);
    } else if (commit) {
      const changed = [...result.added, ...result.updated, ...result.deleted];
      if (changed.length) {
        gitResult = await commitPaths(
          root,
          changed,
          `chore: pull NewZenSite project ${meta.projectId} (+${result.added.length} ~${result.updated.length} -${result.deleted.length})`,
        );
      }
    }
  }
  if (!dryRun && !result.unauthorized) await rememberRecent({ projectId: meta.projectId, name: meta.name, domain: meta.domain, dir: root });
  return { result, git: gitResult, filters };
}

/** Remembers a clone for the "recent" list (newest first, at most 12). */
export async function rememberRecent({ projectId, name, domain, dir }) {
  try {
    const prefs = await loadPrefs();
    const key = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
    // An entry whose dir is not a string (a hand-edited config.json) is dropped, as listRecent skips it.
    const list = (Array.isArray(prefs.recent) ? prefs.recent : []).filter((entry) => typeof entry?.dir === 'string' && entry.dir && key(entry.dir) !== key(dir));
    list.unshift({ projectId, name: name ?? null, domain: domain ?? null, dir: path.resolve(dir), at: new Date().toISOString() });
    await savePrefs({ recent: list.slice(0, 12), cloneRoot: path.dirname(path.resolve(dir)) });
  } catch {}
}

/** The recent list, each with whether its folder still holds the clone. */
export async function listRecent() {
  const prefs = await loadPrefs();
  const list = Array.isArray(prefs.recent) ? prefs.recent : [];
  return Promise.all(
    list
      .filter((entry) => entry && typeof entry.dir === 'string')
      .map(async (entry) => {
        const meta = await readProject(entry.dir).catch(() => null);
        return {
          projectId: entry.projectId,
          name: textOf(meta?.name ?? entry.name),
          domain: textOf(meta?.domain ?? entry.domain),
          dir: entry.dir,
          at: meta?.lastSyncAt ?? entry.at ?? null,
          exists: Boolean(meta?.projectId),
        };
      }),
  );
}

export async function forgetRecent(dir) {
  const prefs = await loadPrefs();
  const key = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
  const list = (Array.isArray(prefs.recent) ? prefs.recent : []).filter((entry) => typeof entry?.dir === 'string' && entry.dir && key(entry.dir) !== key(dir));
  await savePrefs({ recent: list });
}
