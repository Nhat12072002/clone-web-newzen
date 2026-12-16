import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { createApi } from './helpers/mock-api.mjs';
import { PROJECT_ROOT, tmpDir, runCli, makePng } from './helpers/util.mjs';

function projectConfig() {
  return {
    items: [
      { path: 'index.html', extras_field: { name: 'index', extension: 'html' } },
      { path: 'css/site.css', extras_field: { name: 'site', extension: 'css' } },
      { path: 'img/logo.png', extras_field: { name: 'logo', extension: 'png' } },
      { path: 'empty/' },
    ],
    content: { 'index.html': '<h1>Home</h1>', 'css/site.css': 'body{color:red}' },
    asset: { 'img/logo.png': { body: makePng(), contentType: 'image/png' } },
    view: { name: 'Demo Site', slug: 'demo-site' },
    me: { name: 'CLI User', email: 'cli@example.com' },
  };
}

function envFor(server, home, extra = {}) {
  return {
    NEWZEN_HOME: home,
    NEWZEN_API_URL: server.origin,
    NEWZEN_APP_URL: server.origin,
    ...extra,
  };
}

const gitEnv = {
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
};

test('ls: prints the project tree', async (t) => {
  const server = await createApi(projectConfig());
  const home = tmpDir(t);
  t.after(() => server.close());
  const { code, stdout } = await runCli(['ls', '5'], { env: envFor(server, home, { NEWZEN_TOKEN: 'test-token' }) });
  assert.equal(code, 0);
  assert.match(stdout, /index\.html/);
  assert.match(stdout, /css/);
  assert.match(stdout, /logo\.png/);
});

test('ls --json: prints the raw listing as JSON', async (t) => {
  const server = await createApi(projectConfig());
  const home = tmpDir(t);
  t.after(() => server.close());
  const { code, stdout } = await runCli(['ls', '5', '--json'], { env: envFor(server, home, { NEWZEN_TOKEN: 'test-token' }) });
  assert.equal(code, 0);
  const parsed = JSON.parse(stdout);
  assert.ok(Array.isArray(parsed));
  assert.ok(parsed.some((i) => i.path === 'index.html'));
});

test('clone: downloads files, creates a git commit, excludes .newzen from git', async (t) => {
  const server = await createApi(projectConfig());
  const home = tmpDir(t);
  const work = tmpDir(t);
  t.after(() => server.close());
  const { code, stdout } = await runCli(['clone', '5', 'site'], {
    cwd: work,
    env: envFor(server, home, { NEWZEN_TOKEN: 'test-token', ...gitEnv }),
  });
  assert.equal(code, 0, stdout);
  const cloned = path.join(work, 'site');
  assert.equal(fs.readFileSync(path.join(cloned, 'index.html'), 'utf8'), '<h1>Home</h1>');
  assert.ok(fs.existsSync(path.join(cloned, 'img', 'logo.png')));
  assert.ok(fs.existsSync(path.join(cloned, '.newzen', 'manifest.json')));

  // a commit exists
  const log = spawnSync('git', ['-C', cloned, 'log', '--oneline'], { encoding: 'utf8' });
  assert.equal(log.status, 0, log.stderr);
  assert.ok(log.stdout.trim().length > 0);

  // .newzen is not tracked, but project files are
  const tracked = spawnSync('git', ['-C', cloned, 'ls-files'], { encoding: 'utf8' }).stdout;
  assert.ok(/index\.html/.test(tracked));
  assert.ok(!/\.newzen\//.test(tracked), '.newzen must be excluded from git');
});

test('clone --no-git: does not create a repository', async (t) => {
  const server = await createApi(projectConfig());
  const home = tmpDir(t);
  const work = tmpDir(t);
  t.after(() => server.close());
  const { code } = await runCli(['clone', '5', 'site', '--no-git'], { cwd: work, env: envFor(server, home, { NEWZEN_TOKEN: 'test-token' }) });
  assert.equal(code, 0);
  assert.ok(!fs.existsSync(path.join(work, 'site', '.git')));
});

test('clone: refuses a non-empty directory with exit code 2', async (t) => {
  const server = await createApi(projectConfig());
  const home = tmpDir(t);
  const work = tmpDir(t);
  fs.mkdirSync(path.join(work, 'taken'));
  fs.writeFileSync(path.join(work, 'taken', 'keep.txt'), 'mine');
  t.after(() => server.close());
  const { code, stderr } = await runCli(['clone', '5', 'taken'], { cwd: work, env: envFor(server, home, { NEWZEN_TOKEN: 'test-token' }) });
  assert.equal(code, 2);
  assert.match(stderr, /đã có dữ liệu|--force/);
});

test('pull: applies a web change; --dry-run writes nothing', async (t) => {
  const config = projectConfig();
  const server = await createApi(config);
  const home = tmpDir(t);
  const work = tmpDir(t);
  t.after(() => server.close());
  const env = envFor(server, home, { NEWZEN_TOKEN: 'test-token', ...gitEnv });

  const clone = await runCli(['clone', '5', 'site', '--no-git'], { cwd: work, env });
  assert.equal(clone.code, 0);
  const cloned = path.join(work, 'site');

  // change the web content, then pull for real
  config.content['index.html'] = '<h1>Changed</h1>';
  const pull = await runCli(['pull'], { cwd: cloned, env });
  assert.equal(pull.code, 0);
  assert.equal(fs.readFileSync(path.join(cloned, 'index.html'), 'utf8'), '<h1>Changed</h1>');

  // change again, pull --dry-run must not touch disk
  config.content['index.html'] = '<h1>Third</h1>';
  const dry = await runCli(['pull', '--dry-run'], { cwd: cloned, env });
  assert.equal(dry.code, 0);
  assert.match(dry.stdout + dry.stderr, /Xem trước|dry-run/);
  assert.equal(fs.readFileSync(path.join(cloned, 'index.html'), 'utf8'), '<h1>Changed</h1>');
});

test('pull: an empty listing stops with exit 1 and says how to allow the deletion from the command line', async (t) => {
  const config = projectConfig();
  const server = await createApi(config);
  const home = tmpDir(t);
  const work = tmpDir(t);
  t.after(() => server.close());
  const env = envFor(server, home, { NEWZEN_TOKEN: 'test-token' });
  assert.equal((await runCli(['clone', '5', 'site', '--no-git'], { cwd: work, env })).code, 0);
  const cloned = path.join(work, 'site');

  config.items = [];
  const stopped = await runCli(['pull'], { cwd: cloned, env });
  assert.equal(stopped.code, 1, stopped.stderr);
  assert.match(stopped.stderr, /danh sách file rỗng/);
  assert.ok(stopped.stderr.includes('Chạy lại với --allow-mass-delete nếu đúng là web đã xoá chúng.'), stopped.stderr);
  assert.ok(fs.existsSync(path.join(cloned, 'index.html')), 'nothing was deleted');

  const allowed = await runCli(['pull', '--allow-mass-delete'], { cwd: cloned, env });
  assert.equal(allowed.code, 0, allowed.stderr);
  assert.equal(fs.existsSync(path.join(cloned, 'index.html')), false);
});

test('pull: files that mostly vanished from the web are kept, with the hint to allow it from the command line', async (t) => {
  const pages = Array.from({ length: 12 }, (_, i) => `p${String(i).padStart(2, '0')}.html`);
  const config = { ...projectConfig(), items: pages.map((page) => ({ path: page })), content: Object.fromEntries(pages.map((page) => [page, `<h1>${page}</h1>`])) };
  const server = await createApi(config);
  const home = tmpDir(t);
  const work = tmpDir(t);
  t.after(() => server.close());
  const env = envFor(server, home, { NEWZEN_TOKEN: 'test-token' });
  assert.equal((await runCli(['clone', '5', 'site', '--no-git'], { cwd: work, env })).code, 0);
  const cloned = path.join(work, 'site');

  config.items = [{ path: pages[0] }]; // 11 of the 12 files are gone from the web
  const held = await runCli(['pull'], { cwd: cloned, env });
  assert.equal(held.code, 0, held.stderr);
  assert.match(held.stderr, /1 cảnh báo/);
  assert.ok(
    held.stdout.includes('11/12 file đã biến mất khỏi web — không xoá ở máy cho an toàn. Chạy lại với --allow-mass-delete nếu đúng là web đã xoá chúng.'),
    held.stdout,
  );
  assert.ok(pages.every((page) => fs.existsSync(path.join(cloned, page))), 'every file is kept');

  const allowed = await runCli(['pull', '--allow-mass-delete'], { cwd: cloned, env });
  assert.equal(allowed.code, 0, allowed.stderr);
  assert.deepEqual(
    pages.filter((page) => fs.existsSync(path.join(cloned, page))),
    [pages[0]],
  );
  assert.ok(!`${allowed.stdout}${allowed.stderr}`.includes('--allow-mass-delete'), allowed.stdout);
});

test('whoami: reports the signed-in account', async (t) => {
  const server = await createApi(projectConfig());
  const home = tmpDir(t);
  t.after(() => server.close());
  const { code, stdout } = await runCli(['whoami'], { env: envFor(server, home, { NEWZEN_TOKEN: 'test-token' }) });
  assert.equal(code, 0);
  assert.match(stdout, /CLI User/);
});

test('login --token then logout: writes and removes auth.json', async (t) => {
  const server = await createApi(projectConfig());
  const home = tmpDir(t);
  t.after(() => server.close());
  const env = envFor(server, home);
  const login = await runCli(['login', '--token', 'my-token'], { env });
  assert.equal(login.code, 0);
  const authFile = path.join(home, 'auth.json');
  assert.ok(fs.existsSync(authFile));
  assert.equal(JSON.parse(fs.readFileSync(authFile, 'utf8')).token, 'my-token');

  const logout = await runCli(['logout'], { env });
  assert.equal(logout.code, 0);
  assert.ok(!fs.existsSync(authFile));
});

test('unknown command exits with code 2', async (t) => {
  const home = tmpDir(t);
  const { code, stderr } = await runCli(['bogus-command'], { env: { NEWZEN_HOME: home } });
  assert.equal(code, 2);
  assert.match(stderr, /Không có lệnh|--help/);
});

test('an invalid token surfaces as a UNAUTHORIZED failure (exit 1)', async (t) => {
  const config = projectConfig();
  config.requireAuth = true;
  config.token = 'the-right-token';
  const server = await createApi(config);
  const home = tmpDir(t);
  t.after(() => server.close());
  const { code, stderr } = await runCli(['whoami'], { env: envFor(server, home, { NEWZEN_TOKEN: 'the-wrong-token' }) });
  assert.equal(code, 1);
  assert.match(stderr, /401|hết hạn|đăng nhập/);
});

test('a saved login the API refuses ends with the command to log in again (exit 1)', async (t) => {
  const config = projectConfig();
  config.requireAuth = true;
  config.token = 'the-right-token';
  const server = await createApi(config);
  const home = tmpDir(t);
  t.after(() => server.close());
  fs.writeFileSync(path.join(home, 'auth.json'), JSON.stringify({ method: 'paste', token: 'an-old-token', cookies: [] }));
  const { code, stderr } = await runCli(['whoami'], { env: envFor(server, home, { NEWZEN_TOKEN: '' }) });
  assert.equal(code, 1);
  assert.ok(stderr.includes('Phiên đăng nhập đã hết hạn hoặc token sai (401). Chạy lại: newzen login'), stderr);
});

/**
 * Runs the interactive mode (cmdStart, what `newzen` runs in a terminal) in a child process that
 * reads its answers from `input`. Resolves with { code, stdout, stderr }.
 */
function runInteractive(input, env) {
  const commands = pathToFileURL(path.join(PROJECT_ROOT, 'src', 'commands.mjs')).href;
  const script = `import { cmdStart } from ${JSON.stringify(commands)};\nawait cmdStart({});`;
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], { env: { ...process.env, NO_COLOR: '1', ...env } });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('the interactive mode did not end'));
    }, 30_000);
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
    child.stdin.end(input);
  });
}

test('interactive mode: a listing in a shape the tool does not know is a warning that ends with the hint about --debug', async (t) => {
  const server = await createApi({ ...projectConfig(), listing: { status: true, data: { files: 'somewhere else' } } });
  const home = tmpDir(t);
  t.after(() => server.close());
  // Project 5, then Enter to leave.
  const { code, stderr } = await runInteractive('5\n\n', envFor(server, home, { NEWZEN_TOKEN: 'test-token', NEWZEN_DEBUG: '' }));
  assert.equal(code, 0, stderr);
  // No command line hint follows a failed listing here (the loop goes on), so the warning has its own.
  assert.equal(stderr, '⚠ Không mở được project 5: Không đọc được danh sách file (phản hồi có định dạng lạ). Chạy lại với --debug để xem.\n');
});

test('--help: pull --force lists everything it takes from the web', async (t) => {
  const home = tmpDir(t);
  const { code, stdout } = await runCli(['--help'], { env: { NEWZEN_HOME: home } });
  assert.equal(code, 0);
  assert.ok(stdout.includes('pull:  lấy bản web cho các xung đột chưa gộp, tải lại file đã xoá ở máy và\n'), stdout);
  assert.ok(stdout.includes('xoá cả file đã sửa mà web đã xoá; bản ở máy được sao lưu vào .newzen/backup/'), stdout);
});

test('--version prints the package version', async (t) => {
  const home = tmpDir(t);
  const { code, stdout } = await runCli(['--version'], { env: { NEWZEN_HOME: home } });
  assert.equal(code, 0);
  assert.match(stdout.trim(), /^\d+\.\d+\.\d+$/);
});
