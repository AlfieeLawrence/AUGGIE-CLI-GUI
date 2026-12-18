/**
 * Tail a background sub-agent `.output` file.
 * `fs.watch` plus a 1s stat poll — macOS watch can miss rapid appends under
 * `/var/folders`. ENOENT is tolerated until the file is flushed.
 */
import * as fs from 'fs';
import * as path from 'path';
import { stripAnsi } from './activeTasks';
import {
  detectExplicitTerminalState,
  detectOutputTerminalState,
  formatAgentOutput,
} from './backgroundAgent';

export const SUBAGENT_TAIL_POLL_MS = 1000;
export const SUBAGENT_TAIL_MAX_BYTES = 64 * 1024;
export const SUBAGENT_TAIL_MAX_LINES = 500;

const SIBLING_STATUS_NAMES = ['status.json', 'status.txt', '.status', 'result.json', 'done'];

export function capInitialOutput(text: string): string {
  let next = String(text || '');
  const buf = Buffer.from(next);
  if (buf.length > SUBAGENT_TAIL_MAX_BYTES) {
    let start = buf.length - SUBAGENT_TAIL_MAX_BYTES;
    while (start < buf.length && (buf[start]! & 0xc0) === 0x80) start += 1;
    next = buf.subarray(start).toString('utf8');
  }
  const lines = next.split('\n');
  if (lines.length > SUBAGENT_TAIL_MAX_LINES) {
    next = lines.slice(lines.length - SUBAGENT_TAIL_MAX_LINES).join('\n');
  }
  return next;
}

/**
 * Regular file under tmp or the workspace. Missing files are allowed (ENOENT)
 * so the tail can wait. Directories and paths outside the roots are rejected.
 */
export function isAllowedOutputPath(filePath: string, allowedRoots: readonly string[]): boolean {
  const raw = String(filePath || '').trim();
  if (!raw || raw.includes('\0')) return false;
  let candidate = path.resolve(raw);
  try {
    const st = fs.lstatSync(candidate);
    if (st.isSymbolicLink()) {
      candidate = fs.realpathSync(candidate);
      const real = fs.statSync(candidate);
      if (!real.isFile()) return false;
    } else if (!st.isFile()) {
      return false;
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== 'ENOENT') return false;
  }
  return allowedRoots.some((root) => {
    if (!root) return false;
    const base = path.resolve(root);
    const rel = path.relative(base, candidate);
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  });
}

export function readSiblingTerminalState(
  outputFile: string,
): 'completed' | 'failed' | undefined {
  const dir = path.dirname(outputFile);
  for (const name of SIBLING_STATUS_NAMES) {
    const sibling = path.join(dir, name);
    try {
      const st = fs.statSync(sibling);
      if (!st.isFile() || st.size > 64_000) continue;
      const text = fs.readFileSync(sibling, 'utf8');
      const hit = detectExplicitTerminalState(text) || detectOutputTerminalState(text);
      if (hit) return hit;
    } catch {
      // missing sibling is normal
    }
  }
  return undefined;
}

export function startSubagentOutputTail(opts: {
  filePath: string;
  allowedRoots: readonly string[];
  onText: (text: string, mode: 'replace' | 'append') => void;
  onTerminal?: (status: 'completed' | 'failed') => void;
  pollMs?: number;
}): { dispose: () => void; accepted: boolean } {
  if (!isAllowedOutputPath(opts.filePath, opts.allowedRoots)) {
    return { dispose() {}, accepted: false };
  }

  let offset = 0;
  let reading = false;
  let watcher: fs.FSWatcher | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let disposed = false;
  let terminated = false;
  let initialSent = false;

  const noteTerminal = (status: 'completed' | 'failed' | undefined): void => {
    if (!status || terminated || disposed) return;
    terminated = true;
    opts.onTerminal?.(status);
  };

  const readNew = (mode: 'replace' | 'append'): void => {
    if (disposed || reading) return;
    reading = true;
    try {
    if (disposed) return;
    let st: fs.Stats;
    try {
      st = fs.statSync(opts.filePath);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') return;
      return;
    }
    if (!st.isFile()) return;
    if (st.size < offset) offset = 0;
    const start = mode === 'replace' ? Math.max(0, st.size - SUBAGENT_TAIL_MAX_BYTES) : offset;
    if (st.size === start && mode !== 'replace') {
      noteTerminal(readSiblingTerminalState(opts.filePath));
      return;
    }
    let text = '';
    const fd = fs.openSync(opts.filePath, 'r');
    try {
      const len = st.size - start;
      if (len > 0) {
        const buf = Buffer.alloc(len);
        fs.readSync(fd, buf, 0, len, start);
        text = buf.toString('utf8');
      }
      offset = st.size;
    } finally {
      fs.closeSync(fd);
    }
    if (mode === 'replace') text = capInitialOutput(text);
    text = formatAgentOutput(stripAnsi(text));
    if (text) {
      opts.onText(text, mode);
      initialSent = true;
    }
    noteTerminal(
      detectOutputTerminalState(text) || readSiblingTerminalState(opts.filePath),
    );
    } finally {
      reading = false;
    }
  };

  const armWatch = (): void => {
    if (disposed || watcher) return;
    try {
      watcher = fs.watch(opts.filePath, () => {
        if (!disposed) readNew('append');
      });
    } catch {
      watcher = undefined;
    }
  };

  const poll = (): void => {
    if (disposed) return;
    let exists = false;
    try {
      fs.accessSync(opts.filePath);
      exists = true;
    } catch {
      exists = false;
    }
    if (!exists) return;
    if (!initialSent) readNew('replace');
    else readNew('append');
    armWatch();
    noteTerminal(readSiblingTerminalState(opts.filePath));
  };

  try {
    fs.accessSync(opts.filePath);
    readNew('replace');
    armWatch();
  } catch {
    // ENOENT — the poll waits for the first flush.
  }

  timer = setInterval(poll, opts.pollMs ?? SUBAGENT_TAIL_POLL_MS);
  if (typeof timer.unref === 'function') timer.unref();

  return {
    accepted: true,
    dispose() {
      disposed = true;
      if (timer) clearInterval(timer);
      timer = undefined;
      watcher?.close();
      watcher = undefined;
    },
  };
}
