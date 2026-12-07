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

  /** Replace the entire active-thread list (from host `approvals:sync`). */
  replaceAll(approvals: PendingApproval[]): void {
    this.byId.clear();
    for (const approval of approvals) {
      this.byId.set(approval.requestId, { ...approval });
    }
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

/**
 * Host-side unanswered approvals keyed by UI threadId.
 * Survives tab switches / sidebar toggles until resolved or cancelled.
 */
export class ThreadApprovalsRegistry {
  private readonly byThread = new Map<string, Map<string, PendingApproval>>();

  upsert(threadId: string, approval: PendingApproval): void {
    const tid = threadId.trim() || approval.threadId || 'unknown';
    let map = this.byThread.get(tid);
    if (!map) {
      map = new Map();
      this.byThread.set(tid, map);
    }
    const next: PendingApproval = { ...approval, threadId: tid };
    map.set(next.requestId, next);
  }

  resolve(requestId: string): PendingApproval | undefined {
    for (const [tid, map] of this.byThread) {
      const found = map.get(requestId);
      if (!found) continue;
      map.delete(requestId);
      if (map.size === 0) {
        this.byThread.delete(tid);
      }
      return found;
    }
    return undefined;
  }

  clearThread(threadId: string): void {
    this.byThread.delete(threadId);
  }

  clearAll(): void {
    this.byThread.clear();
  }

  listForThread(threadId: string): PendingApproval[] {
    const map = this.byThread.get(threadId);
    return map ? [...map.values()] : [];
  }

  findByCallId(callId: string): PendingApproval | undefined {
    const id = callId.trim();
    if (!id) return undefined;
    for (const map of this.byThread.values()) {
      for (const approval of map.values()) {
        if (approval.callId === id || approval.requestId === id) return approval;
      }
    }
    return undefined;
  }

  threadIdsWithPending(): string[] {
    return [...this.byThread.entries()]
      .filter(([, map]) => map.size > 0)
      .map(([tid]) => tid);
  }

  get size(): number {
    let n = 0;
    for (const map of this.byThread.values()) {
      n += map.size;
    }
    return n;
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
