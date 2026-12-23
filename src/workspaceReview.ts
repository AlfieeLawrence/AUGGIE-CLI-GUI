import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { acpLog } from './acpLog';
import {
  buildNativeReviewDiff,
  clearBeforeBaseline,
  clearBeforeBaselines,
  notifyBaselineChanged,
  onBeforeBaselineChange,
  provideBeforeBaselineContent,
} from './beforeBaseline';
import { logReviewBaselineEvent } from './reviewDiag';
import {
  absFromReviewKey,
  canonicalizeFsPath,
  shortenHomePath,
  toReviewKey,
} from './pathCanonical';
import {
  ReviewTracker,
  normalizeRel,
  reconcileDiskEdit,
  shouldIgnore,
  toWorkspaceRel,
  type ReviewTrackerFs,
  type TrackedChange,
} from './reviewTracker';
import { maybePromptEnableDiffCodeLens } from './reviewCodeLens';
import type { ReviewFile, ReviewFileStatus } from './types';
import { listWorkspaceReviewFiles } from './workspaceWalk';
import { assertSafeFsPath } from './processSafety';

export {
  buildNativeReviewDiff,
  clearBeforeBaselines,
  getBeforeBaseline,
  setBeforeBaseline,
  setBaselineAuthority,
  notifyBaselineChanged,
} from './beforeBaseline';
export { canonicalizeFsPath } from './pathCanonical';

/** Data-engineering ignore defaults (baked in) — used by @file search. */
const IGNORE_GLOBS = [
  '**/.venv/**',
  '**/site-packages/**',
  '**/__pycache__/**',
  '**/.tmp*',
  '**/.pytest_cache/**',
  '**/*.parquet',
  '**/*.csv',
  '**/*.duckdb',
  '**/*.sqlite',
  '**/*.db',
  '**/data/**',
  '**/logs/**',
  '**/node_modules/**',
  '**/dist/**',
  '**/.git/**',
];

const MAX_BASELINE_BYTES = 2 * 1024 * 1024;
/** Cap for non-git workspace pre-turn disk scan (small folders only). */
const MAX_NONGIT_SCAN_FILES = 500;

const nodeFs: ReviewTrackerFs = {
  exists: (abs) => fs.existsSync(abs),
  read: (abs) => {
    try {
      return fs.readFileSync(abs, 'utf8');
    } catch {
      return null;
    }
  },
  write: (abs, content) => {
    fs.writeFileSync(abs, content, 'utf8');
  },
  unlink: (abs) => {
    fs.unlinkSync(abs);
  },
  mkdirp: (dir) => {
    fs.mkdirSync(dir, { recursive: true });
  },
};

/**
 * Keep/Undo diff tracker, data-engineering ignore list, ephemeral filtering, @file search.
 */
export class WorkspaceReview {
  private workspaceRoot: string;
  private workspaceFolder: vscode.WorkspaceFolder | undefined;
  private watcher: vscode.FileSystemWatcher | undefined;
  private tracking = false;
  /** True only between startTurn() and endTurn() — watchers may create NEW pending entries. */
  private activeTurn = false;
  private tracker: ReviewTracker;
  private onChange: ((files: ReviewFile[]) => void) | undefined;
  /**
   * Watcher saw a path that is NOT already in this tracker.
   * Host may refresh line stats on tabs that already track it — never create an entry here.
   */
  private onForeignDiskChange: ((key: string, after: string | null) => void) | undefined;
  private onDirtyConflict:
    | ((info: { path: string; absPath: string }) => void)
    | undefined;
  private readonly dirtyConflictNotified = new Set<string>();
  /**
   * On-disk content for paths snapshotted at turn start.
   * Missing key + present in preTurnDirty ⇒ unreadable (binary/too large/deleted).
   * Advanced on Keep so a post-clear watcher cannot resurrect against a frozen old snapshot.
   */
  private readonly preTurnBaseline = new Map<string, string>();
  /** Paths dirty/untracked at turn start — never fall back to `git show HEAD:` for these. */
  private readonly preTurnDirty = new Set<string>();
  /**
   * Whether each preTurnBaseline path existed before the turn (false ⇒ created
   * this turn ⇒ Edit & Rewind deletes it). Set wherever preTurnBaseline is set.
   */
  private readonly preTurnExisted = new Map<string, boolean>();
  /**
   * Canonical review keys present at turn start (recursive workspace walk).
   * End-turn walk adds any missing regular files (new dirs / subagent creates).
   */
  private readonly turnStartFiles = new Set<string>();
  /** Active UI thread — scopes `auggie-before://` baselines per tab. */
  private activeThreadId?: string;
  /** Paths whose Undo applyEdit+save is in flight — suppress re-entrant watcher/live-sync. */
  private readonly selfEditGuard = new Set<string>();
  /** Targeted Node fs.watch for external pending files (workspace watcher blind spot). */
  private readonly externalWatchers = new Map<string, fs.FSWatcher>();
  private readonly externalWatchTimers = new Map<string, NodeJS.Timeout>();
  private readonly fsImpl: ReviewTrackerFs;

  constructor(workspaceRoot: string, fsImpl: ReviewTrackerFs = nodeFs) {
    this.workspaceRoot = path.resolve(workspaceRoot);
    this.fsImpl = fsImpl;
    this.workspaceFolder = vscode.workspace.workspaceFolders?.find(
      (f) => path.resolve(f.uri.fsPath) === this.workspaceRoot,
    );
    this.tracker = new ReviewTracker(this.workspaceRoot, fsImpl, path.join);
  }

  /** Point path resolution and git baselines at a tab's workspace, including a git worktree. */
  setWorkspaceRoot(root: string): void {
    const next = path.resolve(root);
    if (next === this.workspaceRoot) return;
    this.workspaceRoot = next;
    this.workspaceFolder = vscode.workspace.workspaceFolders?.find(
      (folder) => path.resolve(folder.uri.fsPath) === this.workspaceRoot,
    );
    this.tracker = new ReviewTracker(this.workspaceRoot, this.fsImpl, path.join);
  }

  getWorkspaceRoot(): string {
    return this.workspaceRoot;
  }

  setOnChange(handler: (files: ReviewFile[]) => void): void {
    this.onChange = handler;
  }

  setOnForeignDiskChange(
    handler: ((key: string, after: string | null) => void) | undefined,
  ): void {
    this.onForeignDiskChange = handler;
  }

  /** Fired when Auggie writes disk for a path that has unsaved editor edits. */
  setOnDirtyConflict(handler: (info: { path: string; absPath: string }) => void): void {
    this.onDirtyConflict = handler;
  }

  /**
   * Begin tracking for a turn. Captures an in-memory baseline of already-dirty
   * working-tree files so Undo restores pre-turn content, not HEAD.
   */
  async startTurn(opts?: { attachedPaths?: string[] }): Promise<void> {
    // Keep pending Keep/Undo items across turns — only clear via keep()/undo().
    this.tracking = true;
    this.activeTurn = true;
    this.preTurnBaseline.clear();
    this.preTurnDirty.clear();
    this.preTurnExisted.clear();
    this.turnStartFiles.clear();
    this.dirtyConflictNotified.clear();
    await this.capturePreTurnBaseline();
    await this.captureTurnStartFileIndex();
    // Snapshot open external tabs + @ / Attach paths (do not wait for workspace watcher).
    await this.snapshotOpenExternalTabs();
    for (const raw of opts?.attachedPaths ?? []) {
      await this.snapshotPath(raw, 'attach');
    }
    this.ensureWatcher();
    this.emit();
  }

  /**
   * End-of-turn: reconcile Edited step paths + recursive new-file discovery so
   * subagent / brand-new-directory creates always land in Change Review.
   */
  async endTurn(editedPaths?: string[]): Promise<void> {
    // Canonicalize step-rail paths through the same helper as pendingReview.
    const canonicalEdited = (editedPaths || [])
      .map((raw) => {
        const ref = toReviewKey(this.workspaceRoot, raw, this.workspaceRoot);
        return ref?.key;
      })
      .filter((k): k is string => Boolean(k));
    if (canonicalEdited.length) {
      await this.reconcileEditedPaths(canonicalEdited);
    }
    await this.reconcileNewFilesFromWalk();
    // Reconcile every snapshotted / pending external path against live disk/editor.
    await this.reconcileExternalSnapshots();
    this.activeTurn = false;
    // Stay tracking between turns so already-pending files can still recompute.
    this.emit();
  }

  /** Recursive turn-start index used to detect brand-new files at end_turn. */
  private async captureTurnStartFileIndex(): Promise<void> {
    try {
      const files = await listWorkspaceReviewFiles(this.workspaceRoot);
      for (const key of files) {
        this.turnStartFiles.add(normalizeRel(key));
      }
    } catch {
      // fail-soft — watcher + editedPaths still apply
    }
  }

  /**
   * Any regular file present at end_turn that was absent from turnStartFiles —
   * including nested dirs like `docling-test/tests/*.md` created by subagents —
   * is added with existedBefore: false and accurate +N -0 counts.
   */
  private async reconcileNewFilesFromWalk(): Promise<void> {
    // Do not seed the dock from a workspace-wide walk. New entries come only from
    // this tab's ACP writes, tool events, and shell paths (see change monitor).
    return;
  }

  /** Suppress watcher/live-sync for a path while Undo applyEdit+save runs. */
  beginSelfEdit(filePath: string): void {
    this.selfEditGuard.add(normalizeRel(filePath));
  }

  endSelfEdit(filePath: string): void {
    this.selfEditGuard.delete(normalizeRel(filePath));
  }

  isSelfEditGuarded(filePath: string): boolean {
    return this.selfEditGuard.has(normalizeRel(filePath));
  }

  /** Test/diagnostics: current pre-turn snapshot for a path (if any). */
  getPreTurnBaseline(filePath: string): string | undefined {
    return this.preTurnBaseline.get(normalizeRel(filePath));
  }

  /**
   * Resolve each edited review key to its pre-turn state for Edit & Rewind.
   * `content: null` ⇒ the file did not exist before the turn (restore deletes it).
   * `'skip'` ⇒ no trustworthy pre-turn snapshot (binary/untracked edge) — leave untouched.
   */
  async exportTurnBaselines(
    keys: readonly string[],
  ): Promise<Map<string, { existed: boolean; content: string | null } | 'skip'>> {
    const out = new Map<string, { existed: boolean; content: string | null } | 'skip'>();
    for (const key of keys) {
      const k = normalizeRel(key);
      if (this.preTurnDirty.has(k)) {
        if (this.preTurnBaseline.has(k)) {
          const existed = this.preTurnExisted.get(k) ?? true;
          out.set(k, { existed, content: existed ? this.preTurnBaseline.get(k)! : null });
        } else {
          out.set(k, 'skip'); // dirty but unreadable (binary/too large)
        }
        continue;
      }
      const ref = toReviewKey(this.workspaceRoot, k, this.workspaceRoot);
      if (ref?.external) {
        out.set(k, 'skip'); // external path never snapshotted — cannot verify
        continue;
      }
      if (!this.turnStartFiles.has(k)) {
        // Absent from the turn-start index ⇒ created during this turn.
        out.set(k, { existed: false, content: null });
        continue;
      }
      // Existed at turn start and was clean ⇒ git HEAD is the pre-turn content.
      const head = await gitShow(this.workspaceRoot, k);
      out.set(k, head != null ? { existed: true, content: head } : 'skip');
    }
    return out;
  }

  /**
   * Advance or drop the frozen turn snapshot when Keep resolves a file so a later
   * watcher cannot resurrect against the old `1c90eb44`-style pre-turn body.
   */
  private syncPreTurnAfterBaselineChange(
    key: string,
    nextBaseline: string | undefined,
    cleared: boolean,
  ): void {
    if (cleared) {
      this.preTurnBaseline.delete(key);
      this.preTurnDirty.delete(key);
      this.preTurnExisted.delete(key);
      return;
    }
    if (nextBaseline != null) {
      this.preTurnBaseline.set(key, nextBaseline);
      this.preTurnDirty.add(key);
      this.preTurnExisted.set(key, true);
    }
  }

  /** Compare current on-disk content to recorded baselines for step-reported edits. */
  async reconcileEditedPaths(editedPaths: string[]): Promise<void> {
    for (const raw of editedPaths) {
      const ref = toReviewKey(this.workspaceRoot, raw, this.workspaceRoot);
      if (!ref) {
        continue;
      }
      const key = ref.key;
      const abs = ref.absPath;
      const after = await this.readDiskText(abs);
      const existing = this.tracker.get(key);
      let before = existing?.before;
      if (before == null && this.preTurnBaseline.has(key)) {
        before = this.preTurnBaseline.get(key)!;
      }
      if (before == null && !existing?.createdThisTurn && !ref.external) {
        // Still no baseline — try git HEAD for clean workspace files; otherwise leave null.
        before = (await gitShow(this.workspaceRoot, key)) ?? undefined;
      }
      const existingBefore = existing?.before;
      const changed = reconcileDiskEdit(this.tracker, key, before ?? null, after);
      if (changed) {
        this.maybeNotifyDirtyConflict(key, abs);
        // Never let reconcile rewind an advanced Keep baseline to preTurn/git.
        const change = this.tracker.get(key);
        if (
          existingBefore != null &&
          change?.before != null &&
          change.before !== existingBefore &&
          before != null &&
          change.before === before
        ) {
          this.tracker.updateBefore(key, existingBefore);
        }
        notifyBaselineChanged(key, this.activeThreadId);
      }
    }
  }

  /** UI dock list (path + status + line counts). */
  snapshot(): ReviewFile[] {
    return this.listPending();
  }

  /**
   * Full in-memory pending map for the active thread.
   * Never written to workspaceState/disk — VS Code reload auto-keeps edits.
   */
  exportSnapshots(): Map<string, TrackedChange> {
    return this.tracker.exportSnapshots();
  }

  /** Swap tracker to another thread's in-memory snapshots (or empty). */
  importSnapshots(snapshots: Map<string, TrackedChange> | undefined): void {
    this.tracker.importSnapshots(snapshots);
    this.emit();
  }

  /** Drop all pending (Keep-all) without touching files — used on host dispose. */
  clearPending(): void {
    this.tracker.clear();
    this.emit();
  }

  listPending(): ReviewFile[] {
    return this.tracker.listPending().map((f) => {
      const external = Boolean(f.external);
      const absPath = f.absPath || absFromReviewKey(this.workspaceRoot, f.path);
      return {
        ...f,
        external,
        absPath,
        displayPath: external ? shortenHomePath(absPath) : f.path,
      };
    });
  }

  getChange(filePath: string): TrackedChange | undefined {
    return this.tracker.get(filePath);
  }

  /**
   * Single source of truth for pending baseline text (`TrackedChange.before`).
   * `auggie-before://` must read this (via authority) — never a separate cache.
   */
  getBaselineText(filePath: string): string | undefined {
    const change = this.tracker.get(filePath);
    if (!change) {
      return undefined;
    }
    if (change.before != null) {
      return change.before;
    }
    return change.createdThisTurn ? '' : undefined;
  }

  /**
   * Refresh pending `after` from live editor/disk text. Returns cleared when
   * current === before (net-zero auto-clear after gutter reverts).
   *
   * STRICTLY READ-ONLY for baselineText — never re-reads preTurnBaseline / git / disk
   * into `before`. Only Keep actions advance baseline.
   */
  refreshAfterFromLive(
    filePath: string,
    afterContent: string | null,
  ): 'cleared' | 'updated' | 'missing' {
    const key = normalizeRel(filePath);
    if (this.selfEditGuard.has(key)) {
      return 'missing';
    }
    const baselineBefore = this.getBaselineText(key);
    const result = this.tracker.refreshAfter(key, afterContent);
    if (result === 'cleared') {
      clearBeforeBaseline(key, this.activeThreadId);
      // Drop stale pre-turn so a post-clear watcher cannot re-seed against it.
      this.syncPreTurnAfterBaselineChange(key, baselineBefore ?? undefined, true);
    }
    // refreshAfter must never mutate baselineText — only clear the entry on net-zero.
    logReviewBaselineEvent({
      event: 'recompute',
      file: key,
      baselineText: result === 'cleared' ? baselineBefore : this.getBaselineText(key),
      liveText: afterContent,
    });
    if (result !== 'missing') {
      this.emit();
    }
    return result;
  }

  /**
   * Fold Keep Change / Keep Selected into the single mutable baselineText and
   * invalidate `auggie-before://`. Live-sync never calls this.
   */
  updateBeforeBaseline(
    filePath: string,
    beforeContent: string,
  ): 'cleared' | 'updated' | 'missing' {
    const key = normalizeRel(filePath);
    const live = this.tracker.get(key)?.after;
    const result = this.tracker.updateBefore(key, beforeContent);
    if (result === 'cleared') {
      clearBeforeBaseline(key, this.activeThreadId);
      this.syncPreTurnAfterBaselineChange(key, beforeContent, true);
    } else if (result === 'updated') {
      // Advance pre-turn snapshot to the Keep'd baseline (prevents watcher resurrection).
      this.syncPreTurnAfterBaselineChange(key, beforeContent, false);
      // Notify only — provider re-reads tracker via authority (no duplicate map write).
      notifyBaselineChanged(key, this.activeThreadId);
    }
    logReviewBaselineEvent({
      event: 'keep',
      file: key,
      baselineText: this.getBaselineText(key) ?? beforeContent,
      liveText: live,
    });
    if (result !== 'missing') {
      this.emit();
    }
    return result;
  }

  async keep(paths?: string[]): Promise<void> {
    const targets = paths?.length ? paths : this.listPending().map((f) => f.path);
    for (const rel of targets) {
      const key = normalizeRel(rel);
      const live = this.tracker.get(key)?.after;
      // Keep File accepts current live as the new truth — advance pre-turn accordingly.
      if (live != null) {
        this.syncPreTurnAfterBaselineChange(key, live, true);
      } else {
        this.syncPreTurnAfterBaselineChange(key, undefined, true);
      }
    }
    this.tracker.keep(paths);
    for (const rel of targets) {
      clearBeforeBaseline(rel, this.activeThreadId);
    }
    this.emit();
  }

  async undo(paths?: string[]): Promise<void> {
    const targets = paths?.length ? paths : this.listPending().map((f) => f.path);
    for (const rel of targets) {
      const key = normalizeRel(rel);
      const change = this.tracker.get(key);
      if (!change) {
        continue;
      }
      this.beginSelfEdit(key);
      try {
        // Prefer in-memory snapshot; fall back to git for modified files without before.
        if (
          change.status === 'modified' &&
          change.before == null &&
          !change.createdThisTurn
        ) {
          await gitCheckout(this.workspaceRoot, key);
          this.tracker.keep([key]);
          clearBeforeBaseline(key, this.activeThreadId);
          this.syncPreTurnAfterBaselineChange(key, undefined, true);
          continue;
        }
        this.tracker.undo([key]);
        clearBeforeBaseline(key, this.activeThreadId);
        // File restored to original before — keep preTurn aligned or drop.
        this.syncPreTurnAfterBaselineChange(key, change.before ?? undefined, true);
      } finally {
        this.endSelfEdit(key);
      }
    }
    this.emit();
  }

  setActiveThreadId(threadId: string | undefined): void {
    this.activeThreadId = threadId?.trim() || undefined;
  }

  /**
   * Always open VS Code's native Diff Editor (`vscode.diff`).
   * Never falls back to plain `showTextDocument` / `vscode.open`.
   * Created files use an empty left baseline so all new lines highlight green.
   */
  async openDiff(filePath: string, threadId?: string): Promise<void> {
    const ref =
      toReviewKey(this.workspaceRoot, filePath, this.workspaceRoot) ||
      ({
        key: normalizeRel(filePath),
        absPath: absFromReviewKey(this.workspaceRoot, filePath),
        external: false,
      } as const);
    const key = ref.key;
    const change = this.tracker.get(key);
    const thread = (threadId || this.activeThreadId || '').trim() || undefined;
    const plan = buildNativeReviewDiff({
      workspaceRoot: this.workspaceRoot,
      relPath: key,
      before: change?.before,
      createdThisTurn: change?.createdThisTurn,
      threadId: thread,
      absPath: ref.absPath,
      pathSep: path.sep,
      external: ref.external || Boolean(change && path.isAbsolute(change.path)),
    });
    // Provider reads tracker via authority — only invalidate, never copy into a side cache.
    notifyBaselineChanged(key, thread);
    const left = vscode.Uri.from({
      scheme: plan.scheme,
      path: plan.beforePath,
      query: plan.beforeQuery,
    });
    const right = vscode.Uri.file(plan.afterFsPath);
    await vscode.commands.executeCommand(plan.command, left, right, plan.title);
    await applyPreferredDiffViewMode();
    await vscode.commands.executeCommand('setContext', 'auggieChat.isReviewDiff', true);
    await vscode.commands.executeCommand(
      'setContext',
      'auggieChat.reviewDiffPath',
      key,
    );
    // Offer enabling Diff Editor CodeLens once per session (never auto-writes settings).
    void maybePromptEnableDiffCodeLens();
  }

  /**
   * Fast workspace file search respecting baked ignore list.
   */
  async searchFiles(query: string, limit = 40): Promise<string[]> {
    const q = query.trim().replace(/^@/, '');
    const include = q ? `**/*${escapeGlob(q)}*` : '**/*';
    const exclude = `{${IGNORE_GLOBS.join(',')}}`;
    const pattern = this.workspaceFolder
      ? new vscode.RelativePattern(this.workspaceFolder, include)
      : include;
    const uris = await vscode.workspace.findFiles(pattern, exclude, limit);
    return uris
      .map((uri) => toWorkspaceRel(this.workspaceRoot, uri.fsPath))
      .filter((rel): rel is string => typeof rel === 'string' && !shouldIgnore(rel))
      .sort((a, b) => a.length - b.length || a.localeCompare(b));
  }

  dispose(): void {
    this.watcher?.dispose();
    this.watcher = undefined;
    this.clearAllExternalWatches();
    this.tracker.clear();
    this.preTurnBaseline.clear();
    this.preTurnDirty.clear();
    this.preTurnExisted.clear();
    this.turnStartFiles.clear();
    clearBeforeBaselines();
  }

  /**
   * Snapshot a path (workspace or external) before mutation.
   * Returns the review key when snapshotted.
   */
  async snapshotPath(
    rawPath: string,
    source: string,
    opts?: { baselineText?: string | null; existedBefore?: boolean },
  ): Promise<string | undefined> {
    const ref = toReviewKey(this.workspaceRoot, rawPath, this.workspaceRoot);
    if (!ref) return undefined;
    const { key, absPath, external } = ref;
    if (this.preTurnBaseline.has(key) && opts?.baselineText == null) {
      return key;
    }

    let baseline = opts?.baselineText;
    let existedBefore = opts?.existedBefore;
    if (baseline === undefined) {
      const open = vscode.workspace.textDocuments.find(
        (d) => d.uri.scheme === 'file' && canonicalizeFsPath(d.uri.fsPath, this.workspaceRoot) === absPath,
      );
      if (open) {
        baseline = open.getText();
        existedBefore = true;
      } else {
        const disk = await this.readDiskText(absPath);
        if (disk != null) {
          baseline = disk;
          existedBefore = true;
        } else {
          baseline = '';
          existedBefore = false;
        }
      }
    }
    if (existedBefore == null) {
      existedBefore = baseline != null && baseline !== '' ? true : this.fsImpl.exists(absPath);
    }

    this.preTurnDirty.add(key);
    if (!this.preTurnBaseline.has(key) || opts?.baselineText != null) {
      this.preTurnBaseline.set(key, baseline ?? '');
    }
    if (existedBefore != null) {
      this.preTurnExisted.set(key, existedBefore);
    }

    if (external) {
      this.ensureExternalWatch(absPath, key);
    }

    const liveLines = countLinesQuick(baseline ?? '');
    acpLog.info('review.external_track', {
      source,
      path: absPath,
      external,
      existedBefore,
      baselineLines: liveLines,
      liveLines,
      pendingHunkCount: this.tracker.get(key) ? 1 : 0,
    });
    return key;
  }

  /** Seed baseline from ACP diff oldText when no prior snapshot exists. */
  async seedFromDiff(opts: {
    rawPath: string;
    oldText: string | null | undefined;
    newText?: string | null;
    source?: string;
  }): Promise<void> {
    const ref = toReviewKey(this.workspaceRoot, opts.rawPath, this.workspaceRoot);
    if (!ref) return;
    const existedBefore = opts.oldText != null;
    const baseline = opts.oldText == null ? '' : opts.oldText;
    await this.snapshotPath(opts.rawPath, opts.source || 'acp-diff', {
      baselineText: baseline,
      existedBefore,
    });
    const after =
      opts.newText !== undefined
        ? opts.newText
        : await this.readLiveText(ref.absPath);
    reconcileDiskEdit(this.tracker, ref.key, baseline, after);
    if (ref.external) {
      this.ensureExternalWatch(ref.absPath, ref.key);
    }
    notifyBaselineChanged(ref.key, this.activeThreadId);
    this.emit();
  }

  async recomputeFile(rawPath: string): Promise<void> {
    const ref = toReviewKey(this.workspaceRoot, rawPath, this.workspaceRoot);
    if (!ref) return;
    const before =
      this.tracker.get(ref.key)?.before ??
      this.preTurnBaseline.get(ref.key) ??
      null;
    const after = await this.readLiveText(ref.absPath);
    reconcileDiskEdit(this.tracker, ref.key, before, after);
    if (ref.external) {
      this.ensureExternalWatch(ref.absPath, ref.key);
    }
    this.emit();
  }

  /** ACP fs/write_text_file: snapshot first, write, recompute. */
  async handleFsWriteTextFile(rawPath: string, content: string): Promise<void> {
    assertSafeFsPath(rawPath);
    const ref = toReviewKey(this.workspaceRoot, rawPath, this.workspaceRoot);
    if (!ref) return;
    await this.snapshotPath(rawPath, 'acp.fs_write');
    const open = vscode.workspace.textDocuments.find(
      (d) =>
        d.uri.scheme === 'file' &&
        canonicalizeFsPath(d.uri.fsPath, this.workspaceRoot) === ref.absPath,
    );
    if (open && !open.isClosed) {
      const edit = new vscode.WorkspaceEdit();
      const full = new vscode.Range(open.positionAt(0), open.positionAt(open.getText().length));
      edit.replace(open.uri, full, content);
      await vscode.workspace.applyEdit(edit);
    } else {
      this.fsImpl.mkdirp(path.dirname(ref.absPath));
      this.fsImpl.write(ref.absPath, content);
    }
    acpLog.info('acp.fs_write', { path: ref.absPath, external: ref.external });
    await this.recomputeFile(ref.absPath);
  }

  async handleFsReadTextFile(opts: {
    path: string;
    line?: number;
    limit?: number;
  }): Promise<{ content: string }> {
    assertSafeFsPath(opts.path);
    const abs = canonicalizeFsPath(opts.path, this.workspaceRoot);
    const open = vscode.workspace.textDocuments.find(
      (d) =>
        d.uri.scheme === 'file' &&
        canonicalizeFsPath(d.uri.fsPath, this.workspaceRoot) === abs,
    );
    let text = open && !open.isClosed ? open.getText() : (await this.readDiskText(abs)) ?? '';
    if (opts.line != null || opts.limit != null) {
      const lines = text.split(/\r?\n/);
      const start = Math.max(0, (opts.line ?? 1) - 1);
      const end =
        opts.limit != null ? start + Math.max(0, opts.limit) : lines.length;
      text = lines.slice(start, end).join('\n');
    }
    return { content: text };
  }

  private async snapshotOpenExternalTabs(): Promise<void> {
    for (const group of vscode.window.tabGroups.all) {
      for (const tab of group.tabs) {
        const input = tab.input;
        if (!(input instanceof vscode.TabInputText)) continue;
        if (input.uri.scheme !== 'file') continue;
        const abs = canonicalizeFsPath(input.uri.fsPath, this.workspaceRoot);
        const rel = toWorkspaceRel(this.workspaceRoot, abs);
        if (rel) continue; // workspace files handled by capturePreTurnBaseline
        await this.snapshotPath(abs, 'open-external-tab');
      }
    }
  }

  private async reconcileExternalSnapshots(): Promise<void> {
    for (const key of this.preTurnDirty) {
      const abs = absFromReviewKey(this.workspaceRoot, key);
      const rel = toWorkspaceRel(this.workspaceRoot, abs);
      if (rel) continue;
      await this.recomputeFile(abs);
    }
    for (const f of this.tracker.listPending()) {
      if (!f.external && !path.isAbsolute(f.path)) continue;
      await this.recomputeFile(f.absPath || f.path);
    }
  }

  private ensureExternalWatch(absPath: string, key: string): void {
    if (this.externalWatchers.has(absPath)) return;
    try {
      const dir = path.dirname(absPath);
      const base = path.basename(absPath);
      const watcher = fs.watch(dir, { persistent: false }, (event, filename) => {
        if (filename && String(filename) !== base && path.basename(String(filename)) !== base) {
          return;
        }
        const prev = this.externalWatchTimers.get(absPath);
        if (prev) clearTimeout(prev);
        this.externalWatchTimers.set(
          absPath,
          setTimeout(() => {
            this.externalWatchTimers.delete(absPath);
            if (!this.tracker.get(key) && !this.preTurnDirty.has(key)) {
              this.disposeExternalWatch(absPath);
              return;
            }
            void this.recomputeFile(absPath);
          }, 120),
        );
      });
      watcher.on('error', () => this.disposeExternalWatch(absPath));
      this.externalWatchers.set(absPath, watcher);
    } catch {
      // fail-silent
    }
  }

  private disposeExternalWatch(absPath: string): void {
    const w = this.externalWatchers.get(absPath);
    if (w) {
      try {
        w.close();
      } catch {
        // ignore
      }
      this.externalWatchers.delete(absPath);
    }
    const t = this.externalWatchTimers.get(absPath);
    if (t) {
      clearTimeout(t);
      this.externalWatchTimers.delete(absPath);
    }
  }

  private clearAllExternalWatches(): void {
    for (const abs of [...this.externalWatchers.keys()]) {
      this.disposeExternalWatch(abs);
    }
  }

  /** Dispose external watch when pending entry clears. */
  private syncExternalWatchesAfterEmit(files: ReviewFile[]): void {
    const pendingAbs = new Set(
      files.filter((f) => f.external || path.isAbsolute(f.path)).map((f) => f.absPath || f.path),
    );
    for (const abs of [...this.externalWatchers.keys()]) {
      if (!pendingAbs.has(abs) && !this.preTurnDirty.has(abs)) {
        this.disposeExternalWatch(abs);
      }
    }
  }

  private async readLiveText(absPath: string): Promise<string | null> {
    const open = vscode.workspace.textDocuments.find(
      (d) =>
        d.uri.scheme === 'file' &&
        canonicalizeFsPath(d.uri.fsPath, this.workspaceRoot) === absPath,
    );
    if (open && !open.isClosed) {
      return open.getText();
    }
    return this.readDiskText(absPath);
  }

  private async capturePreTurnBaseline(): Promise<void> {
    const git = await gitPorcelainDirtyPaths(this.workspaceRoot);
    if (git.ok) {
      for (const raw of git.paths) {
        await this.rememberPreTurnPath(raw);
      }
      // Still snapshot open workspace docs not in porcelain.
      for (const doc of vscode.workspace.textDocuments) {
        if (doc.uri.scheme !== 'file') continue;
        const rel = toWorkspaceRel(this.workspaceRoot, doc.uri.fsPath);
        if (rel) await this.rememberPreTurnPath(rel);
      }
      return;
    }

    // Non-git workspace: never fall through to before=null for existing files.
    // Always snapshot on-disk bytes (never dirty TextDocument buffers) — Auggie reads disk.
    for (const doc of vscode.workspace.textDocuments) {
      if (doc.uri.scheme !== 'file') {
        continue;
      }
      const rel = toWorkspaceRel(this.workspaceRoot, doc.uri.fsPath);
      if (!rel || shouldIgnore(rel)) {
        continue;
      }
      await this.rememberPreTurnPath(rel);
    }

    const scanned = await scanWorkspaceTextFiles(
      this.workspaceRoot,
      this.workspaceFolder,
      MAX_NONGIT_SCAN_FILES,
    );
    for (const rel of scanned) {
      await this.rememberPreTurnPath(rel);
    }
  }

  private async rememberPreTurnPath(raw: string): Promise<void> {
    const ref = toReviewKey(this.workspaceRoot, raw, this.workspaceRoot);
    if (!ref) {
      return;
    }
    const key = ref.key;
    this.preTurnDirty.add(key);
    if (this.preTurnBaseline.has(key)) {
      return;
    }
    const abs = ref.absPath;
    const content = await this.readDiskText(abs);
    if (content != null) {
      // preTurnBaseline is ONLY for seeding NEW pending entries — never overwrites
      // an existing pending entry's baselineText, and never feeds auggie-before://.
      this.preTurnBaseline.set(key, content);
      this.preTurnExisted.set(key, true);
    }
  }

  /**
   * Always read the on-disk file. Never use dirty TextDocument.getText() —
   * auggie --acp reads and writes the disk file.
   */
  private async readDiskText(abs: string): Promise<string | null> {
    try {
      const st = await fs.promises.stat(abs);
      if (!st.isFile() || st.size > MAX_BASELINE_BYTES) {
        return null;
      }
      const buf = await fs.promises.readFile(abs);
      if (buf.includes(0)) {
        return null;
      }
      return buf.toString('utf8');
    } catch {
      return null;
    }
  }

  private findDirtyOpenDoc(abs: string): vscode.TextDocument | undefined {
    const resolved = path.resolve(abs);
    for (const doc of vscode.workspace.textDocuments) {
      if (doc.uri.scheme !== 'file') {
        continue;
      }
      if (path.resolve(doc.uri.fsPath) !== resolved) {
        continue;
      }
      if (doc.isDirty) {
        return doc;
      }
    }
    return undefined;
  }

  private maybeNotifyDirtyConflict(key: string, abs: string): void {
    if (this.dirtyConflictNotified.has(key)) {
      return;
    }
    if (!this.findDirtyOpenDoc(abs)) {
      return;
    }
    this.dirtyConflictNotified.add(key);
    this.onDirtyConflict?.({ path: key, absPath: abs });
  }

  private ensureWatcher(): void {
    if (this.watcher) {
      return;
    }
    // Prefer WorkspaceFolder so roots with spaces resolve correctly.
    const pattern = this.workspaceFolder
      ? new vscode.RelativePattern(this.workspaceFolder, '**/*')
      : new vscode.RelativePattern(this.workspaceRoot, '**/*');
    this.watcher = vscode.workspace.createFileSystemWatcher(pattern);
    this.watcher.onDidCreate((uri) => void this.onFsEvent(uri, 'added'));
    this.watcher.onDidChange((uri) => void this.onFsEvent(uri, 'modified'));
    this.watcher.onDidDelete((uri) => void this.onFsEvent(uri, 'deleted'));
  }

  private async onFsEvent(uri: vscode.Uri, status: ReviewFileStatus): Promise<void> {
    if (!this.tracking) {
      return;
    }
    const ref = toReviewKey(this.workspaceRoot, uri.fsPath, this.workspaceRoot);
    if (!ref) {
      return;
    }
    const key = ref.key;
    if (this.selfEditGuard.has(key)) {
      return;
    }
    const abs = ref.absPath;
    const existing = this.tracker.get(key);

    // Unattributed FileSystemWatcher events never create dock entries.
    // Line-count refresh is limited to paths already in this tracker; other tabs
    // that already track the path are notified via onForeignDiskChange.
    if (!existing) {
      let foreignAfter: string | null = null;
      if (status !== 'deleted') {
        foreignAfter = await this.readDiskText(abs);
      }
      this.onForeignDiskChange?.(key, foreignAfter);
      return;
    }

    const beforeHint = await this.resolveBeforeHint(key, existing);

    let afterContent: string | null = null;
    if (status !== 'deleted') {
      afterContent = await this.readDiskText(abs);
    }

    // If we already have a baseline, an "added" watcher event is really a modify/replace.
    let effectiveStatus = status;
    if (status === 'added' && beforeHint != null) {
      effectiveStatus = 'modified';
    }

    const baselineBeforeEvent = existing?.before;
    this.tracker.applyEvent(key, effectiveStatus, { beforeHint, afterContent });
    // Watcher is read-only for baselineText: restore if applyEvent somehow rewound it.
    const change = this.tracker.get(key);
    if (
      baselineBeforeEvent != null &&
      change &&
      change.before !== baselineBeforeEvent
    ) {
      this.tracker.updateBefore(key, baselineBeforeEvent);
      if (afterContent != null) {
        this.tracker.refreshAfter(key, afterContent);
      }
    }
    if (status !== 'deleted') {
      this.maybeNotifyDirtyConflict(key, abs);
    }
    logReviewBaselineEvent({
      event: 'recompute',
      file: key,
      baselineText: this.getBaselineText(key),
      liveText: afterContent,
    });
    this.emit();
  }

  /**
   * Baseline priority:
   * 1) existing pending before (until Keep/Undo)
   * 2) pre-turn dirty / non-git snapshot
   * 3) first-reference on-disk snapshot (non-git or missed dirty path)
   * 4) git HEAD — only when the file was clean at turn start in a git repo
   * 5) null — agent-created file (did not exist on disk)
   */
  private async resolveBeforeHint(
    key: string,
    existing: ReturnType<ReviewTracker['get']>,
  ): Promise<string | null | undefined> {
    if (existing?.before != null) {
      // Keep existing baseline — applyEvent will reuse it; no hint needed.
      return undefined;
    }
    if (existing?.createdThisTurn) {
      return null;
    }
    if (this.preTurnDirty.has(key)) {
      // Dirty/untracked / non-git pre-turn snapshot — never fall back to HEAD.
      return this.preTurnBaseline.has(key) ? this.preTurnBaseline.get(key)! : null;
    }
    // Prefer git HEAD for clean tracked workspace files (true pre-edit).
    // Do NOT snapshot current disk here — by the time the watcher fires, Auggie may have already written.
    const abs = absFromReviewKey(this.workspaceRoot, key);
    if (!path.isAbsolute(key) && !key.startsWith('/') && !/^[A-Za-z]:/.test(key)) {
      const head = await gitShow(this.workspaceRoot, key);
      if (head != null) {
        return head;
      }
    }
    if (fs.existsSync(abs)) {
      // Non-git / untracked: if we somehow missed pre-turn capture, we cannot
      // recover true before. Leave undefined so applyEvent can still record after;
      // post-turn reconcile + step paths cover the dock.
      return undefined;
    }
    // File did not exist — treat as created this turn.
    return null;
  }

  private emit(): void {
    const files = this.listPending();
    this.syncExternalWatchesAfterEmit(files);
    this.onChange?.(files);
  }
}

function countLinesQuick(text: string): number {
  if (!text) return 0;
  const parts = text.split(/\r?\n/);
  if (parts.length && parts[parts.length - 1] === '') parts.pop();
  return parts.length;
}

/** Legacy query-encoded baseline provider (kept for older open diffs). */
export class ReviewContentProvider implements vscode.TextDocumentContentProvider {
  provideTextDocumentContent(uri: vscode.Uri): string {
    const encoded = new URLSearchParams(uri.query).get('c');
    return encoded ? decodeURIComponent(encoded) : '';
  }
}

/** Native Diff Editor left side: recorded pre-edit baseline (`auggie-before://`). */
export class BeforeBaselineContentProvider implements vscode.TextDocumentContentProvider {
  private readonly _onDidChange = new vscode.EventEmitter<vscode.Uri>();
  readonly onDidChange = this._onDidChange.event;
  private readonly unsubscribe: () => void;

  constructor() {
    this.unsubscribe = onBeforeBaselineChange((info) => {
      if (info.key === '*') {
        // Full clear — callers typically close diffs; nothing specific to refresh.
        return;
      }
      const params = new URLSearchParams();
      if (info.threadId) {
        params.set('thread', info.threadId);
      }
      this._onDidChange.fire(
        vscode.Uri.from({
          scheme: 'auggie-before',
          path: `/${info.relPath}`,
          query: params.toString(),
        }),
      );
    });
  }

  provideTextDocumentContent(uri: vscode.Uri): string {
    const content = provideBeforeBaselineContent(uri.path, uri.query);
    const rel = uri.path.replace(/^\//, '');
    logReviewBaselineEvent({
      event: 'provide',
      file: rel,
      baselineText: content,
      liveText: undefined,
    });
    return content;
  }

  dispose(): void {
    this.unsubscribe();
    this._onDidChange.dispose();
  }
}

/**
 * Optionally flip the current diff editor to inline / side-by-side via the
 * toggle command when `auggieChat.diffViewMode` is set. Never writes
 * `diffEditor.renderSideBySide` (inherit leaves the user's preference alone).
 */
export async function applyPreferredDiffViewMode(): Promise<void> {
  const mode = vscode.workspace
    .getConfiguration('auggieChat')
    .get<string>('diffViewMode', 'inherit');
  if (!mode || mode === 'inherit') {
    return;
  }
  const wantSideBySide = mode === 'sideBySide';
  const isSideBySide = vscode.workspace
    .getConfiguration('diffEditor')
    .get<boolean>('renderSideBySide', true);
  if (wantSideBySide !== Boolean(isSideBySide)) {
    try {
      await vscode.commands.executeCommand('toggle.diff.renderSideBySide');
    } catch {
      // Command unavailable in some hosts — ignore.
    }
  }
}

function escapeGlob(value: string): string {
  return value.replace(/[\\*{}\[\]?]/g, '\\$&');
}

/** Paths that are modified, staged, or untracked (respects .gitignore via porcelain). */
async function gitPorcelainDirtyPaths(
  cwd: string,
): Promise<{ ok: boolean; paths: string[] }> {
  const { spawn } = await import('child_process');
  return await new Promise((resolve) => {
    const child = spawn('git', ['status', '--porcelain', '-z'], {
      cwd,
      windowsHide: true,
    });
    const chunks: Buffer[] = [];
    child.stdout?.on('data', (d: Buffer) => chunks.push(d));
    child.on('close', (code) => {
      if (code !== 0) {
        resolve({ ok: false, paths: [] });
        return;
      }
      resolve({ ok: true, paths: parsePorcelainZ(Buffer.concat(chunks)) });
    });
    child.on('error', () => resolve({ ok: false, paths: [] }));
  });
}

/**
 * Best-effort scan of small non-git workspaces for text files to baseline.
 * Capped at `limit` files, each <= 2 MB, skipping ignore globs / binaries.
 */
async function scanWorkspaceTextFiles(
  cwd: string,
  folder: vscode.WorkspaceFolder | undefined,
  limit: number,
): Promise<string[]> {
  const exclude = `{${IGNORE_GLOBS.join(',')}}`;
  try {
    const pattern = folder
      ? new vscode.RelativePattern(folder, '**/*')
      : new vscode.RelativePattern(cwd, '**/*');
    const uris = await vscode.workspace.findFiles(pattern, exclude, limit);
    const out: string[] = [];
    for (const uri of uris) {
      const rel = toWorkspaceRel(cwd, uri.fsPath);
      if (!rel || shouldIgnore(rel)) {
        continue;
      }
      try {
        const st = await fs.promises.stat(uri.fsPath);
        if (!st.isFile() || st.size > MAX_BASELINE_BYTES) {
          continue;
        }
        const buf = await fs.promises.readFile(uri.fsPath);
        if (buf.includes(0)) {
          continue;
        }
        out.push(rel);
      } catch {
        // skip unreadable
      }
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * Parse `git status --porcelain -z` into current working-tree paths.
 * Rename/copy entries yield the destination path (and the source as dirty too).
 */
export function parsePorcelainZ(buf: Buffer): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < buf.length) {
    if (i + 2 > buf.length) {
      break;
    }
    const x = String.fromCharCode(buf[i]);
    const y = String.fromCharCode(buf[i + 1]);
    i += 2;
    // Optional rename/copy score digits (e.g. R100)
    while (i < buf.length && buf[i] >= 0x30 && buf[i] <= 0x39) {
      i++;
    }
    if (i < buf.length && buf[i] === 0x20) {
      i++;
    }
    const path1Start = i;
    while (i < buf.length && buf[i] !== 0) {
      i++;
    }
    const path1 = buf.slice(path1Start, i).toString('utf8');
    if (i < buf.length && buf[i] === 0) {
      i++;
    }
    const isRenameOrCopy = x === 'R' || x === 'C' || y === 'R' || y === 'C';
    let path2: string | undefined;
    if (isRenameOrCopy) {
      const path2Start = i;
      while (i < buf.length && buf[i] !== 0) {
        i++;
      }
      path2 = buf.slice(path2Start, i).toString('utf8');
      if (i < buf.length && buf[i] === 0) {
        i++;
      }
    }
    if (x === '!' && y === '!') {
      continue; // ignored
    }
    if (path1) {
      out.push(path1.replace(/\\/g, '/'));
    }
    if (path2) {
      out.push(path2.replace(/\\/g, '/'));
    }
  }
  return out;
}

async function gitShow(cwd: string, relPath: string): Promise<string | null> {
  const { spawn } = await import('child_process');
  return await new Promise<string | null>((resolve) => {
    const child = spawn('git', ['show', `HEAD:${relPath.replace(/\\/g, '/')}`], {
      cwd,
      windowsHide: true,
    });
    const chunks: Buffer[] = [];
    child.stdout?.on('data', (d: Buffer) => chunks.push(d));
    child.on('close', (code) => {
      if (code === 0) {
        resolve(Buffer.concat(chunks).toString('utf8'));
      } else {
        resolve(null);
      }
    });
    child.on('error', () => resolve(null));
  });
}

async function gitCheckout(cwd: string, relPath: string): Promise<void> {
  const { spawn } = await import('child_process');
  await new Promise<void>((resolve) => {
    const child = spawn('git', ['checkout', '--', relPath], {
      cwd,
      windowsHide: true,
      stdio: 'ignore',
    });
    child.on('close', () => resolve());
    child.on('error', () => resolve());
  });
}
