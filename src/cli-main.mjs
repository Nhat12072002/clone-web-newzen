// The command line itself. bin/newzen.mjs loads this file once it has checked the Node.js version.
import { parseArgs } from 'node:util';
import { VERSION } from './config.mjs';
import { log, setDebug, isDebug } from './ui.mjs';
import { UsageError } from './errors.mjs';
import * as commands from './commands.mjs';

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

/**
 * Runs the command line `newzen <argv...>` and sets process.exitCode: the number the command
 * returned (0 if it returned anything else), 2 for a UsageError, 1 for any other failure.
 */
export async function run(argv) {
  // A command still waiting when the event loop runs dry can never finish: exit with 13, not 0,
  // as Node.js did while bin/newzen.mjs awaited the command at the top level.
  const unfinished = () => {
    process.exitCode ??= 13;
  };
  process.on('beforeExit', unfinished);
  try {
    const code = await main(argv);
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
  } finally {
    process.off('beforeExit', unfinished);
  }
}
