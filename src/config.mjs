import os from 'node:os';
import path from 'node:path';
import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

const trimSlash = (url) => String(url).replace(/\/+$/, '');

export const VERSION = pkg.version;

/** Folder, inside a cloned project, that holds the tool's own bookkeeping. */
export const META_DIR = '.newzen';

export const USER_AGENT = `newzen-clone/${VERSION} (node ${process.version}; ${process.platform})`;

/**
 * Runtime settings. Read on every call, so tests (and power users) can point the tool
 * at another server through environment variables.
 */
export function settings() {
  const home = process.env.NEWZEN_HOME || path.join(os.homedir(), '.newzen-clone');
  return {
    appUrl: trimSlash(process.env.NEWZEN_APP_URL || 'https://apps.newzensite.com'),
    apiUrl: trimSlash(process.env.NEWZEN_API_URL || 'https://api.newzensite.com'),
    home,
    authFile: path.join(home, 'auth.json'),
    profileDir: path.join(home, 'browser-profile'),
  };
}
