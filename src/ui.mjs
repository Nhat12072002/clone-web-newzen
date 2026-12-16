import { format } from 'node:util';

const colorFor = (stream) => Boolean(stream?.isTTY) && !('NO_COLOR' in process.env) && process.env.TERM !== 'dumb';
/** Messages go to both stdout and stderr, so color only when neither is redirected (no escape codes in files). */
const COLOR = colorFor(process.stdout) && colorFor(process.stderr);
const paint = (open, close) => (text) => (COLOR ? `\u001b[${open}m${text}\u001b[${close}m` : String(text));

export const c = {
  bold: paint(1, 22),
  dim: paint(2, 22),
  red: paint(31, 39),
  green: paint(32, 39),
  yellow: paint(33, 39),
  cyan: paint(36, 39),
  gray: paint(90, 39),
};

/**
 * Escapes characters that a terminal would act on instead of print: C0/C1 controls (escape sequences
 * can clear the screen or fake output lines) and bidi overrides (they reorder what is shown).
 * Used on every string that comes from the server: file paths, messages, project names.
 */
const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
export const clean = (value) =>
  String(value ?? '').replace(UNSAFE, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`);

let debugEnabled = Boolean(process.env.NEWZEN_DEBUG);
export const setDebug = (on) => {
  debugEnabled = Boolean(on);
};
export const isDebug = () => debugEnabled;

/** The progress bar currently drawn on stderr, so log lines can clear it first and redraw it after. */
let activeProgress = null;

function emit(stream, prefix, args) {
  activeProgress?.clear();
  stream.write(`${prefix ? `${prefix} ` : ''}${format(...args)}\n`);
  activeProgress?.redraw();
}

export const log = {
  plain: (...args) => emit(process.stdout, '', args),
  info: (...args) => emit(process.stdout, c.cyan('›'), args),
  ok: (...args) => emit(process.stdout, c.green('✔'), args),
  warn: (...args) => emit(process.stderr, c.yellow('⚠'), args),
  error: (...args) => emit(process.stderr, c.red('✖'), args),
  debug: (...args) => {
    if (debugEnabled) emit(process.stderr, c.gray('[debug]'), args);
  },
};

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 1024) return `${bytes | 0} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(value < 10 ? 1 : 0)} ${units[unit]}`;
}

export function formatDuration(ms) {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes}m${String(Math.round(seconds % 60)).padStart(2, '0')}s`;
}

export function truncateMiddle(text, max) {
  const s = String(text);
  if (s.length <= max) return s;
  if (max <= 1) return '…';
  const head = Math.ceil((max - 1) / 2);
  const tail = Math.floor((max - 1) / 2);
  return `${s.slice(0, head)}…${tail ? s.slice(-tail) : ''}`;
}

/** A one-line progress bar on stderr. Falls back to a line every 10% when stderr is not a terminal. */
export class Progress {
  constructor(total) {
    this.total = total;
    this.count = 0;
    this.bytes = 0;
    this.current = '';
    this.tty = Boolean(process.stderr.isTTY);
    this.lastDraw = 0;
    this.lastStep = -1;
    this.visible = false;
    activeProgress = this;
    if (total > 0) this.redraw();
  }

  tick(name, bytes = 0) {
    this.count += 1;
    this.bytes += bytes;
    this.current = name;
    if (Date.now() - this.lastDraw >= 80 || this.count >= this.total) this.redraw();
  }

  line() {
    const width = 24;
    const ratio = this.total ? Math.min(1, this.count / this.total) : 1;
    const filled = Math.round(ratio * width);
    const bar = c.green('█'.repeat(filled)) + c.gray('░'.repeat(width - filled));
    const counter = `${String(this.count).padStart(String(this.total).length)}/${this.total}`;
    const head = `${bar} ${counter} · ${formatBytes(this.bytes)}`;
    const plainHead = `${'x'.repeat(width)} ${counter} · ${formatBytes(this.bytes)}`;
    const room = (process.stderr.columns || 100) - plainHead.length - 4;
    return room > 8 && this.current ? `${head} · ${c.dim(truncateMiddle(this.current, room))}` : head;
  }

  redraw() {
    if (activeProgress !== this) return;
    this.lastDraw = Date.now();
    if (this.tty) {
      process.stderr.write(`\r\u001b[2K${this.line()}`);
      this.visible = true;
      return;
    }
    const step = this.total ? Math.floor((this.count / this.total) * 10) : 10;
    if (step !== this.lastStep) {
      this.lastStep = step;
      process.stderr.write(`  … ${this.count}/${this.total} file (${formatBytes(this.bytes)})\n`);
    }
  }

  clear() {
    if (this.tty && this.visible) {
      process.stderr.write('\r\u001b[2K');
      this.visible = false;
    }
  }

  stop() {
    if (activeProgress !== this) return;
    if (this.total > 0) this.redraw();
    if (this.tty && this.visible) process.stderr.write('\n');
    this.visible = false;
    activeProgress = null;
  }
}
