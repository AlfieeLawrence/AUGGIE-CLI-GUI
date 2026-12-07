/**
 * Safe process helpers — no shell interpolation, strict port checks.
 */

import { spawn, type SpawnOptionsWithoutStdio } from 'child_process';

/** Accept only integers in 1..65535. */
export function validatePort(raw: unknown): number | undefined {
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 1 && raw <= 65535) {
    return raw;
  }
  if (typeof raw === 'string' && /^\d{1,5}$/.test(raw.trim())) {
    const n = Number(raw.trim());
    if (Number.isInteger(n) && n >= 1 && n <= 65535) return n;
  }
  return undefined;
}

/** Refuse null-byte / empty path targets for fs helpers. */
export function assertSafeFsPath(raw: string): string {
  const s = String(raw || '');
  if (!s || s.includes('\0')) {
    throw new Error('Invalid path');
  }
  return s;
}

export type ExecFileResult = {
  code: number | null;
  stdout: string;
  stderr: string;
};

/**
 * `execFile`-style spawn with `shell: false` so paths with spaces
 * (e.g. `augment-test-location local`) never inject shell metacharacters.
 */
export function runExecFile(
  bin: string,
  args: readonly string[],
  opts?: SpawnOptionsWithoutStdio & { timeoutMs?: number },
): Promise<ExecFileResult> {
  const { timeoutMs, ...spawnOpts } = opts || {};
  return new Promise((resolve, reject) => {
    const child = spawn(bin, [...args], {
      ...spawnOpts,
      shell: false,
      windowsHide: true,
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let settled = false;
    const timer =
      typeof timeoutMs === 'number' && timeoutMs > 0
        ? setTimeout(() => {
            try {
              child.kill();
            } catch {
              // ignore
            }
            if (!settled) {
              settled = true;
              reject(new Error(`Timed out: ${bin}`));
            }
          }, timeoutMs)
        : undefined;
    child.stdout?.on('data', (d: Buffer) => out.push(d));
    child.stderr?.on('data', (d: Buffer) => err.push(d));
    child.on('error', (e) => {
      if (timer) clearTimeout(timer);
      if (!settled) {
        settled = true;
        reject(e);
      }
    });
    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      if (!settled) {
        settled = true;
        resolve({
          code,
          stdout: Buffer.concat(out).toString('utf8'),
          stderr: Buffer.concat(err).toString('utf8'),
        });
      }
    });
  });
}

/**
 * Only allow SIGTERM when `pid` is a positive integer that appears in a
 * local listening-process allowlist (caller supplies PIDs from `ss`/`netstat`).
 */
export function canSignalListeningPid(
  pid: unknown,
  listeningPids: ReadonlySet<number> | readonly number[],
): number | undefined {
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) {
    return undefined;
  }
  const set =
    listeningPids instanceof Set ? listeningPids : new Set(listeningPids);
  return set.has(pid) ? pid : undefined;
}
