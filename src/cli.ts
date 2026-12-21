import { spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { resolveAuggiePath } from './auggiePath';

/** Temporary stdout files created by the CLI runner, for cleanup checks. */
const activeStdoutFiles = new Set<string>();

export function pendingCliStdoutFiles(): string[] {
  return [...activeStdoutFiles];
}

export interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** Run a one-shot auggie CLI command (session list/stats, mcp list, etc.). */
export function runAuggie(
  args: string[],
  options?: { cwd?: string; timeoutMs?: number; auggiePath?: string },
): Promise<RunResult> {
  const resolved = resolveAuggiePath(options?.auggiePath ?? 'auggie');
  const parts = resolved.trim().split(/\s+/);
  const command = parts[0];
  const commandArgs = [...parts.slice(1), ...args];

  return new Promise((resolvePromise) => {
    // Write stdout to a regular file. On macOS, a child that calls process.exit()
    // can lose the tail of a non-blocking stdout pipe at the 64 KiB pipe buffer.
    const tmpFile = path.join(
      os.tmpdir(),
      `auggie-cli-stdout-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.txt`,
    );
    let fd: number | undefined;
    try {
      fd = fs.openSync(tmpFile, 'w');
      activeStdoutFiles.add(tmpFile);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      resolvePromise({ code: 1, stdout: '', stderr: `Could not create a temporary file for Auggie output: ${message}` });
      return;
    }

    let fdClosed = false;
    const closeFd = () => {
      if (fdClosed || fd === undefined) return;
      fdClosed = true;
      try {
        fs.closeSync(fd);
      } catch {
        // Already closed.
      }
    };
    const readStdout = (): { text: string; overflow: boolean } => {
      try {
        const size = fs.statSync(tmpFile).size;
        if (size > CLI_OUTPUT_LIMIT_BYTES) {
          const buffer = Buffer.alloc(CLI_OUTPUT_LIMIT_BYTES);
          const readFd = fs.openSync(tmpFile, 'r');
          try {
            fs.readSync(readFd, buffer, 0, CLI_OUTPUT_LIMIT_BYTES, 0);
          } finally {
            fs.closeSync(readFd);
          }
          return { text: buffer.toString('utf8'), overflow: true };
        }
        return { text: fs.readFileSync(tmpFile, 'utf8'), overflow: false };
      } catch {
        return { text: '', overflow: false };
      }
    };
    const removeTmp = () => {
      try {
        fs.unlinkSync(tmpFile);
      } catch {
        // Already removed.
      } finally {
        activeStdoutFiles.delete(tmpFile);
      }
    };

    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(command, commandArgs, {
        cwd: options?.cwd?.trim() || process.cwd(),
        env: { ...process.env },
        windowsHide: true,
        shell: false,
        stdio: ['ignore', fd, 'pipe'],
      });
    } catch (err) {
      closeFd();
      removeTmp();
      const message = err instanceof Error ? err.message : String(err);
      resolvePromise({ code: 1, stdout: '', stderr: message });
      return;
    }

    const stderrChunks: Buffer[] = [];
    let stderrBytes = 0;
    let settled = false;
    const decodeStderr = () => Buffer.concat(stderrChunks).toString('utf8');

    const finish = (code: number | null, stderr: string, readOutput = true) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      let stdout = '';
      let overflow = false;
      try {
        closeFd();
        if (readOutput) {
          const output = readStdout();
          stdout = output.text;
          overflow = output.overflow;
        }
      } finally {
        closeFd();
        removeTmp();
      }
      resolvePromise({
        code: overflow ? 1 : code,
        stdout,
        stderr: overflow ? `${stderr}\nAuggie CLI output exceeded 32 MB and was not read completely.`.trim() : stderr,
      });
    };

    const timer =
      options?.timeoutMs && options.timeoutMs > 0
        ? setTimeout(() => {
            if (settled) return;
            child.kill();
            // Wait briefly for the process to release the file before reading it.
            child.once('close', () => finish(null, `${decodeStderr()}\n[timeout]`));
            setTimeout(() => finish(null, `${decodeStderr()}\n[timeout]`), 1000);
          }, options.timeoutMs)
        : undefined;

    child.stderr?.on('data', (chunk: Buffer) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      if (stderrBytes + buf.length > CLI_OUTPUT_LIMIT_BYTES) return;
      stderrBytes += buf.length;
      stderrChunks.push(buf);
    });
    child.on('error', (err) => {
      finish(1, err.message, false);
    });
    child.on('close', (code) => {
      finish(code, decodeStderr());
    });
  });
}

/** Safety cap for one-shot CLI output. Session lists can exceed 64 KiB. */
export const CLI_OUTPUT_LIMIT_BYTES = 32 * 1024 * 1024;

/**
 * Parse JSON printed by the Auggie CLI. Warning lines before the first `[` or `{`
 * are ignored. A parse failure returns a short message instead of throwing.
 */
export function parseCliJson(stdout: string): { ok: true; value: unknown } | { ok: false; error: string } {
  const text = String(stdout || '').replace(/^\uFEFF/, '');
  const starts = [text.indexOf('['), text.indexOf('{')].filter((index) => index >= 0);
  if (!starts.length) {
    return { ok: false, error: 'Auggie did not return JSON output.' };
  }
  const start = Math.min(...starts);
  const candidate = text.slice(start).trim();
  try {
    return { ok: true, value: JSON.parse(candidate) as unknown };
  } catch {
    // Trailing chatter after the JSON document: try the span up to the last closing bracket.
    const end = Math.max(candidate.lastIndexOf(']'), candidate.lastIndexOf('}'));
    if (end > 0) {
      try {
        return { ok: true, value: JSON.parse(candidate.slice(0, end + 1)) as unknown };
      } catch {
        // fall through
      }
    }
    return {
      ok: false,
      error: `Could not read Auggie's JSON output (${candidate.length.toLocaleString('en-US')} characters). Try again, or run the command in a terminal to see the full output.`,
    };
  }
}

/** Kill a process and its descendants (Windows taskkill tree / POSIX process group). */
export function killProcessTree(pid: number): void {
  if (!pid || pid <= 0) {
    return;
  }
  if (process.platform === 'win32') {
    spawn('taskkill', ['/pid', String(pid), '/T', '/F'], {
      windowsHide: true,
      stdio: 'ignore',
      detached: true,
    }).unref();
    return;
  }
  try {
    process.kill(-pid, 'SIGTERM');
  } catch {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      // ignore
    }
  }
}

export function isProcessAlive(pid: number): boolean {
  if (!pid || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * SIGTERM, then SIGKILL if `isAlive` is still true after `graceMs`.
 * Inject `term` / `kill` in tests so a real pid is never signalled.
 */
export async function terminateWithGrace(input: {
  pid: number;
  graceMs?: number;
  isAlive: (pid: number) => boolean;
  term: (pid: number) => void;
  kill: (pid: number) => void;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}): Promise<'exited' | 'killed' | 'noop'> {
  const pid = input.pid;
  if (!pid || pid <= 0) return 'noop';
  const grace = input.graceMs ?? 2000;
  const sleep = input.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const now = input.now ?? Date.now;
  input.term(pid);
  const start = now();
  while (input.isAlive(pid) && now() - start < grace) {
    await sleep(50);
  }
  if (!input.isAlive(pid)) return 'exited';
  input.kill(pid);
  return 'killed';
}

/** SIGTERM the process tree, escalating to SIGKILL after 2s when it is still alive. */
export async function terminateProcessTree(
  pid: number,
  opts?: { graceMs?: number },
): Promise<'exited' | 'killed' | 'noop'> {
  return terminateWithGrace({
    pid,
    graceMs: opts?.graceMs ?? 2000,
    isAlive: isProcessAlive,
    term: killProcessTree,
    kill: escalateKillProcessTree,
  });
}

export function escalateKillProcessTree(pid: number): void {
  if (!pid || pid <= 0) {
    return;
  }
  if (process.platform === 'win32') {
    killProcessTree(pid);
    return;
  }
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // ignore
    }
  }
}
