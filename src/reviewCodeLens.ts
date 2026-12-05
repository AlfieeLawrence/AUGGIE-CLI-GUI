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
 * CodeLens for Auggie Diff Review tabs only (never clutter plain file editors).
 * Requires `diffEditor.codeLens === true` so VS Code will render lenses inside diffs.
 * Command args are `{ uri, anchorLine }` only — handlers recompute a fresh DiffOp stream.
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
    const codeLensEnabled = vscode.workspace
      .getConfiguration('diffEditor')
      .get<boolean>('codeLens', false);
    if (!codeLensEnabled) {
      return [];
    }
    if (!isActiveAuggieReviewDiffForDocument(document.uri)) {
      // Plain file tabs stay clean — lenses only while an Auggie review diff is active.
      return [];
    }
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
      const anchorLine = Math.max(1, hunk.modCount > 0 ? hunk.modStart : hunk.modStart);
      const line = Math.max(0, anchorLine - 1);
      const range = new vscode.Range(line, 0, line, 0);
      lenses.push(
        new vscode.CodeLens(range, {
          title: '✓ Keep Change',
          command: 'auggie.keepHunk',
          arguments: [document.uri, anchorLine],
        }),
        new vscode.CodeLens(range, {
          title: '↩ Undo Change',
          command: 'auggie.undoHunk',
          arguments: [document.uri, anchorLine],
        }),
      );
    }
    return lenses;
  }
}

/** True when the active tab is a vscode.diff whose original uses `auggie-before`. */
export function isActiveAuggieReviewDiffForDocument(fileUri?: vscode.Uri): boolean {
  const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
  return isAuggieReviewDiffTab(tab, fileUri);
}

export function isAuggieReviewDiffTab(
  tab: vscode.Tab | undefined,
  fileUri?: vscode.Uri,
): boolean {
  if (!tab?.input || typeof tab.input !== 'object') {
    return false;
  }
  const input = tab.input as { original?: vscode.Uri; modified?: vscode.Uri };
  if (input.original?.scheme !== 'auggie-before') {
    return false;
  }
  if (!fileUri || fileUri.scheme !== 'file' || !input.modified) {
    return true;
  }
  return path.resolve(input.modified.fsPath) === path.resolve(fileUri.fsPath);
}

let promptedDiffCodeLensThisSession = false;

/**
 * One-time-per-session prompt when opening an Auggie review diff while
 * `diffEditor.codeLens` is false. Only writes Global settings if the user clicks Enable.
 */
export async function maybePromptEnableDiffCodeLens(): Promise<void> {
  const enabled = vscode.workspace
    .getConfiguration('diffEditor')
    .get<boolean>('codeLens', false);
  if (enabled || promptedDiffCodeLensThisSession) {
    return;
  }
  promptedDiffCodeLensThisSession = true;
  const choice = await vscode.window.showInformationMessage(
    'Enable VS Code "Diff Editor: CodeLens" to show inline Keep/Undo buttons inside diff review?',
    'Enable',
    'Not Now',
  );
  if (choice === 'Enable') {
    await vscode.workspace
      .getConfiguration('diffEditor')
      .update('codeLens', true, vscode.ConfigurationTarget.Global);
  }
}

/** Reset prompt latch (tests only). */
export function resetDiffCodeLensPromptForTests(): void {
  promptedDiffCodeLensThisSession = false;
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
