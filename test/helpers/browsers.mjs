// Hides the installed browsers from findBrowser() (src/browser-login.mjs), so a test can reach the
// "no browser" errors of the separate login window without ever starting a real browser.
// No side effects at import: exports functions only.
import fs from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { browserCandidates } from '../../src/browser-login.mjs';

const execFileP = promisify(execFile);

/** The variables under which Windows installs Chrome, Edge and Cốc Cốc (see browserCandidates). */
const FOLDER_VARS = ['ProgramFiles', 'ProgramFiles(x86)', 'LOCALAPPDATA'];
/**
 * Windows sets ProgramFiles of every new 64-bit process from this one (and of a 32-bit process from
 * ProgramFiles(x86)), whatever the parent passed: a child process only loses Program Files with it.
 */
const CHILD_VARS = [...FOLDER_VARS, 'ProgramW6432'];

/**
 * `name` spelled as this environment spells it: Windows names are case-insensitive, and a copy of
 * process.env must replace them, not hold a second spelling next to them.
 */
const spelledHere = (name) => Object.keys(process.env).find((key) => key.toUpperCase() === name.toUpperCase()) ?? name;

/**
 * Environment variables that point the browser folders at `emptyDir`, for this process and for the
 * processes it starts. `found` names the browsers still found with them (chrome, edge, coccoc): none
 * on Windows; elsewhere the folders are fixed, so a test that needs a browser to be missing skips when
 * it is installed there. Before a test starts a process that might open a browser, it asks that
 * process's view with browsersSeenBy().
 */
export function browserlessEnv(emptyDir) {
  const env = Object.fromEntries(CHILD_VARS.map((name) => [spelledHere(name), emptyDir]));
  const folders = Object.fromEntries(FOLDER_VARS.map((name) => [name, emptyDir]));
  const found = Object.entries(browserCandidates(folders))
    .filter(([, files]) => files.some((file) => fs.existsSync(file)))
    .map(([name]) => name);
  return { env, found };
}

/**
 * The browsers (chrome, edge, coccoc) that findBrowser() finds in a Node process started with
 * process.env and then `env`, as runCli() starts the command line: the system may change a variable
 * on the way into a new process, so only that process can say it finds none.
 */
export async function browsersSeenBy(env) {
  const module = new URL('../../src/browser-login.mjs', import.meta.url).href;
  const code = [
    `import fs from 'node:fs';`,
    `import { browserCandidates } from ${JSON.stringify(module)};`,
    'const found = Object.entries(browserCandidates()).filter(([, files]) => files.some((file) => fs.existsSync(file)));',
    'console.log(JSON.stringify(found.map(([name]) => name)));',
  ].join('\n');
  const { stdout } = await execFileP(process.execPath, ['--input-type=module', '-e', code], {
    env: { ...process.env, ...env },
    timeout: 30_000,
  });
  return JSON.parse(stdout);
}

/**
 * Sets `vars` in process.env (null deletes) for the rest of the test; t.after() puts back what was
 * there. On Windows process.env is case-insensitive, so the spelling of a name does not matter here.
 */
export function setEnvFor(t, vars) {
  const saved = Object.fromEntries(Object.keys(vars).map((name) => [name, process.env[name]]));
  const apply = (values) => {
    for (const [name, value] of Object.entries(values)) {
      if (value == null) delete process.env[name];
      else process.env[name] = value;
    }
  };
  apply(vars);
  t.after(() => apply(saved));
}
