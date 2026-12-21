/**
 * Visible composer turn state. Background tabs must never lock the focused tab,
 * and Stop must be able to post idle while the transport is still cancelling.
 */

export function resolvePostedTurnStatus(input: {
  requested: 'idle' | 'running';
  visibleTabTurning: boolean;
  sourceTabId?: string;
  activeTabId?: string;
}): 'idle' | 'running' {
  const sourceIsBackground = Boolean(
    input.sourceTabId && input.activeTabId && input.sourceTabId !== input.activeTabId,
  );
  if (sourceIsBackground) {
    return input.visibleTabTurning ? 'running' : 'idle';
  }
  if (input.requested === 'idle') {
    return input.visibleTabTurning ? 'running' : 'idle';
  }
  return 'running';
}
