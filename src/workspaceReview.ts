import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import type { ReviewFile, ReviewFileStatus } from './types';

/** Data-engineering ignore defaults (baked in). */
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

interface TrackedChange {
  path: string;
  status: ReviewFileStatus;
  before?: string | null;
  createdThisTurn: boolean;
  deletedThisTurn: boolean;
}

/**
 * Keep/Undo diff tracker, data-engineering ignore list, ephemeral filtering, @file search.
 */
export class WorkspaceReview {
  private readonly workspaceRoot: string;
  private watcher: vscode.FileSystemWatcher | undefined;
  private tracking = false;
  private readonly changes = new Map<string, TrackedChange>();
  private onChange: ((files: ReviewFile[]) => void) | undefined;

  constructor(workspaceRoot: string) {
    this.workspaceRoot = workspaceRoot;
  }

  setOnChange(handler: (files: ReviewFile[]) => void): void {
    this.onChange = handler;
  }

  startTurn(): void {
    this.tracking = true;
    this.changes.clear();
    this.ensureWatcher();
    this.emit();
  }

  endTurn(): void {
    this.tracking = false;
    this.emit();
  }

  listPending(): ReviewFile[] {
    const files: ReviewFile[] = [];
    for (const change of this.changes.values()) {
      // Ephemeral: created and deleted in the same turn.
      if (change.createdThisTurn && change.deletedThisTurn) {
        continue;
      }
      files.push({ path: change.path, status: change.status });
    }
    return files.sort((a, b) => a.path.localeCompare(b.path));
  }

  async keep(paths?: string[]): Promise<void> {
    const targets = paths?.length ? paths : this.listPending().map((f) => f.path);
    for (const p of targets) {
      this.changes.delete(normalizeRel(p));
    }
    this.emit();
  }

  async undo(paths?: string[]): Promise<void> {
    const targets = paths?.length ? paths : this.listPending().map((f) => f.path);
    for (const rel of targets) {
      const key = normalizeRel(rel);
      const change = this.changes.get(key);
      if (!change) {
        continue;
      }
      const abs = path.join(this.workspaceRoot, key);
      try {
        if (change.status === 'added' || (change.createdThisTurn && change.before == null)) {
          if (fs.existsSync(abs)) {
            await fs.promises.unlink(abs);
          }
        } else if (change.status === 'deleted') {
          if (change.before != null) {
            await fs.promises.mkdir(path.dirname(abs), { recursive: true });
            await fs.promises.writeFile(abs, change.before, 'utf8');
          }
        } else if (change.before != null) {
          await fs.promises.writeFile(abs, change.before, 'utf8');
        } else {
          // No in-memory snapshot — restore from git when available.
          await gitCheckout(this.workspaceRoot, key);
        }
      } catch {
        // Best-effort undo
      }
      this.changes.delete(key);
    }
    this.emit();
  }

  async openDiff(filePath: string): Promise<void> {
    const key = normalizeRel(filePath);
    const change = this.changes.get(key);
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
   * Fast workspace file search respecting .gitignore-ish defaults + baked ignore list.
   */
  async searchFiles(query: string, limit = 40): Promise<string[]> {
    const q = query.trim().replace(/^@/, '');
    const pattern = q ? `**/*${escapeGlob(q)}*` : '**/*';
    const exclude = `{${IGNORE_GLOBS.join(',')}}`;
    const uris = await vscode.workspace.findFiles(pattern, exclude, limit);
    return uris
      .map((uri) => path.relative(this.workspaceRoot, uri.fsPath).replace(/\\/g, '/'))
      .filter((rel) => rel && !rel.startsWith('..'))
      .sort((a, b) => a.length - b.length || a.localeCompare(b));
  }

  dispose(): void {
    this.watcher?.dispose();
    this.watcher = undefined;
    this.changes.clear();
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
    const existing = this.changes.get(key);
    if (status === 'added') {
      this.changes.set(key, {
        path: key,
        status: 'added',
        before: null,
        createdThisTurn: true,
        deletedThisTurn: existing?.deletedThisTurn ?? false,
      });
    } else if (status === 'deleted') {
      let before = existing?.before ?? null;
      if (before == null && existing?.status !== 'added') {
        // File already gone — keep prior snapshot if we had one.
        before = existing?.before ?? null;
      }
      this.changes.set(key, {
        path: key,
        status: existing?.createdThisTurn ? 'added' : 'deleted',
        before,
        createdThisTurn: existing?.createdThisTurn ?? false,
        deletedThisTurn: true,
      });
    } else {
      let before = existing?.before;
      if (before === undefined) {
        try {
          // Snapshot current content as "before" only if we somehow missed create;
          // for modifications mid-turn without a snapshot, leave undo as best-effort.
          before = null;
        } catch {
          before = null;
        }
      }
      this.changes.set(key, {
        path: key,
        status: existing?.status === 'added' ? 'added' : 'modified',
        before: before ?? null,
        createdThisTurn: existing?.createdThisTurn ?? false,
        deletedThisTurn: false,
      });
    }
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

function normalizeRel(p: string): string {
  return p.replace(/\\/g, '/').replace(/^\.\/+/, '');
}

function shouldIgnore(rel: string): boolean {
  const n = rel.replace(/\\/g, '/');
  if (n.includes('/.venv/') || n.startsWith('.venv/')) return true;
  if (n.includes('/site-packages/')) return true;
  if (n.includes('/__pycache__/')) return true;
  if (n.includes('/.pytest_cache/')) return true;
  if (/(^|\/)data\//.test(n) || /(^|\/)logs\//.test(n)) return true;
  if (/(^|\/)node_modules\//.test(n) || /(^|\/)dist\//.test(n) || /(^|\/)\.git\//.test(n)) return true;
  if (/(^|\/)\.tmp[^/]*$/.test(n) || /(^|\/)\.tmp[^/]*\//.test(n)) return true;
  if (/\.(parquet|csv|duckdb|sqlite|db)$/i.test(n)) return true;
  return false;
}

function escapeGlob(value: string): string {
  return value.replace(/[\\*{}\[\]?]/g, '\\$&');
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
