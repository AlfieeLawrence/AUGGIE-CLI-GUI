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
