/**
 * Testable pending-review lifecycle that mirrors WorkspaceReview baseline rules:
 * - ONE mutable baselineText per pending path (TrackedChange.before)
 * - recompute/live-sync only refreshes `after` for already-tracked files
 * - Keep advances baseline + preTurn snapshot; Undo only changes live text
 * - Watchers outside an active turn never re-seed cleared files from frozen preTurn
 * - auggie-before provide reads authority → tracker.before (no side cache)
 */
import {
  clearBeforeBaselines,
  notifyBaselineChanged,
  provideBeforeBaselineContent,
  setBaselineAuthority,
} from './beforeBaseline';
import {
  applyKeepChangeAtLine,
  applyKeepSelectedLinesToBefore,
  applyUndoChangeAtLine,
  applyUndoSelectedLinesToAfter,
  computeDiffHunks,
} from './diffHunks';
import { logReviewBaselineEvent } from './reviewDiag';
import {
  ReviewTracker,
  normalizeRel,
  type ReviewTrackerFs,
  type TrackedChange,
} from './reviewTracker';

export class ReviewLifecycleController {
  private readonly tracker: ReviewTracker;
  private readonly threadId: string;
  private readonly preTurnBaseline = new Map<string, string>();
  private activeTurn = false;
  private readonly selfEditGuard = new Set<string>();

  constructor(
    workspaceRoot: string,
    fs: ReviewTrackerFs,
    joinPath: (root: string, rel: string) => string,
    threadId = 'thread-test',
  ) {
    this.tracker = new ReviewTracker(workspaceRoot, fs, joinPath);
    this.threadId = threadId;
    setBaselineAuthority((rel, thread) => {
      if (thread && thread !== this.threadId) {
        return undefined;
      }
      return this.getBaselineText(rel);
    });
  }

  dispose(): void {
    setBaselineAuthority(undefined);
    clearBeforeBaselines();
    this.tracker.clear();
    this.preTurnBaseline.clear();
  }

  /** Begin an agent turn — watchers may create NEW pending entries. */
  startTurn(): void {
    this.activeTurn = true;
  }

  endTurn(): void {
    this.activeTurn = false;
  }

  seedPending(relPath: string, baselineText: string, liveText: string): void {
    const key = normalizeRel(relPath);
    this.preTurnBaseline.set(key, baselineText);
    this.tracker.applyEvent(key, 'modified', {
      beforeHint: baselineText,
      afterContent: liveText,
    });
    notifyBaselineChanged(key, this.threadId);
  }

  getBaselineText(relPath: string): string | undefined {
    const change = this.tracker.get(relPath);
    if (!change) {
      return undefined;
    }
    if (change.before != null) {
      return change.before;
    }
    return change.createdThisTurn ? '' : undefined;
  }

  getLiveText(relPath: string): string | undefined {
    return this.tracker.get(relPath)?.after ?? undefined;
  }

  getChange(relPath: string): TrackedChange | undefined {
    return this.tracker.get(relPath);
  }

  getPreTurnBaseline(relPath: string): string | undefined {
    return this.preTurnBaseline.get(normalizeRel(relPath));
  }

  pendingCount(): number {
    return this.tracker.listPending().length;
  }

  /** Mirrors auggie-before:// provideTextDocumentContent. */
  provideBefore(relPath: string): string {
    const content = provideBeforeBaselineContent(
      `/${normalizeRel(relPath)}`,
      `thread=${this.threadId}`,
    );
    logReviewBaselineEvent({
      event: 'provide',
      file: relPath,
      baselineText: content,
      liveText: this.getLiveText(relPath),
    });
    return content;
  }

  private syncPreTurn(key: string, nextBaseline: string | undefined, cleared: boolean): void {
    if (cleared) {
      this.preTurnBaseline.delete(key);
      return;
    }
    if (nextBaseline != null) {
      this.preTurnBaseline.set(key, nextBaseline);
    }
  }

  keepSelected(relPath: string, startLine: number, endLine: number): boolean {
    const key = normalizeRel(relPath);
    const baseline = this.getBaselineText(relPath);
    const live = this.getLiveText(relPath);
    if (baseline == null || live == null) {
      return false;
    }
    const result = applyKeepSelectedLinesToBefore(baseline, live, startLine, endLine);
    if (!result.touched) {
      return false;
    }
    this.tracker.updateBefore(relPath, result.baseline);
    const cleared = !this.tracker.get(key);
    this.syncPreTurn(key, result.baseline, cleared);
    notifyBaselineChanged(relPath, this.threadId);
    logReviewBaselineEvent({
      event: 'keep',
      file: relPath,
      baselineText: this.getBaselineText(relPath) ?? result.baseline,
      liveText: live,
    });
    return true;
  }

  keepChange(relPath: string, line: number): boolean {
    const key = normalizeRel(relPath);
    const baseline = this.getBaselineText(relPath);
    const live = this.getLiveText(relPath);
    if (baseline == null || live == null) {
      return false;
    }
    const result = applyKeepChangeAtLine(baseline, live, line);
    if (!result.touched) {
      return false;
    }
    this.tracker.updateBefore(relPath, result.baseline);
    const cleared = !this.tracker.get(key);
    this.syncPreTurn(key, result.baseline, cleared);
    notifyBaselineChanged(relPath, this.threadId);
    logReviewBaselineEvent({
      event: 'keep',
      file: relPath,
      baselineText: this.getBaselineText(relPath) ?? result.baseline,
      liveText: live,
    });
    return true;
  }

  /**
   * Undo selected lines in live text only (self-edit guarded), then one clean recompute.
   */
  undoSelected(relPath: string, startLine: number, endLine: number): boolean {
    const key = normalizeRel(relPath);
    const baselineBefore = this.getBaselineText(relPath);
    const live = this.getLiveText(relPath);
    if (baselineBefore == null || live == null) {
      return false;
    }
    const result = applyUndoSelectedLinesToAfter(baselineBefore, live, startLine, endLine);
    if (!result.touched) {
      return false;
    }
    this.selfEditGuard.add(key);
    try {
      // applyEdit+save would fire here — suppressed.
    } finally {
      this.selfEditGuard.delete(key);
    }
    this.recomputeFromLive(relPath, result.live);
    logReviewBaselineEvent({
      event: 'undo',
      file: relPath,
      baselineText: this.getBaselineText(relPath),
      liveText: result.live,
    });
    return true;
  }

  undoChange(relPath: string, line: number): boolean {
    const key = normalizeRel(relPath);
    const baselineBefore = this.getBaselineText(relPath);
    const live = this.getLiveText(relPath);
    if (baselineBefore == null || live == null) {
      return false;
    }
    const result = applyUndoChangeAtLine(baselineBefore, live, line);
    if (!result.touched) {
      return false;
    }
    this.selfEditGuard.add(key);
    try {
      // applyEdit+save suppressed
    } finally {
      this.selfEditGuard.delete(key);
    }
    this.recomputeFromLive(relPath, result.live);
    logReviewBaselineEvent({
      event: 'undo',
      file: relPath,
      baselineText: this.getBaselineText(relPath),
      liveText: result.live,
    });
    return true;
  }

  /** Mirrors onDidChangeTextDocument / onDidSaveTextDocument → refreshAfterFromLive. */
  recomputeFromLive(relPath: string, liveText: string): 'cleared' | 'updated' | 'missing' {
    const key = normalizeRel(relPath);
    if (this.selfEditGuard.has(key)) {
      return 'missing';
    }
    const baselineBefore = this.getBaselineText(relPath);
    const result = this.tracker.refreshAfter(relPath, liveText);
    if (result === 'cleared') {
      this.syncPreTurn(key, baselineBefore, true);
    }
    logReviewBaselineEvent({
      event: 'recompute',
      file: relPath,
      baselineText: result === 'cleared' ? baselineBefore : this.getBaselineText(relPath),
      liveText,
    });
    return result;
  }

  /**
   * Mirrors FileSystemWatcher onDidChange / onDidSave after Undo cleared the entry.
   * Must NOT re-add against a frozen old preTurn snapshot outside an active turn.
   */
  simulateWatcherOrSave(relPath: string, diskContent: string): void {
    const key = normalizeRel(relPath);
    if (this.selfEditGuard.has(key)) {
      return;
    }
    const existing = this.tracker.get(key);
    if (!existing) {
      if (!this.activeTurn) {
        return;
      }
      // Active turn only: may seed from advanced preTurn (never a deleted stale snapshot).
      const beforeHint = this.preTurnBaseline.get(key);
      if (beforeHint == null) {
        return;
      }
      this.tracker.applyEvent(key, 'modified', {
        beforeHint,
        afterContent: diskContent,
      });
      return;
    }
    this.recomputeFromLive(key, diskContent);
  }

  pendingHunks(relPath: string) {
    const baseline = this.getBaselineText(relPath) ?? '';
    const live = this.getLiveText(relPath) ?? '';
    return computeDiffHunks(baseline, live);
  }

  exportSnapshots(): Map<string, TrackedChange> {
    return this.tracker.exportSnapshots();
  }

  importSnapshots(snapshots: Map<string, TrackedChange> | undefined): void {
    this.tracker.importSnapshots(snapshots);
  }
}
