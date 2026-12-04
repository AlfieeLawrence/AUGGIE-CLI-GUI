import type { PendingApproval } from './types';

/**
 * In-memory pending approval prompts keyed by requestId.
 * UI renders these independently of step-card classification/collapse.
 */
export class PendingApprovalsStore {
  private readonly byId = new Map<string, PendingApproval>();

  upsert(approval: PendingApproval): void {
    this.byId.set(approval.requestId, { ...approval });
  }

  resolve(requestId: string): boolean {
    return this.byId.delete(requestId);
  }

  clear(): void {
    this.byId.clear();
  }

  list(): PendingApproval[] {
    return [...this.byId.values()];
  }

  get size(): number {
    return this.byId.size;
  }

  has(requestId: string): boolean {
    return this.byId.has(requestId);
  }
}

/** Whether the steps summary toggle should stay forced-open. */
export function shouldKeepStepsExpanded(input: {
  turnRunning: boolean;
  pendingApprovalCount: number;
}): boolean {
  return input.turnRunning || input.pendingApprovalCount > 0;
}

/**
 * Settle every waiter with `null` (cancelled/denied). Used by Stop/Reload/dispose
 * so a hidden approval prompt can never wedge ACP permanently.
 */
export function rejectAllPendingPermissionWaiters(
  pending: Map<string, { resolve: (optionId: string | null) => void }>,
  onResolved?: (requestId: string) => void,
): void {
  for (const [requestId, entry] of pending) {
    entry.resolve(null);
    onResolved?.(requestId);
  }
  pending.clear();
}
