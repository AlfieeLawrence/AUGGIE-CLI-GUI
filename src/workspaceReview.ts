import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import {
  clearBeforeBaselines,
  provideBeforeBaselineContent,
  setBeforeBaseline,
} from './beforeBaseline';
import {
  ReviewTracker,
  normalizeRel,
  shouldIgnore,
  type ReviewTrackerFs,
  type TrackedChange,
} from './reviewTracker';
import type { ReviewFile, ReviewFileStatus } from './types';

export {
  clearBeforeBaselines,
  getBeforeBaseline,
  setBeforeBaseline,
} from './beforeBaseline';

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
  private readonly workspaceRoot: string;
  private watcher: vscode.FileSystemWatcher | undefined;
  private tracking = false;
  private readonly tracker: ReviewTracker;
  private onChange: ((files: ReviewFile[]) => void) | undefined;
  /**
   * Working-tree content for paths that were dirty/untracked at turn start.
   * Missing key + present in preTurnDirty ⇒ unreadable (binary/too large/deleted).
   */
  private readonly preTurnBaseline = new Map<string, string>();
  /** Paths dirty/untracked at turn start — never fall back to `git show HEAD:` for these. */
  private readonly preTurnDirty = new Set<string>();

  constructor(workspaceRoot: string, fsImpl: ReviewTrackerFs = nodeFs) {
    this.workspaceRoot = workspaceRoot;
    this.tracker = new ReviewTracker(workspaceRoot, fsImpl, path.join);
  }

  setOnChange(handler: (files: ReviewFile[]) => void): void {
    this.onChange = handler;
  }

  /**
   * Begin tracking for a turn. Captures an in-memory baseline of already-dirty
   * working-tree files so Undo restores pre-turn content, not HEAD.
   */
  async startTurn(): Promise<void> {
    // Keep pending Keep/Undo items across turns — only clear via keep()/undo().
    this.tracking = true;
    this.preTurnBaseline.clear();
    this.preTurnDirty.clear();
    await this.capturePreTurnBaseline();
    this.ensureWatcher();
    this.emit();
  }

  endTurn(): void {
    // Stay tracking between turns so mid-chat file events still accumulate,
    // but emit so the dock stays in sync after the agent finishes.
    this.emit();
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
    return this.tracker.listPending();
  }

  async keep(paths?: string[]): Promise<void> {
    this.tracker.keep(paths);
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
      // Prefer in-memory snapshot; fall back to git for modified files without before.
      if (
        change.status === 'modified' &&
        change.before == null &&
        !change.createdThisTurn
      ) {
        await gitCheckout(this.workspaceRoot, key);
        this.tracker.keep([key]);
        continue;
      }
      this.tracker.undo([key]);
    }
    this.emit();
  }

  async openDiff(filePath: string): Promise<void> {
    const key = normalizeRel(filePath);
    const change = this.tracker.get(key);
    const abs = path.join(this.workspaceRoot, key);
    const right = vscode.Uri.file(abs);
    if (!change || change.before == null) {
      await vscode.commands.executeCommand('vscode.open', right);
      return;
    }
    setBeforeBaseline(key, change.before);
    const left = vscode.Uri.from({
      scheme: 'auggie-before',
      path: `/${key}`,
      query: `ws=${encodeURIComponent(this.workspaceRoot)}`,
    });
    await vscode.commands.executeCommand(
      'vscode.diff',
      left,
      right,
      `${path.basename(key)} (before ↔ current)`,
    );
  }

  /**
   * Fast workspace file search respecting baked ignore list.
   */
  async searchFiles(query: string, limit = 40): Promise<string[]> {
    const q = query.trim().replace(/^@/, '');
    const pattern = q ? `**/*${escapeGlob(q)}*` : '**/*';
    const exclude = `{${IGNORE_GLOBS.join(',')}}`;
    const uris = await vscode.workspace.findFiles(pattern, exclude, limit);
    return uris
      .map((uri) => path.relative(this.workspaceRoot, uri.fsPath).replace(/\\/g, '/'))
      .filter((rel) => rel && !rel.startsWith('..') && !shouldIgnore(rel))
      .sort((a, b) => a.length - b.length || a.localeCompare(b));
  }

  dispose(): void {
    this.watcher?.dispose();
    this.watcher = undefined;
    this.tracker.clear();
    this.preTurnBaseline.clear();
    this.preTurnDirty.clear();
    clearBeforeBaselines();
  }

  private async capturePreTurnBaseline(): Promise<void> {
    const git = await gitPorcelainDirtyPaths(this.workspaceRoot);
    if (git.ok) {
      for (const raw of git.paths) {
        this.rememberPreTurnPath(raw);
      }
      return;
    }

    // Non-git workspace: never fall through to before=null for existing files.
    // 1) Open VS Code text documents in this workspace
    // 2) Small capped disk scan of text files
    for (const doc of vscode.workspace.textDocuments) {
      if (doc.uri.scheme !== 'file') {
        continue;
      }
      const rel = path.relative(this.workspaceRoot, doc.uri.fsPath).replace(/\\/g, '/');
      if (!rel || rel.startsWith('..') || shouldIgnore(rel)) {
        continue;
      }
      this.rememberPreTurnPath(rel, doc.isDirty ? doc.getText() : undefined);
    }

    const scanned = await scanWorkspaceTextFiles(this.workspaceRoot, MAX_NONGIT_SCAN_FILES);
    for (const rel of scanned) {
      this.rememberPreTurnPath(rel);
    }
  }

  private rememberPreTurnPath(raw: string, contentOverride?: string): void {
    const key = normalizeRel(raw);
    if (!key || key.startsWith('..') || shouldIgnore(key)) {
      return;
    }
    this.preTurnDirty.add(key);
    if (this.preTurnBaseline.has(key)) {
      return;
    }
    const abs = path.join(this.workspaceRoot, key);
    const content = contentOverride ?? this.readWorkingTreeText(abs);
    if (content != null) {
      this.preTurnBaseline.set(key, content);
      setBeforeBaseline(key, content);
    }
  }

  /**
   * Prefer unsaved editor buffers; otherwise disk. Skip binaries and files > 2 MB.
   */
  private readWorkingTreeText(abs: string): string | null {
    try {
      const resolved = path.resolve(abs);
      for (const doc of vscode.workspace.textDocuments) {
        if (doc.uri.scheme !== 'file') {
          continue;
        }
        if (path.resolve(doc.uri.fsPath) !== resolved) {
          continue;
        }
        if (doc.isDirty) {
          return doc.getText();
        }
        break;
      }
      if (!fs.existsSync(abs)) {
        return null;
      }
      const st = fs.statSync(abs);
      if (!st.isFile() || st.size > MAX_BASELINE_BYTES) {
        return null;
      }
      const buf = fs.readFileSync(abs);
      if (buf.indexOf(0) !== -1) {
        return null;
      }
      return buf.toString('utf8');
    } catch {
      return null;
    }
  }

  private ensureWatcher(): void {
    if (this.watcher) {
      return;
    }
    const pattern = new vscode.RelativePattern(this.workspaceRoot, '**/*');
    this.watcher = vscode.workspace.createFileSystemWatcher(pattern);
    this.watcher.onDidCreate((uri) => void this.onFsEvent(uri, 'added'));
    this.watcher.onDidChange((uri) => void this.onFsEvent(uri, 'modified'));
    this.watcher.onDidDelete((uri) => void this.onFsEvent(uri, 'deleted'));
  }

  private async onFsEvent(uri: vscode.Uri, status: ReviewFileStatus): Promise<void> {
    if (!this.tracking) {
      return;
    }
    const rel = path.relative(this.workspaceRoot, uri.fsPath).replace(/\\/g, '/');
    if (!rel || rel.startsWith('..') || shouldIgnore(rel)) {
      return;
    }
    const key = normalizeRel(rel);
    const abs = path.join(this.workspaceRoot, key);
    const existing = this.tracker.get(key);

    const beforeHint = await this.resolveBeforeHint(key, existing);

    let afterContent: string | null = null;
    if (status !== 'deleted') {
      afterContent = this.readWorkingTreeText(abs);
    }

    // If we already have a baseline, an "added" watcher event is really a modify/replace.
    let effectiveStatus = status;
    if (status === 'added' && beforeHint != null) {
      effectiveStatus = 'modified';
    }

    this.tracker.applyEvent(key, effectiveStatus, { beforeHint, afterContent });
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
    const abs = path.join(this.workspaceRoot, key);
    if (fs.existsSync(abs)) {
      // First reference during the turn: snapshot current disk/editor content once.
      const snap = this.readWorkingTreeText(abs);
      if (snap != null) {
        this.preTurnDirty.add(key);
        this.preTurnBaseline.set(key, snap);
        setBeforeBaseline(key, snap);
        return snap;
      }
    }
    const head = await gitShow(this.workspaceRoot, key);
    if (head != null) {
      return head;
    }
    // File did not exist — treat as created this turn.
    return null;
  }

  private emit(): void {
    this.onChange?.(this.listPending());
  }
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
  provideTextDocumentContent(uri: vscode.Uri): string {
    return provideBeforeBaselineContent(uri.path);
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
async function scanWorkspaceTextFiles(cwd: string, limit: number): Promise<string[]> {
  const exclude = `{${IGNORE_GLOBS.join(',')}}`;
  try {
    const uris = await vscode.workspace.findFiles('**/*', exclude, limit);
    const out: string[] = [];
    for (const uri of uris) {
      const rel = path.relative(cwd, uri.fsPath).replace(/\\/g, '/');
      if (!rel || rel.startsWith('..') || shouldIgnore(rel)) {
        continue;
      }
      try {
        const st = fs.statSync(uri.fsPath);
        if (!st.isFile() || st.size > MAX_BASELINE_BYTES) {
          continue;
        }
        const buf = fs.readFileSync(uri.fsPath);
        if (buf.indexOf(0) !== -1) {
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
