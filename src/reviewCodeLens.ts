import * as path from 'path';
import * as vscode from 'vscode';
import { computeDiffHunks } from './diffHunks';
import { toWorkspaceRel } from './reviewTracker';

export interface ReviewCodeLensHost {
  workspaceRoot(): string | undefined;
  listAllPendingReviewPaths(): string[];
  getPendingChangeForPath(relPath: string):
    | { before: string | null; after: string | null; createdThisTurn: boolean }
    | undefined;
}

/**
 * CodeLens on tracked modified files: ✓ Keep Hunk | ↩ Undo Hunk above each pending hunk.
 */
export class ReviewHunkCodeLensProvider implements vscode.CodeLensProvider {
  private readonly _onDidChange = new vscode.EventEmitter<void>();
  readonly onDidChangeCodeLenses = this._onDidChange.event;

  constructor(private readonly host: ReviewCodeLensHost) {}

  refresh(): void {
    this._onDidChange.fire();
  }

  provideCodeLenses(
    document: vscode.TextDocument,
    _token: vscode.CancellationToken,
  ): vscode.CodeLens[] {
    if (document.uri.scheme !== 'file') {
      return [];
    }
    const root = this.host.workspaceRoot();
    if (!root) {
      return [];
    }
    const rel = toWorkspaceRel(root, document.uri.fsPath);
    if (!rel || !this.host.listAllPendingReviewPaths().includes(rel)) {
      return [];
    }
    const change = this.host.getPendingChangeForPath(rel);
    if (!change) {
      return [];
    }
    const before = change.before ?? (change.createdThisTurn ? '' : null);
    const after = change.after ?? document.getText();
    if (before == null) {
      return [];
    }
    const hunks = computeDiffHunks(before, after);
    const lenses: vscode.CodeLens[] = [];
    for (const hunk of hunks) {
      const line = Math.max(0, (hunk.modCount > 0 ? hunk.modStart : hunk.modStart) - 1);
      const range = new vscode.Range(line, 0, line, 0);
      lenses.push(
        new vscode.CodeLens(range, {
          title: '✓ Keep Hunk',
          command: 'auggie.keepHunk',
          arguments: [document.uri, hunk.modStart],
        }),
        new vscode.CodeLens(range, {
          title: '↩ Undo Hunk',
          command: 'auggie.undoHunk',
          arguments: [document.uri, hunk.modStart],
        }),
      );
    }
    return lenses;
  }
}

export function relFromUri(
  root: string | undefined,
  uri: vscode.Uri,
): string | undefined {
  if (!root || uri.scheme !== 'file') {
    return undefined;
  }
  return toWorkspaceRel(root, uri.fsPath) ?? path.basename(uri.fsPath);
}
