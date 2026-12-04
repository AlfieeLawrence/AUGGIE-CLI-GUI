import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import {
  ReviewTracker,
  normalizeRel,
  shouldIgnore,
  type ReviewTrackerFs,
} from './reviewTracker';
import type { ReviewFile, ReviewFileStatus } from './types';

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

  constructor(workspaceRoot: string, fsImpl: ReviewTrackerFs = nodeFs) {
    this.workspaceRoot = workspaceRoot;
    this.tracker = new ReviewTracker(workspaceRoot, fsImpl, path.join);
  }

  setOnChange(handler: (files: ReviewFile[]) => void): void {
    this.onChange = handler;
  }

  startTurn(): void {
    // Keep pending Keep/Undo items across turns — only clear via keep()/undo().
    this.tracking = true;
    this.ensureWatcher();
    this.emit();
  }

  endTurn(): void {
    // Stay tracking between turns so mid-chat file events still accumulate,
    // but emit so the dock stays in sync after the agent finishes.
    this.emit();
  }

  /** Snapshot current pending files (for per-thread restore). */
  snapshot(): ReviewFile[] {
    return this.listPending();
  }

  /** Replace pending set from a prior thread snapshot (best-effort restore). */
  restoreSnapshot(files: ReviewFile[]): void {
    this.tracker.clear();
    for (const file of files) {
      const abs = path.join(this.workspaceRoot, file.path);
      let after: string | null = null;
      if (file.status !== 'deleted') {
        try {
          after = fs.readFileSync(abs, 'utf8');
        } catch {
          after = null;
        }
      }
      this.tracker.applyEvent(file.path, file.status, {
        beforeHint: null,
        afterContent: after,
      });
    }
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
    const left = vscode.Uri.parse(
      `auggie-review:${encodeURIComponent(key)}?c=${encodeURIComponent(change.before)}`,
    );
    await vscode.commands.executeCommand(
      'vscode.diff',
      left,
      right,
      `${path.basename(key)} (Keep/Undo)`,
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

    // Always try git HEAD for a real before-image so edits don't show as +N / -0 rewrites.
    let beforeHint: string | null | undefined;
    if (existing?.before == null && !existing?.createdThisTurn) {
      beforeHint = await gitShow(this.workspaceRoot, key);
    }

    let afterContent: string | null = null;
    if (status !== 'deleted') {
      try {
        afterContent = fs.readFileSync(abs, 'utf8');
      } catch {
        afterContent = null;
      }
    }

    // If git knew the file, an "added" watcher event is really a modify/replace.
    let effectiveStatus = status;
    if (status === 'added' && beforeHint != null) {
      effectiveStatus = 'modified';
    }

    this.tracker.applyEvent(key, effectiveStatus, { beforeHint, afterContent });
    this.emit();
  }

  private emit(): void {
    this.onChange?.(this.listPending());
  }
}

/** Content provider for left-hand Undo diff. */
export class ReviewContentProvider implements vscode.TextDocumentContentProvider {
  provideTextDocumentContent(uri: vscode.Uri): string {
    const encoded = new URLSearchParams(uri.query).get('c');
    return encoded ? decodeURIComponent(encoded) : '';
  }
}

function escapeGlob(value: string): string {
  return value.replace(/[\\*{}\[\]?]/g, '\\$&');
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
