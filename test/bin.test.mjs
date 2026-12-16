// bin/newzen.mjs and the command line it loads (src/cli-main.mjs), run as a user runs them:
// `node bin/newzen.mjs ...` in a child process, with its own NEWZEN_HOME and no server but 127.0.0.1.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createApi } from './helpers/mock-api.mjs';
import { browserlessEnv, browsersSeenBy } from './helpers/browsers.mjs';
import { BIN, PROJECT_ROOT, tmpDir, runCli } from './helpers/util.mjs';

const { version } = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, 'package.json'), 'utf8'));
const HELP_HINT = 'Xem hướng dẫn: newzen --help';
const DEBUG_HINT = '  Thêm --debug để xem chi tiết.\n';

/** No saved login, no token, no debug output and no real server, whatever the developer's environment holds. */
const envFor = (home, extra = {}) => ({
  NEWZEN_HOME: home,
  NEWZEN_TOKEN: '',
  NEWZEN_DEBUG: '',
  NEWZEN_API_URL: 'http://127.0.0.1:9',
  NEWZEN_APP_URL: 'http://127.0.0.1:9',
  ...extra,
});

test('--version and -v print the version from package.json', async (t) => {
  const home = tmpDir(t);
  for (const flag of ['--version', '-v']) {
    const { code, stdout, stderr } = await runCli([flag], { env: envFor(home) });
    assert.equal(code, 0, `${flag}: ${stderr}`);
    assert.equal(stdout, `${version}\n`, flag);
    assert.equal(stderr, '', flag);
  }
});

test('--help, -h, help and no command at all (stdin not a terminal) print the same help', async (t) => {
  const home = tmpDir(t);
  const outputs = [];
  for (const args of [['--help'], ['-h'], ['help'], []]) {
    const label = args.join(' ') || '(no arguments)';
    const { code, stdout, stderr } = await runCli(args, { env: envFor(home) });
    assert.equal(code, 0, `${label}: ${stderr}`);
    assert.equal(stderr, '', label);
    assert.ok(stdout.startsWith(`newzen-clone v${version} — `), `${label} starts with the help header: ${stdout.slice(0, 80)}`);
    outputs.push(stdout);
  }
  assert.ok(
    outputs.every((out) => out === outputs[0]),
    'every way of asking prints the same help',
  );
});

test('an unknown command exits 2 with a Vietnamese message', async (t) => {
  const home = tmpDir(t);
  const { code, stdout, stderr } = await runCli(['lam-gi-do'], { env: envFor(home) });
  assert.equal(code, 2);
  assert.equal(stdout, '');
  assert.equal(stderr, `✖ Không có lệnh "lam-gi-do". ${HELP_HINT}\n`);
});

test('an unknown option exits 2 and points to the help', async (t) => {
  const home = tmpDir(t);
  const { code, stdout, stderr } = await runCli(['--khong-co'], { env: envFor(home) });
  assert.equal(code, 2);
  assert.equal(stdout, '');
  assert.match(stderr, /^✖ .*'--khong-co'/);
  assert.ok(stderr.endsWith(`\n${HELP_HINT}\n`), stderr);
});

test('extra arguments exit 2 and are named', async (t) => {
  const home = tmpDir(t);
  const { code, stdout, stderr } = await runCli(['whoami', 'mot', 'hai'], { env: envFor(home) });
  assert.equal(code, 2);
  assert.equal(stdout, '');
  assert.equal(stderr, `✖ Thừa tham số: mot hai\n${HELP_HINT}\n`);
});

test('any other failure exits 1 with a hint about --debug; --debug prints the stack instead', async (t) => {
  const home = tmpDir(t);
  const dir = tmpDir(t);
  // A clone whose project file is damaged: pull fails before it needs a login or a server.
  fs.mkdirSync(path.join(dir, '.newzen'));
  fs.writeFileSync(path.join(dir, '.newzen', 'project.json'), '{ hỏng');

  const plain = await runCli(['pull', dir], { env: envFor(home) });
  assert.equal(plain.code, 1, plain.stderr);
  assert.match(plain.stderr, /^✖ \S/);
  assert.doesNotMatch(plain.stderr, /^\s+at /m, 'no stack without --debug');
  assert.equal(plain.stdout, DEBUG_HINT);

  const debug = await runCli(['pull', dir, '--debug'], { env: envFor(home) });
  assert.equal(debug.code, 1, debug.stderr);
  assert.match(debug.stderr, /^✖ \S/);
  assert.match(debug.stderr, /^\s+at /m, 'the stack');
  assert.doesNotMatch(debug.stdout, /--debug/);
});

test('a listing in a shape the tool does not know: the message, then the hint about --debug', async (t) => {
  const server = await createApi({ listing: { status: true, data: { files: 'somewhere else' } } });
  t.after(() => server.close());
  const home = tmpDir(t);
  const { code, stdout, stderr } = await runCli(['ls', '5'], {
    env: envFor(home, { NEWZEN_API_URL: server.origin, NEWZEN_APP_URL: server.origin, NEWZEN_TOKEN: 'test-token' }),
  });
  assert.equal(code, 1, stderr);
  assert.equal(stderr, '✖ Không đọc được danh sách file (phản hồi có định dạng lạ).\n');
  assert.equal(stdout, DEBUG_HINT);
});

test('login --auto with no browser to open ends with the command line’s own advice', async (t) => {
  const home = tmpDir(t);
  // The folders Windows installs browsers in point at an empty one, and a case runs only when the
  // command line, started the same way, finds no browser it could open: no browser is ever started.
  const env = envFor(home, { ...browserlessEnv(tmpDir(t, 'newzen-no-browser-')).env, NEWZEN_BROWSER: '' });
  const seen = await browsersSeenBy(env);
  const tryAgain = 'Thử: newzen login --auto --fresh, hoặc newzen login (lấy phiên từ trình duyệt đang dùng).';
  const cases = [
    [['--browser', 'coccoc'], 'Không thấy coccoc trên máy. Thử --browser edge, hoặc dùng: newzen login (không có --auto)', !seen.includes('coccoc')],
    [[], 'Không tìm thấy Chrome, Edge hay Cốc Cốc. Dùng: newzen login (không có --auto)', !seen.length],
  ];
  let ran = 0;
  for (const [args, message, browserless] of cases) {
    if (!browserless) continue; // that browser is installed where this system always looks for it
    const res = await runCli(['login', '--auto', ...args], { env });
    assert.equal(res.code, 2, res.stderr);
    assert.equal(res.stdout, '');
    assert.equal(res.stderr, `✖ ${message}\n${tryAgain}\n`);
    ran += 1;
  }
  if (!ran) t.skip(`${seen.join(', ')} installed where this system always looks for them`);
});

test('a rejected token exits 1 without the --debug hint', async (t) => {
  const server = await createApi({ requireAuth: true, token: 'the-right-token' });
  t.after(() => server.close());
  const home = tmpDir(t);
  const { code, stdout, stderr } = await runCli(['whoami'], {
    env: envFor(home, { NEWZEN_API_URL: server.origin, NEWZEN_APP_URL: server.origin, NEWZEN_TOKEN: 'the-wrong-token' }),
  });
  assert.equal(code, 1, stderr);
  assert.match(stderr, /^✖ \S/);
  assert.doesNotMatch(stdout, /--debug/);
});

test('on a Node.js older than 18.17 it says so in Vietnamese and exits 1 without running the command', (t) => {
  const home = tmpDir(t);
  // Preloaded ahead of bin/newzen.mjs: shows it another Node.js version (process.version stays the real one).
  const preload = path.join(tmpDir(t), 'fake-node-version.cjs');
  fs.writeFileSync(
    preload,
    [
      'try {',
      "  Object.defineProperty(process, 'versions', { value: { ...process.versions, node: process.env.FAKE_NODE_VERSION } });",
      '} catch {',
      '  process.exit(99);',
      '}',
      '',
    ].join('\n'),
  );
  const runAs = (nodeVersion) => {
    const res = spawnSync(process.execPath, ['--require', preload, BIN, '--version'], {
      encoding: 'utf8',
      env: { ...process.env, NO_COLOR: '1', ...envFor(home), FAKE_NODE_VERSION: nodeVersion },
      timeout: 30000,
      windowsHide: true,
    });
    if (res.error) throw res.error;
    return { code: res.status, stdout: res.stdout, stderr: res.stderr };
  };

  const upgrade = `newzen-clone cần Node.js 18.17 trở lên (đang chạy ${process.version}). Tải bản mới tại https://nodejs.org\n`;
  for (const old of ['18.16.1', '16.20.2', '14.7.0', '10.24.1']) {
    const res = runAs(old);
    if (res.code === 99) {
      t.skip('this Node.js does not let process.versions be replaced');
      return;
    }
    assert.equal(res.code, 1, `${old}: ${res.stderr}`);
    assert.equal(res.stderr, upgrade, old);
    assert.equal(res.stdout, '', `${old}: the command never ran`);
  }
  for (const recent of ['18.17.0', '19.0.0']) {
    const res = runAs(recent);
    assert.equal(res.code, 0, `${recent}: ${res.stderr}`);
    assert.equal(res.stdout, `${version}\n`, recent);
  }
});

test('bin/newzen.mjs keeps to syntax an old Node.js can parse, so its version check runs there', () => {
  // Full-line comments may name what they forbid; the code may not use it.
  const code = fs
    .readFileSync(BIN, 'utf8')
    .split('\n')
    .filter((line) => !/^\s*(\/\/|#!)/.test(line))
    .join('\n');
  assert.doesNotMatch(code, /\bawait\b/, 'no await: top-level await needs Node.js 14.8');
  assert.ok(!code.includes('?.'), 'no optional chaining: needs Node.js 14');
  assert.ok(!code.includes('??'), 'no nullish coalescing: needs Node.js 14');
  assert.doesNotMatch(code, /^\s*(import|export)\b(?!\s*\()/m, 'no static import or export: it would load before the check');
  assert.doesNotMatch(code, /\bclass\b/, 'no classes (class fields need Node.js 12)');
  assert.doesNotMatch(code, /\d_\d/, 'no numeric separators: need Node.js 12.5');
  const check = code.indexOf('process.exit(1)');
  const load = code.indexOf("import('../src/cli-main.mjs')");
  assert.ok(check > 0 && load > check, 'the version check comes first, then the command line is loaded');
});
