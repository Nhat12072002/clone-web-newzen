// Test utilities: temp dirs, fixtures, CLI runner. node builtins only, no side effects at import.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const PROJECT_ROOT = fileURLToPath(new URL('../../', import.meta.url));
export const BIN = path.join(PROJECT_ROOT, 'bin', 'newzen.mjs');

/** Fresh temp directory; register cleanup on the test context when given. */
export function tmpDir(t, prefix = 'newzen-test-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  if (t && typeof t.after === 'function') t.after(() => rmrf(dir));
  return dir;
}

export function rmrf(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  } catch {}
}

/** A base64url-encoded JWT with the given payload (signature is a fixed placeholder). */
export function makeJwt(payload, header = { alg: 'HS256', typ: 'JWT' }) {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${b64(header)}.${b64(payload)}.signature`;
}

/** A minimal buffer that passes the PNG magic-byte sniff. */
export function makePng() {
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('IHDR-fake-body-IEND', 'latin1')]);
}

/** A tiny valid GIF (passes the GIF8 sniff). */
export function makeGif() {
  return Buffer.concat([Buffer.from('GIF89a', 'latin1'), Buffer.from([0x01, 0x00, 0x01, 0x00])]);
}

export function writeFileDeep(abs, bytes) {
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, bytes);
}

/** Lays out a cloned project folder: local files plus a .newzen/manifest.json. */
export function setupClone(dir, { files = {}, manifest = null, project = null } = {}) {
  for (const [rel, bytes] of Object.entries(files)) {
    writeFileDeep(path.join(dir, ...rel.split('/')), Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes));
  }
  if (manifest) {
    writeFileDeep(path.join(dir, '.newzen', 'manifest.json'), Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8'));
  }
  if (project) {
    writeFileDeep(path.join(dir, '.newzen', 'project.json'), Buffer.from(`${JSON.stringify(project, null, 2)}\n`, 'utf8'));
  }
}

export function readIfExists(abs) {
  try {
    return fs.readFileSync(abs);
  } catch {
    return null;
  }
}

/** Builds a fake api object (listFiles/readFile/getPublicAsset/fetchPublic) for sync/content tests. */
export function fakeContentApi({ content = {}, asset = {}, publicUrls = {}, items = [], readFile, getPublicAsset, fetchPublic, listFiles } = {}) {
  const res = (v, defaultCt) => {
    if (v && typeof v === 'object' && 'throw' in v) throw v.throw;
    if (Buffer.isBuffer(v)) return { bytes: v, contentType: defaultCt };
    if (typeof v === 'string') return { bytes: Buffer.from(v, 'utf8'), contentType: defaultCt };
    if (v && typeof v === 'object' && 'bytes' in v) {
      return { bytes: Buffer.isBuffer(v.bytes) ? v.bytes : Buffer.from(v.bytes), contentType: v.contentType ?? defaultCt };
    }
    throw new Error('no fake value');
  };
  return {
    async listFiles() {
      if (listFiles) return listFiles();
      return items;
    },
    async readFile(pid, p) {
      if (readFile) return readFile(p);
      if (!(p in content)) throw new Error(`404 read ${p}`);
      return res(content[p], 'text/plain; charset=utf-8');
    },
    async getPublicAsset(pid, p) {
      if (getPublicAsset) return getPublicAsset(p);
      if (!(p in asset)) throw new Error(`404 asset ${p}`);
      return res(asset[p], 'application/octet-stream');
    },
    async fetchPublic(url) {
      if (fetchPublic) return fetchPublic(url);
      if (!(url in publicUrls)) throw new Error(`404 public ${url}`);
      return res(publicUrls[url], 'application/octet-stream');
    },
  };
}

/** Runs bin/newzen.mjs in a child process; resolves with { code, stdout, stderr }. */
export function runCli(args, { env = {}, cwd = process.cwd(), timeoutMs = 30000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [BIN, ...args], {
      cwd,
      env: { ...process.env, NO_COLOR: '1', ...env },
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`CLI timed out: newzen ${args.join(' ')}`));
    }, timeoutMs);
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}
