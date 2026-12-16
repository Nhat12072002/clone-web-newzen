import { execFile } from 'node:child_process';
import { windowsTool } from './exec.mjs';

const READERS = {
  win32: [
    [
      windowsTool('powershell'),
      ['-NoProfile', '-NonInteractive', '-Command', '[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; Get-Clipboard -Raw'],
    ],
  ],
  darwin: [['pbpaste', []]],
  linux: [
    ['wl-paste', ['--no-newline']],
    ['xclip', ['-selection', 'clipboard', '-o']],
    ['xsel', ['--clipboard', '--output']],
  ],
};

/** Text currently on the clipboard, or null when it cannot be read. Never throws. */
export async function readClipboard() {
  for (const [command, args] of READERS[process.platform] ?? READERS.linux) {
    const text = await new Promise((resolve) => {
      execFile(command, args, { encoding: 'utf8', timeout: 5000, maxBuffer: 1024 * 1024, windowsHide: true }, (err, stdout) =>
        resolve(err ? null : stdout),
      );
    });
    if (text !== null) return text;
  }
  return null;
}
