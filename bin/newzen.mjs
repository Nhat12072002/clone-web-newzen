#!/usr/bin/env node
// No static imports: this check must run (and explain itself) even on a Node.js too old for the rest.
const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 18 || (major === 18 && minor < 17)) {
  console.error(`newzen-clone cần Node.js 18.17 trở lên (đang chạy ${process.version}). Tải bản mới tại https://nodejs.org`);
  process.exit(1);
}
// Windows: programs started by bare name are never looked up in the current folder (defence in
// depth; the tool also resolves every program it starts to an absolute path).
if (process.platform === 'win32') process.env.NoDefaultCurrentDirectoryInExePath = '1';

const { parseArgs } = await import('node:util');

const { VERSION } = await import('../src/config.mjs');
const { log, setDebug, isDebug } = await import('../src/ui.mjs');
const { UsageError } = await import('../src/errors.mjs');
const commands = await import('../src/commands.mjs');

const options = {
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean', short: 'v' },
  debug: { type: 'boolean' },
  token: { type: 'string' },
  browser: { type: 'string' },
  paste: { type: 'boolean' },
  auto: { type: 'boolean' },
  'no-open': { type: 'boolean' },
  background: { type: 'boolean' },
  port: { type: 'string' },
  'allow-mass-delete': { type: 'boolean' },
  fresh: { type: 'boolean' },
  all: { type: 'boolean' },
  include: { type: 'string', multiple: true },
  exclude: { type: 'string', multiple: true },
  concurrency: { type: 'string', short: 'j' },
  force: { type: 'boolean', short: 'f' },
  'dry-run': { type: 'boolean', short: 'n' },
  'no-git': { type: 'boolean' },
  commit: { type: 'boolean' },
  json: { type: 'boolean' },
  depth: { type: 'string' },
};

async function main(argv) {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, options, allowPositionals: true, strict: true });
  } catch (err) {
    throw new UsageError(`${err.message}\nXem hướng dẫn: newzen --help`);
  }
  const { values: opts, positionals } = parsed;
  if (opts.debug) setDebug(true);
  if (opts.version) {
    console.log(VERSION);
    return 0;
  }
  const [command, ...args] = positionals;
  if (opts.help || command === 'help') {
    console.log(commands.HELP);
    return 0;
  }
  if (!command) {
    if (process.stdin.isTTY && process.stdout.isTTY) return commands.cmdStart(opts);
    console.log(commands.HELP);
    return 0;
  }
  const expectAtMost = (n) => {
    if (args.length > n) throw new UsageError(`Thừa tham số: ${args.slice(n).join(' ')}\nXem hướng dẫn: newzen --help`);
  };
  switch (command) {
    case 'ui':
    case 'gui':
      expectAtMost(0);
      return commands.cmdUi(opts);
    case 'start':
    case 'i':
      expectAtMost(0);
      return commands.cmdStart(opts);
    case 'login':
      expectAtMost(0);
      return commands.cmdLogin(opts);
    case 'logout':
      expectAtMost(0);
      return commands.cmdLogout(opts);
    case 'whoami':
      expectAtMost(0);
      return commands.cmdWhoami(opts);
    case 'ls':
    case 'list':
      expectAtMost(1);
      return commands.cmdLs(args[0], opts);
    case 'clone':
      expectAtMost(2);
      return commands.cmdClone(args[0], args[1], opts);
    case 'pull':
    case 'sync':
      expectAtMost(1);
      return commands.cmdPull(args[0], opts);
    default:
      throw new UsageError(`Không có lệnh "${command}". Xem hướng dẫn: newzen --help`);
  }
}

try {
  const code = await main(process.argv.slice(2));
  process.exitCode = typeof code === 'number' ? code : 0;
} catch (err) {
  if (err instanceof UsageError) {
    log.error(err.message);
    process.exitCode = 2;
  } else {
    log.error(err?.message || String(err));
    if (isDebug()) console.error(err?.stack);
    else if (err?.code !== 'UNAUTHORIZED') log.plain('  Thêm --debug để xem chi tiết.');
    process.exitCode = 1;
  }
}
