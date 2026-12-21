/**
 * Watch an ACP child process / connection and fire `onEnded` once.
 * `exit`, `close`, `error`, and `connection.closed` can all race for the same death.
 */

export interface ChildWatchProcess {
  exitCode?: number | null;
  signalCode?: string | null;
  on?: (event: string, listener: (...args: any[]) => void) => unknown;
  stderr?: { on?: (event: string, listener: (chunk: unknown) => void) => unknown } | null;
}

export interface ChildEndedInfo {
  exitCode?: number | null;
  signalCode?: string | null;
}

export function bindChildProcessWatch(input: {
  proc?: ChildWatchProcess | null;
  connectionClosed?: Promise<unknown>;
  isCurrent: () => boolean;
  onStderr?: (chunk: string) => void;
  onEnded: (info: ChildEndedInfo) => void;
}): void {
  const proc = input.proc;
  proc?.stderr?.on?.('data', (chunk: unknown) => {
    input.onStderr?.(String(chunk));
  });

  let finished = false;
  const ended = (code?: number | null, signal?: string | null) => {
    if (finished) return;
    if (!input.isCurrent()) return;
    finished = true;
    input.onEnded({
      exitCode: code ?? proc?.exitCode ?? null,
      signalCode: signal ?? proc?.signalCode ?? null,
    });
  };

  proc?.on?.('exit', (code: number | null, signal: string | null) => ended(code, signal));
  proc?.on?.('close', (code: number | null, signal: string | null) => ended(code, signal));
  proc?.on?.('error', () => ended());
  void input.connectionClosed?.then(() => ended()).catch(() => ended());
}

/** Intentional Stop / cancel must not look like an unexpected disconnect. */
export function shouldNotifyChildDisconnect(input: {
  cancelRequested: boolean;
  suppressDisconnectNotify: boolean;
  holdDisconnectForRetry: boolean;
  sawOutput: boolean;
}): boolean {
  if (input.cancelRequested || input.suppressDisconnectNotify) return false;
  if (input.holdDisconnectForRetry && !input.sawOutput) return false;
  return true;
}
