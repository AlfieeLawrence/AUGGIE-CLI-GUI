/**
 * Child-process liveness + termination listeners for ACP shell commands.
 * Pure enough to unit-test without vscode.
 */

export interface LiveProcessLike {
  exitCode: number | null;
  signalCode: NodeJS.Signals | null;
  killed: boolean;
}

export interface ProcessExitInfo {
  code: number | null;
  signal: NodeJS.Signals | null;
  error?: Error;
}

type ProcessEmitter = {
  on(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown;
  on(event: 'close', listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown;
  on(event: 'error', listener: (err: Error) => void): unknown;
};

/** True only while the OS process is still running. */
export function isChildProcessLive(proc: LiveProcessLike | null | undefined): boolean {
  return Boolean(proc && proc.exitCode === null && proc.signalCode === null && !proc.killed);
}

/**
 * Complete on `exit`, `close`, or `error`, including signal deaths such as
 * SIGPIPE (`code: null, signal: 'SIGPIPE'`). The first event wins.
 */
export function attachChildProcessLifecycle(
  child: ProcessEmitter,
  onDone: (info: ProcessExitInfo) => void,
): void {
  let done = false;
  const finish = (info: ProcessExitInfo) => {
    if (done) return;
    done = true;
    onDone(info);
  };
  child.on('exit', (code, signal) => finish({ code: code ?? null, signal: signal ?? null }));
  child.on('close', (code, signal) => finish({ code: code ?? null, signal: signal ?? null }));
  child.on('error', (err) => finish({ code: 1, signal: null, error: err }));
}
