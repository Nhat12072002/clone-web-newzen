import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { META_DIR, VERSION } from './config.mjs';
import { planEntries, resolveInside, foldFor, toSafeRelative, containment } from './paths.mjs';
import { downloadItem } from './content.mjs';
import { Progress, clean } from './ui.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const DIR = Symbol('directory');
const BUSY_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);

/** Mass-deletion guard: more than this many files, and more than half of what is tracked. */
const MASS_DELETE_MIN = 10;

export const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

/**
 * What the manifest records about a file: its sha256 and size, and for text files `lf`, the hash
 * with CRLF line endings turned into LF. Git on Windows can rewrite a file with CRLF endings
 * without anyone editing it; comparing `lf` keeps such a file counted as unchanged.
 */
export function fingerprint(bytes) {
  const hash = sha256(bytes);
  if (bytes.subarray(0, 8000).includes(0)) return { sha256: hash, size: bytes.length };
  const lf = bytes.includes(13) ? sha256(Buffer.from(bytes.toString('latin1').replace(/\r\n/g, '\n'), 'latin1')) : hash;
  return { sha256: hash, size: bytes.length, lf };
}

/** Whether two fingerprints (or manifest entries) are the same content, ignoring CRLF vs LF in text. */
export function sameContent(a, b) {
  if (!a || !b || a === DIR || b === DIR) return false;
  if (a.sha256 && a.sha256 === b.sha256) return true;
  return Boolean(a.lf && b.lf && a.lf === b.lf);
}

/**
 * Whether the local file (a fingerprint) is still the version a reported conflict recorded:
 * `conflict.local` is its sha256 and `conflict.localLf` its LF hash, compared like sameContent(),
 * so git rewriting the file with CRLF is not taken for a merge. Manifests written before
 * `localLf` existed hold only the raw hash: a file that had LF endings then still matches it
 * through the LF hash of the file as it is now.
 */
function unchangedSinceConflict(local, conflict) {
  if (sameContent(local, { sha256: conflict.local, lf: conflict.localLf })) return true;
  return Boolean(local.lf && conflict.localLf === undefined && local.lf === conflict.local);
}

export function metaFiles(dir) {
  const base = path.join(path.resolve(dir), META_DIR);
  return {
    dir: base,
    project: path.join(base, 'project.json'),
    manifest: path.join(base, 'manifest.json'),
    conflicts: path.join(base, 'conflicts'),
    backup: path.join(base, 'backup'),
    tmp: path.join(base, 'tmp'),
    lock: path.join(base, 'lock'),
  };
}

export async function readJson(file) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw new Error(`Không đọc được ${file}: ${err.message}`);
  }
}

let tmpSeq = 0;

/**
 * Writes through a temp file + rename, so an interrupted run never leaves a half-written file.
 * With `tmpDir` the temp file lives there (the project's .newzen/tmp/, which git ignores),
 * otherwise next to the target.
 */
export async function writeAtomic(abs, bytes, { tmpDir = null } = {}) {
  tmpSeq += 1;
  const seq = tmpSeq; // taken before any await: parallel writes must never share a temp name
  const tmp = tmpDir ? path.join(tmpDir, `${process.pid}-${seq}.tmp`) : `${abs}.newzen-tmp-${process.pid}-${seq}`;
  await fs.mkdir(path.dirname(abs), { recursive: true });
  if (tmpDir) await fs.mkdir(tmpDir, { recursive: true });
  try {
    await fs.writeFile(tmp, bytes);
  } catch (err) {
    await fs.rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
  for (let i = 0; ; i += 1) {
    try {
      await fs.rename(tmp, abs);
      return;
    } catch (err) {
      // Windows: antivirus or the indexer can hold a just-written file for a moment.
      if (i < 6 && BUSY_CODES.has(err.code)) {
        await sleep(80 * (i + 1));
        continue;
      }
      if (err.code === 'EXDEV') {
        await fs.copyFile(tmp, abs).finally(() => fs.rm(tmp, { force: true }).catch(() => {}));
        return;
      }
      await fs.rm(tmp, { force: true }).catch(() => {});
      throw err;
    }
  }
}

export async function writeJson(file, data) {
  await writeAtomic(file, Buffer.from(`${JSON.stringify(data, null, 2)}\n`, 'utf8'));
}

export const readProject = (dir) => readJson(metaFiles(dir).project);
export const writeProject = (dir, data) => writeJson(metaFiles(dir).project, data);

export async function isEmptyDir(dir) {
  try {
    return (await fs.readdir(dir)).length === 0;
  } catch (err) {
    if (err.code === 'ENOENT') return true;
    if (err.code === 'ENOTDIR') return false;
    throw err;
  }
}

/** Fingerprint of a local file; null if missing, DIR if a folder sits at that path. */
async function localFingerprint(abs) {
  try {
    const stat = await fs.stat(abs);
    if (stat.isDirectory()) return DIR;
    return fingerprint(await fs.readFile(abs));
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return null;
    throw err;
  }
}

const exists = (abs) =>
  fs.access(abs).then(
    () => true,
    () => false,
  );

/** Removes now-empty folders from `from` up to (not including) `root`; never follows a link. */
async function pruneEmptyDirs(root, from) {
  const stop = path.resolve(root);
  let current = path.resolve(from);
  while (current.length > stop.length && current.startsWith(stop + path.sep)) {
    try {
      const stat = await fs.lstat(current);
      if (stat.isSymbolicLink() || !stat.isDirectory()) return;
      await fs.rmdir(current);
    } catch {
      return;
    }
    current = path.dirname(current);
  }
}

async function pool(items, size, worker) {
  let next = 0;
  const lanes = Array.from({ length: Math.max(1, Math.min(size, items.length)) }, async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      await worker(items[index], index);
    }
  });
  await Promise.all(lanes);
}

const isAlive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
};

/** One sync at a time per folder (the CLI and the web UI could otherwise both write into it). */
async function acquireLock(meta) {
  await fs.mkdir(meta.dir, { recursive: true });
  for (let i = 0; i < 2; i += 1) {
    try {
      const handle = await fs.open(meta.lock, 'wx');
      await handle.writeFile(String(process.pid));
      await handle.close();
      return () => fs.rm(meta.lock, { force: true }).catch(() => {});
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      const pid = Number.parseInt(await fs.readFile(meta.lock, 'utf8').catch(() => ''), 10);
      if (pid && isAlive(pid)) {
        throw new Error(`Thư mục này đang được đồng bộ bởi một tiến trình newzen khác (pid ${pid}). Chờ nó xong rồi chạy lại.`);
      }
      await fs.rm(meta.lock, { force: true });
    }
  }
  throw new Error(`Không tạo được ${meta.lock}`);
}

/** Manifest entries whose key is still a safe relative path (a hand-edited manifest cannot reach .git/). */
function loadPrevious(files, platform) {
  const out = {};
  if (!files || typeof files !== 'object') return out;
  for (const [rel, info] of Object.entries(files)) {
    const safe = toSafeRelative(rel, { platform });
    if (safe.ok && safe.rel === rel && info && typeof info === 'object') out[rel] = info;
  }
  return out;
}

/** Where each per-file outcome is listed in the result. */
const RESULT_LIST = {
  added: 'added',
  updated: 'updated',
  unchanged: 'unchanged',
  keptLocal: 'keptLocal',
  deletedLocally: 'deletedLocally',
  conflict: 'conflicts',
  resolved: 'resolved',
};

const sortKeys = (object) => Object.fromEntries(Object.entries(object).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));

/**
 * Downloads the project's files into `dir`.
 *
 * clone: writes every remote file.
 * pull:  three-way compares remote, local and the last synced version (manifest):
 *   - only the web changed        → update the local file
 *   - only you changed it         → keep yours (also when you deleted it)
 *   - both changed (or no record) → conflict: keep yours, save the web copy to .newzen/conflicts/.
 *                                   Once you edit the file (merge) or delete that copy, the next
 *                                   pull counts the conflict as resolved. A rewrite that only
 *                                   changes line endings (git and CRLF) is not an edit.
 *   - removed on the web          → delete locally, unless you modified it
 *   With `force`, the web wins every conflict that is still open, a file you deleted comes back,
 *   and a file removed on the web is deleted even if you modified it; your version is first
 *   copied to .newzen/backup/. A conflict you resolved since it was reported stays resolved and
 *   keeps your version, as without `force`.
 *   Unless `allowMassDelete` is set (`force` alone never deletes in bulk), an empty listing stops
 *   the run, and a pull that would delete more than ten files and more than half of the tracked
 *   ones keeps them. The empty listing throws an error with code EMPTY_LISTING; the bulk deletion
 *   is skipped, with a warning and `result.massDelete` (code MASS_DELETE). Their messages name no
 *   way to allow it: the command line and the UI each add their own (a flag, an option).
 *
 * Never sends anything but GET requests; nothing on the web is changed.
 * `onEvent` receives {type:'start'|'file'|'deleted'|'done', ...} for live progress displays.
 */
export async function syncProject({
  api,
  projectId,
  dir,
  mode = 'clone',
  force = false,
  allowMassDelete = false,
  dryRun = false,
  concurrency = 6,
  filter = null,
  signal = null,
  platform = process.platform,
  items = null,
  onEvent = null,
  showProgress = true,
}) {
  const started = Date.now();
  const root = path.resolve(dir);
  const meta = metaFiles(root);
  const fold = foldFor(platform);
  const emit = (event) => {
    try {
      onEvent?.(event);
    } catch {}
  };
  const inScope = (rel) => !filter || filter(rel);

  const previous = mode === 'pull' ? loadPrevious((await readJson(meta.manifest))?.files, platform) : {};
  const previousByKey = new Map(Object.entries(previous).map(([rel, info]) => [fold(rel), { rel, info }]));
  const lookupPrevious = (rel) => (rel in previous ? { rel, info: previous[rel] } : previousByKey.get(fold(rel)) ?? null);

  const remoteItems = items ?? (await api.listFiles(projectId, { signal }));
  const plan = planEntries(remoteItems, { filter, platform });

  const result = {
    mode,
    dryRun,
    total: plan.files.length,
    added: [],
    updated: [],
    unchanged: [],
    deleted: [],
    keptLocal: [],
    deletedLocally: [],
    keptDeleted: [],
    conflicts: [],
    resolved: [],
    backedUp: [],
    failed: [],
    warnings: [],
    skipped: plan.skipped,
    bytes: 0,
    aborted: false,
    unauthorized: null,
    /** Set when the mass-delete guard kept the files: { code: 'MASS_DELETE', vanished, tracked, warning }. */
    massDelete: null,
    durationMs: 0,
  };

  const tracked = Object.keys(previous).filter(inScope).length;
  if (mode === 'pull' && tracked > 0 && plan.files.length === 0 && !allowMassDelete) {
    throw Object.assign(new Error('Web trả về danh sách file rỗng — dừng lại để không xoá nhầm file ở máy. Kiểm tra lại project trên web.'), {
      code: 'EMPTY_LISTING',
      tracked,
    });
  }

  if (!dryRun) await fs.mkdir(root, { recursive: true });
  const release = dryRun ? () => {} : await acquireLock(meta);
  try {
    if (!dryRun) await fs.rm(meta.tmp, { recursive: true, force: true }).catch(() => {});
    const guard = await containment(root);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const write = async (abs, bytes) => {
      if (!dryRun) await writeAtomic(abs, bytes, { tmpDir: meta.tmp });
    };
    /** --force: keeps your version before the web one replaces or removes it. */
    const backup = async (rel, abs) => {
      if (!dryRun) {
        const target = resolveInside(path.join(meta.backup, stamp), rel);
        await fs.mkdir(path.dirname(target), { recursive: true });
        await fs.copyFile(abs, target);
      }
      result.backedUp.push(rel);
    };

    const next = {};

    // 1. Files gone from the web. Runs before the downloads, so a file that became a folder (or
    //    the reverse) is cleared out of the way first.
    const remoteKeys = new Set(plan.files.map((f) => fold(f.rel)));
    const skippedKeys = new Set(
      plan.skipped
        .map((s) => toSafeRelative(s.path, { platform }))
        .filter((s) => s.ok)
        .map((s) => fold(s.rel)),
    );
    const removals = [];
    for (const [rel, info] of Object.entries(previous)) {
      const key = fold(rel);
      if (remoteKeys.has(key)) continue;
      if (skippedKeys.has(key) || !inScope(rel)) next[rel] = info;
      else removals.push([rel, info]);
    }
    if (removals.length > MASS_DELETE_MIN && removals.length > tracked / 2 && !allowMassDelete) {
      for (const [rel, info] of removals) next[rel] = info;
      const warning = `${removals.length}/${tracked} file đã biến mất khỏi web — không xoá ở máy cho an toàn.`;
      result.warnings.push(warning);
      // `warning` lets a front end find this entry among the warnings and add how to allow it.
      result.massDelete = { code: 'MASS_DELETE', vanished: removals.length, tracked, warning };
      removals.length = 0;
    }
    for (const [rel, info] of removals) {
      if (signal?.aborted) {
        next[rel] = info;
        continue;
      }
      try {
        const abs = resolveInside(root, rel);
        await guard(abs);
        const local = await localFingerprint(abs);
        if (local === null || local === DIR) continue; // already gone, or replaced by a folder: forget it
        const edited = !sameContent(local, info);
        if (edited && !force) {
          result.keptDeleted.push(rel); // yours now: no longer tracked, never touched again
          continue;
        }
        if (edited) await backup(rel, abs);
        if (!dryRun) {
          await fs.rm(abs, { force: true, maxRetries: 4, retryDelay: 100 });
          await pruneEmptyDirs(root, path.dirname(abs));
        }
        result.deleted.push(rel);
        emit({ type: 'deleted', path: rel });
      } catch (err) {
        next[rel] = info;
        result.failed.push({ path: rel, error: `không xoá được: ${clean(err?.message || err)}` });
      }
    }

    // 2. Downloads.
    const progress = showProgress ? new Progress(plan.files.length) : null;
    emit({ type: 'start', total: plan.files.length, mode, dryRun });
    const processed = new Set();
    let done = 0;
    try {
      await pool(plan.files, concurrency, async ({ rel, item }) => {
        if (result.unauthorized || signal?.aborted) return;
        const hit = lookupPrevious(rel);
        const base = hit?.info ?? null;
        let size = 0;
        let status = null;
        let error = null;
        try {
          const abs = resolveInside(root, rel);
          await guard(abs);
          const { bytes, warning } = await downloadItem(api, projectId, item, { signal });
          size = bytes.length;
          result.bytes += size;
          if (warning) result.warnings.push(`${rel}: ${clean(warning)}`);
          if (hit && hit.rel !== rel && mode === 'pull') {
            result.warnings.push(`"${hit.rel}" trên web đã đổi thành "${rel}" (khác hoa/thường)`);
          }
          const entry = fingerprint(bytes);
          const local = await localFingerprint(abs);
          if (local === DIR) throw new Error('ở máy đang có một thư mục trùng tên');
          const conflictCopy = resolveInside(meta.conflicts, rel);

          if (mode === 'clone') {
            if (local && local.sha256 !== entry.sha256) await backup(rel, abs); // clone --force into a used folder
            if (!local || local.sha256 !== entry.sha256) await write(abs, bytes);
            status = 'added';
            next[rel] = entry;
          } else if (sameContent(local, entry)) {
            status = 'unchanged';
            next[rel] = entry;
          } else if (local === null) {
            if (base && sameContent(entry, base) && !force) {
              status = 'deletedLocally'; // you deleted it and the web did not change it: stays deleted
              next[rel] = base;
            } else {
              await write(abs, bytes);
              status = 'added';
              next[rel] = entry;
            }
          } else if (base && sameContent(local, base)) {
            await write(abs, bytes);
            status = 'updated';
            next[rel] = entry;
          } else if (base && sameContent(entry, base)) {
            status = 'keptLocal';
            next[rel] = base;
          } else if (
            base?.conflict &&
            sameContent(entry, base.conflict.web) &&
            (!unchangedSinceConflict(local, base.conflict) || !(await exists(conflictCopy)))
          ) {
            // The web has not changed since the conflict was reported, and you have since edited the
            // file or deleted the copy: the conflict is resolved, your version stays. Checked before
            // `force`, which only settles the conflicts that are still open.
            status = 'resolved';
            next[rel] = entry;
            if (!dryRun) await fs.rm(conflictCopy, { force: true }).catch(() => {});
          } else if (force) {
            await backup(rel, abs);
            await write(abs, bytes);
            status = 'updated';
            next[rel] = entry;
          } else {
            if (!dryRun) await writeAtomic(conflictCopy, bytes);
            status = 'conflict';
            const { conflict, ...plainBase } = base ?? {};
            next[rel] = { ...plainBase, conflict: { web: entry, local: local.sha256, localLf: local.lf } };
          }
        } catch (err) {
          if (err?.code === 'UNAUTHORIZED') {
            result.unauthorized ??= err;
            return;
          }
          if (err?.code === 'ABORTED' || signal?.aborted) return;
          error = clean(err?.message || String(err));
          status = 'failed';
          result.failed.push({ path: rel, error });
          if (hit) next[hit.rel] = hit.info;
        } finally {
          if (status) {
            processed.add(rel);
            done += 1;
            if (RESULT_LIST[status]) result[RESULT_LIST[status]].push(rel);
            progress?.tick(rel, size);
            emit({ type: 'file', path: rel, status, bytes: size, error, done, total: plan.files.length, totalBytes: result.bytes });
          }
        }
      });
    } finally {
      progress?.stop();
    }
    result.aborted = Boolean(signal?.aborted);
    const interrupted = result.aborted || Boolean(result.unauthorized);

    // Files the run never reached keep what was known about them.
    for (const { rel } of plan.files) {
      if (processed.has(rel)) continue;
      const hit = lookupPrevious(rel);
      if (hit) next[hit.rel] = hit.info;
    }

    if (!dryRun && !interrupted) {
      for (const folder of plan.dirs) {
        try {
          const abs = resolveInside(root, folder);
          await guard(path.join(abs, 'x'));
          await fs.mkdir(abs, { recursive: true });
        } catch (err) {
          result.warnings.push(`${folder}/: ${clean(err.message)}`);
        }
      }
    }

    if (!dryRun) {
      await writeJson(meta.manifest, {
        version: 1,
        tool: `newzen-clone@${VERSION}`,
        projectId,
        syncedAt: new Date().toISOString(),
        complete: !interrupted && result.failed.length === 0,
        files: sortKeys(next),
      });
      await fs.rm(meta.tmp, { recursive: true, force: true }).catch(() => {});
    }
  } finally {
    await release();
  }

  result.durationMs = Date.now() - started;
  emit({ type: 'done', result });
  return result;
}
