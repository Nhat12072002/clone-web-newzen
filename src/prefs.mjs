import fs from 'node:fs/promises';
import { statSync } from 'node:fs';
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

/**
 * Where new clones go unless the user picks a folder: the last folder used, else the Desktop (also
 * one that OneDrive keeps, as Windows sets up by default), else the home folder. Never the current
 * folder: the app's shortcut starts it in its install folder, which an update or an uninstall wipes.
 * `home` and `env` are for the tests.
 */
export function defaultCloneRoot(prefs = {}, { home = os.homedir(), env = process.env } = {}) {
  if (typeof prefs.cloneRoot === 'string' && isDir(prefs.cloneRoot)) return prefs.cloneRoot;
  const oneDrives = [env.OneDrive, env.OneDriveConsumer, env.OneDriveCommercial].filter((dir) => typeof dir === 'string' && dir);
  const desktops = [
    path.join(home, 'Desktop'),
    ...oneDrives.map((dir) => path.join(dir, 'Desktop')),
    path.join(home, 'OneDrive', 'Desktop'),
  ];
  return desktops.find(isDir) ?? home;
}
