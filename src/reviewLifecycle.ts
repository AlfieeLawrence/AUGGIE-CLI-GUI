/**
 * Testable pending-review lifecycle that mirrors WorkspaceReview baseline rules:
 * - ONE mutable baselineText per pending path (TrackedChange.before)
 * - recompute/live-sync only refreshes `after`
 * - Keep advances baseline; Undo only changes live text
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
  }

  seedPending(relPath: string, baselineText: string, liveText: string): void {
    const key = normalizeRel(relPath);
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

  /** Mirrors auggie-before:// provideTextDocumentContent. */
  provideBefore(relPath: string): string {
    const content = provideBeforeBaselineContent(`/${normalizeRel(relPath)}`, `thread=${this.threadId}`);
    logReviewBaselineEvent({
      event: 'provide',
      file: relPath,
      baselineText: content,
      liveText: this.getLiveText(relPath),
    });
    return content;
  }

  keepSelected(relPath: string, startLine: number, endLine: number): boolean {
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
    notifyBaselineChanged(relPath, this.threadId);
    logReviewBaselineEvent({
      event: 'keep',
      file: relPath,
      baselineText: this.getBaselineText(relPath),
      liveText: live,
    });
    return true;
  }

  keepChange(relPath: string, line: number): boolean {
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
    notifyBaselineChanged(relPath, this.threadId);
    logReviewBaselineEvent({
      event: 'keep',
      file: relPath,
      baselineText: this.getBaselineText(relPath),
      liveText: live,
    });
    return true;
  }

  /**
   * Undo selected lines in live text only. Then fire recompute as onDidChange/onDidSave would.
   * baselineText must stay identical.
   */
  undoSelected(relPath: string, startLine: number, endLine: number): boolean {
    const baselineBefore = this.getBaselineText(relPath);
    const live = this.getLiveText(relPath);
    if (baselineBefore == null || live == null) {
      return false;
    }
    const result = applyUndoSelectedLinesToAfter(baselineBefore, live, startLine, endLine);
    if (!result.touched) {
      return false;
    }
    this.recomputeFromLive(relPath, result.live);
    logReviewBaselineEvent({
      event: 'undo',
      file: relPath,
      baselineText: this.getBaselineText(relPath),
      liveText: result.live,
    });
    if (this.getBaselineText(relPath) !== baselineBefore) {
      this.tracker.updateBefore(relPath, baselineBefore);
      this.recomputeFromLive(relPath, result.live);
    }
    return true;
  }

  undoChange(relPath: string, line: number): boolean {
    const baselineBefore = this.getBaselineText(relPath);
    const live = this.getLiveText(relPath);
    if (baselineBefore == null || live == null) {
      return false;
    }
    const result = applyUndoChangeAtLine(baselineBefore, live, line);
    if (!result.touched) {
      return false;
    }
    this.recomputeFromLive(relPath, result.live);
    logReviewBaselineEvent({
      event: 'undo',
      file: relPath,
      baselineText: this.getBaselineText(relPath),
      liveText: result.live,
    });
    if (this.getBaselineText(relPath) !== baselineBefore) {
      this.tracker.updateBefore(relPath, baselineBefore);
      this.recomputeFromLive(relPath, result.live);
    }
    return true;
  }

  /** Mirrors onDidChangeTextDocument / onDidSaveTextDocument → refreshAfterFromLive. */
  recomputeFromLive(relPath: string, liveText: string): 'cleared' | 'updated' | 'missing' {
    const baselineBefore = this.getBaselineText(relPath);
    const result = this.tracker.refreshAfter(relPath, liveText);
    logReviewBaselineEvent({
      event: 'recompute',
      file: relPath,
      baselineText: result === 'cleared' ? baselineBefore : this.getBaselineText(relPath),
      liveText,
    });
    return result;
  }

  pendingHunks(relPath: string) {
    const baseline = this.getBaselineText(relPath) ?? '';
    const live = this.getLiveText(relPath) ?? '';
    return computeDiffHunks(baseline, live);
  }

  exportSnapshots(): Map<string, TrackedChange> {
    return this.tracker.exportSnapshots();
  }

  /** Simulate a stale reviewByThread reload that must NOT rewind Keep. */
  importSnapshots(snapshots: Map<string, TrackedChange> | undefined): void {
    this.tracker.importSnapshots(snapshots);
  }
}
