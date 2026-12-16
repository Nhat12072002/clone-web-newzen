import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createApi } from './helpers/mock-api.mjs';
import { tmpDir, runCli, makePng } from './helpers/util.mjs';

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

test('--version prints the package version', async (t) => {
  const home = tmpDir(t);
  const { code, stdout } = await runCli(['--version'], { env: { NEWZEN_HOME: home } });
  assert.equal(code, 0);
  assert.match(stdout.trim(), /^\d+\.\d+\.\d+$/);
});
