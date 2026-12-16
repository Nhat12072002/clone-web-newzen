#!/usr/bin/env node
// This check must run (and explain itself) even on a Node.js too old for the rest, so this file keeps
// to syntax that Node.js 10 can parse: no static imports, no top-level await, no ?. or ??, no class
// fields. The command line itself is src/cli-main.mjs, loaded only once the check has passed.
const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 18 || (major === 18 && minor < 17)) {
  console.error(`newzen-clone cần Node.js 18.17 trở lên (đang chạy ${process.version}). Tải bản mới tại https://nodejs.org`);
  process.exit(1);
}
// Windows: programs started by bare name are never looked up in the current folder (defence in
// depth; the tool also resolves every program it starts to an absolute path).
if (process.platform === 'win32') process.env.NoDefaultCurrentDirectoryInExePath = '1';

import('../src/cli-main.mjs')
  .then((cli) => cli.run(process.argv.slice(2)))
  .catch((err) => {
    // The command line could not load (a damaged copy, a bug in src/) or run() itself threw. Rethrown
    // on purpose: Node.js reports the unhandled rejection the way it reported the uncaught error when
    // this file awaited the imports, failing line included. The exit code is 1 even where Node.js is
    // told to only warn about unhandled rejections.
    process.exitCode = 1;
    throw err;
  });
