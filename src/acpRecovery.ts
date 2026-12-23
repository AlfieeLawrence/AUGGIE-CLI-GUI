/** Liveness, reconnect retry limits, and transport generation checks. */

export interface ProcessLivenessLike {
  exitCode?: number | null;
  signalCode?: string | null;
  killed?: boolean;
  stdin?: { destroyed?: boolean } | null;
}

export function isProcessAlive(input: {
  closed: boolean;
  hasClient: boolean;
  proc?: ProcessLivenessLike | null;
}): boolean {
  if (input.closed || !input.hasClient) return false;
  const proc = input.proc;
  if (!proc) return true;
  return (
    (proc.exitCode === null || proc.exitCode === undefined) &&
    (proc.signalCode === null || proc.signalCode === undefined) &&
    !proc.killed &&
    !proc.stdin?.destroyed
  );
}

export function isClosedConnectionError(message: string): boolean {
  return /ACP connection closed|connection closed|EPIPE|ERR_STREAM_DESTROYED|write after end|not ready/i.test(
    message,
  );
}

/** At most one automatic respawn-and-retry, and only before assistant output. */
export function shouldRetryClosedConnection(input: {
  message: string;
  attempts: number;
  assistantOutput: boolean;
  cancelled: boolean;
}): boolean {
  if (input.cancelled || input.assistantOutput) return false;
  if (input.attempts >= 1) return false;
  return isClosedConnectionError(input.message);
}

/** CLI-side ghost: auggie still believes a previous turn is running. */
export function isTurnBusyError(message: string): boolean {
  return /turn already in progress/i.test(message);
}

export function isCurrentTransportGeneration(eventGeneration: number, currentGeneration: number): boolean {
  return eventGeneration === currentGeneration;
}

export function formatDisconnectError(input: {
  message: string;
  exitCode?: number | null;
  signalCode?: string | null;
  stderrTail?: string;
}): string {
  const parts = [input.message || 'ACP connection closed'];
  if (input.exitCode !== null && input.exitCode !== undefined) parts.push(`exit code ${input.exitCode}`);
  else if (input.signalCode) parts.push(`signal ${input.signalCode}`);
  const tail = (input.stderrTail || '').trim();
  if (tail) parts.push(`stderr: ${tail.slice(-800)}`);
  return parts.join(' · ');
}
