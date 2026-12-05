/**
 * Pure session-binding helpers (no vscode / ACP SDK).
 */

/** Skip resume RPC when already bound to the same session (no fork). */
export function shouldSkipSessionResume(input: {
  runtimeAcpSessionId?: string;
  targetSessionId?: string;
  forkFrom?: string;
  hasClient: boolean;
}): boolean {
  if (input.forkFrom?.trim()) {
    return false;
  }
  const target = input.targetSessionId?.trim();
  const current = input.runtimeAcpSessionId?.trim();
  return Boolean(input.hasClient && target && current && target === current);
}
