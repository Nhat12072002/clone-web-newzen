import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Absolute path of a program on PATH, or null.
 *
 * On Windows a bare-name spawn ("git") looks in the working folder before PATH, so a git.exe that
 * happened to be downloaded into a project would run instead of the real one. Resolving the
 * program here, from absolute PATH entries only, closes that door for every call the tool makes.
 */
export function findOnPath(name, { env = process.env, platform = process.platform } = {}) {
  const exts = platform === 'win32' ? ['.exe', '.com'] : [''];
  const dirs = String(env.PATH ?? env.Path ?? '').split(platform === 'win32' ? ';' : ':');
  for (const raw of dirs) {
    const dir = raw.trim().replace(/^"(.*)"$/, '$1');
    if (!dir || !(platform === 'win32' ? path.win32 : path.posix).isAbsolute(dir)) continue;
    for (const ext of exts) {
      const file = path.join(dir, `${name}${ext}`);
      try {
        if (fs.statSync(file).isFile()) return file;
      } catch {}
    }
  }
  return null;
}

/** Windows' own programs, by absolute path. */
export function windowsTool(name) {
  const root = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
  switch (name) {
    case 'explorer':
      return path.join(root, 'explorer.exe');
    case 'powershell':
      return path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    default:
      throw new Error(`unknown tool ${name}`);
  }
}

/** Starts a program detached and forgets it; failures are ignored. */
export function launchDetached(file, args) {
  try {
    const child = spawn(file, args, { stdio: 'ignore', detached: true, windowsHide: false });
    child.on('error', () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}

/**
 * Opens a web address in the default browser, or a folder in the file manager, without a shell.
 * Callers pass only http(s) URLs they built themselves or folders they checked exist.
 */
export function openExternal(target) {
  if (process.platform === 'win32') return launchDetached(windowsTool('explorer'), [target]);
  if (process.platform === 'darwin') return launchDetached('/usr/bin/open', [target]);
  const opener = findOnPath('xdg-open');
  return opener ? launchDetached(opener, [target]) : false;
}
