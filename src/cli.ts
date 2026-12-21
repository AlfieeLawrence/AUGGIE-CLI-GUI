import { spawn } from 'child_process';
import { resolveAuggiePath } from './auggiePath';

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
    const child = spawn(command, commandArgs, {
      cwd: options?.cwd?.trim() || process.cwd(),
      env: { ...process.env },
      windowsHide: true,
      shell: false,
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let overflow = false;
    let settled = false;
    const collect = (chunks: Buffer[], chunk: Buffer | string, current: number): number => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      const next = current + buf.length;
      if (next > CLI_OUTPUT_LIMIT_BYTES) {
        overflow = true;
        return current;
      }
      chunks.push(buf);
      return next;
    };
    const decode = (chunks: Buffer[]) => Buffer.concat(chunks).toString('utf8');

    const timer =
      options?.timeoutMs && options.timeoutMs > 0
        ? setTimeout(() => {
            if (!settled) {
              child.kill();
              settled = true;
              resolvePromise({ code: null, stdout: decode(stdoutChunks), stderr: `${decode(stderrChunks)}\n[timeout]` });
            }
          }, options.timeoutMs)
        : undefined;

    child.stdout?.on('data', (chunk: Buffer) => {
      stdoutBytes = collect(stdoutChunks, chunk, stdoutBytes);
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      stderrBytes = collect(stderrChunks, chunk, stderrBytes);
    });
    child.on('error', (err) => {
      if (settled) {
        return;
      }
      settled = true;
      if (timer) {
        clearTimeout(timer);
      }
      resolvePromise({ code: 1, stdout: decode(stdoutChunks), stderr: err.message });
    });
    child.on('close', (code) => {
      if (settled) {
        return;
      }
      settled = true;
      if (timer) {
        clearTimeout(timer);
      }
      const stderrText = decode(stderrChunks);
      resolvePromise({
        code: overflow ? 1 : code,
        stdout: decode(stdoutChunks),
        stderr: overflow ? `${stderrText}\nAuggie CLI output exceeded 32 MB and was not read completely.`.trim() : stderrText,
      });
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
