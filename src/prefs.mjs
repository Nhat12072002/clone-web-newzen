import fs from 'node:fs/promises';
import { existsSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { settings } from './config.mjs';

const prefsFile = () => path.join(settings().home, 'config.json');

/** Small user preferences (e.g. the folder new clones go into). Never holds credentials. */
export async function loadPrefs() {
  try {
    const value = JSON.parse(await fs.readFile(prefsFile(), 'utf8'));
    return value && typeof value === 'object' ? value : {};
  } catch {
    return {};
  }
}

export async function savePrefs(patch) {
  const next = { ...(await loadPrefs()), ...patch };
  await fs.mkdir(settings().home, { recursive: true });
  await fs.writeFile(prefsFile(), `${JSON.stringify(next, null, 2)}\n`);
  return next;
}

const isDir = (dir) => {
  try {
    return statSync(dir).isDirectory();
  } catch {
    return false;
  }
};

/** Where the interactive mode suggests putting new clones: the last folder used, else the Desktop. */
export function defaultCloneRoot(prefs = {}) {
  if (typeof prefs.cloneRoot === 'string' && isDir(prefs.cloneRoot)) return prefs.cloneRoot;
  const desktop = path.join(os.homedir(), 'Desktop');
  return existsSync(desktop) ? desktop : process.cwd();
}
