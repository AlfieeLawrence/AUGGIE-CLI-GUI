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

    let stdout = '';
    let stderr = '';
    let settled = false;

    const timer =
      options?.timeoutMs && options.timeoutMs > 0
        ? setTimeout(() => {
            if (!settled) {
              child.kill();
              settled = true;
              resolvePromise({ code: null, stdout, stderr: `${stderr}\n[timeout]` });
            }
          }, options.timeoutMs)
        : undefined;

    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on('error', (err) => {
      if (settled) {
        return;
      }
      settled = true;
      if (timer) {
        clearTimeout(timer);
      }
      resolvePromise({ code: 1, stdout, stderr: err.message });
    });
    child.on('close', (code) => {
      if (settled) {
        return;
      }
      settled = true;
      if (timer) {
        clearTimeout(timer);
      }
      resolvePromise({ code, stdout, stderr });
    });
  });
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
