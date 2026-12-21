import * as vscode from 'vscode';
import { acpLog } from './acpLog';
import { ChatViewProvider } from './chatViewProvider';
import { ReviewHunkCodeLensProvider, relFromUri } from './reviewCodeLens';
import { BeforeBaselineContentProvider, ReviewContentProvider } from './workspaceReview';
import {
  AUGGIE_VIEW_SCHEME,
  AuggieViewDocumentProvider,
  setAuggieViewDocumentProvider,
} from './auggieViewDocuments';

let provider: ChatViewProvider | undefined;
let reviewCodeLens: ReviewHunkCodeLensProvider | undefined;

export function activate(context: vscode.ExtensionContext): void {
  acpLog.info('extension activate');
  context.subscriptions.push({ dispose: () => acpLog.dispose() });
  provider = new ChatViewProvider(context);

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(ChatViewProvider.viewType, provider, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
  );

  const beforeProvider = new BeforeBaselineContentProvider();
  context.subscriptions.push(
    vscode.workspace.registerTextDocumentContentProvider('auggie-review', new ReviewContentProvider()),
    vscode.workspace.registerTextDocumentContentProvider('auggie-before', beforeProvider),
    beforeProvider,
  );

  const viewDocuments = new AuggieViewDocumentProvider<vscode.Uri>(
    new vscode.EventEmitter<vscode.Uri>(),
    (parts) => vscode.Uri.from(parts),
  );
  setAuggieViewDocumentProvider(viewDocuments);
  context.subscriptions.push(
    vscode.workspace.registerTextDocumentContentProvider(AUGGIE_VIEW_SCHEME, viewDocuments),
    viewDocuments,
    { dispose: () => setAuggieViewDocumentProvider(undefined) },
  );

  reviewCodeLens = new ReviewHunkCodeLensProvider(provider);
  context.subscriptions.push(
    vscode.languages.registerCodeLensProvider({ scheme: 'file' }, reviewCodeLens),
    provider.onReviewFilesChanged(() => reviewCodeLens?.refresh()),
    vscode.window.tabGroups.onDidChangeTabs(() => reviewCodeLens?.refresh()),
    vscode.window.onDidChangeActiveTextEditor(() => reviewCodeLens?.refresh()),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('diffEditor.codeLens')) {
        reviewCodeLens?.refresh();
      }
    }),
  );

  provider.startReviewLiveSync(context.subscriptions);

  const statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 90);
  statusBar.name = 'Auggie';
  statusBar.text = '$(comment-discussion) Auggie';
  statusBar.tooltip = 'Toggle Auggie Chat (Ctrl+Shift+A / ⌘⇧A)';
  statusBar.command = 'auggieChat.open';
  statusBar.show();
  context.subscriptions.push(statusBar);

  context.subscriptions.push(
    vscode.commands.registerCommand('auggieChat.open', async () => {
      if (provider?.isViewVisible()) {
        await provider.hideView();
        return;
      }
      await vscode.commands.executeCommand('auggieChat.sidebarView.focus');
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('auggieChat.newTask', async () => {
      if (!provider) {
        void vscode.window.showErrorMessage('Auggie is not active yet.');
        return;
      }
      await provider.newTask();
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('auggieChat.newReadOnlyTask', async () => {
      if (!provider) {
        void vscode.window.showErrorMessage('Auggie is not active yet.');
        return;
      }
      await provider.newReadOnlyTask();
    }),
    vscode.commands.registerCommand('auggieChat.restartAgent', async () => {
      if (!provider) {
        void vscode.window.showErrorMessage('Auggie is not active yet.');
        return;
      }
      await provider.restartActiveAgentAndMcps();
    }),
    vscode.commands.registerCommand('auggieChat.restartCli', async () => {
      if (!provider) {
        void vscode.window.showErrorMessage('Auggie is not active yet.');
        return;
      }
      await provider.restartAllAuggieProcesses({ announce: true });
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('auggieChat.newWorktreeTab', async () => {
      await vscode.commands.executeCommand('auggieChat.sidebarView.focus');
      await provider?.newWorktreeTab();
    }),
    vscode.commands.registerCommand('auggieChat.openAgentsPanel', () => {
      provider?.openAgentsPanel();
    }),
    vscode.commands.registerCommand('auggieChat.quickSwitchAgent', async () => {
      await provider?.quickSwitchAgent();
    }),
    vscode.commands.registerCommand('auggieChat.browseCliSessions', async () => {
      await provider?.browseCliSessions();
    }),
    vscode.commands.registerCommand('auggieChat.explainTerminalError', async () => {
      await provider?.prefillLastTerminalError();
    }),
    vscode.commands.registerCommand(
      'auggieChat.fixDiagnostic',
      async (uri?: vscode.Uri, diagnostic?: vscode.Diagnostic) => {
        await provider?.prefillDiagnosticFix(uri, diagnostic ? [diagnostic] : undefined);
      },
    ),
    vscode.languages.registerCodeActionsProvider(
      { scheme: 'file' },
      {
        provideCodeActions(document, _range, context) {
          if (!context.diagnostics.length) return [];
          return context.diagnostics.slice(0, 3).map((diagnostic) => {
            const action = new vscode.CodeAction('Fix Diagnostic with Auggie', vscode.CodeActionKind.QuickFix);
            action.diagnostics = [diagnostic];
            action.command = {
              command: 'auggieChat.fixDiagnostic',
              title: 'Fix Diagnostic with Auggie',
              arguments: [document.uri, diagnostic],
            };
            return action;
          });
        },
      },
      { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] },
    ),
    vscode.commands.registerCommand('auggie.sendSelectionToChat', async () => {
      if (!provider) {
        void vscode.window.showErrorMessage('Auggie is not active yet.');
        return;
      }
      await provider.sendSelectionToChat();
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('auggieChat.inspectAutoTiers', async () => {
      await provider?.inspectAutoTiers();
    }),
    vscode.commands.registerCommand('auggieChat.refreshModelsGuide', async () => {
      await provider?.refreshModelsGuide();
    }),
    vscode.commands.registerCommand('auggieChat.showSessionStats', async () => {
      await provider?.showSessionStats();
    }),
    vscode.commands.registerCommand('auggieChat.runStartupDiagnostics', async () => {
      await provider?.runStartupDiagnostics();
    }),
    vscode.commands.registerCommand('auggieChat.reloadSession', async () => {
      if (!provider) {
        void vscode.window.showErrorMessage('Auggie is not active yet.');
        return;
      }
      await provider.reloadSession();
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('auggieChat.reviewKeepFile', async () => {
      await provider?.resolveActiveReviewDiff('keep');
    }),
    vscode.commands.registerCommand('auggieChat.reviewUndoFile', async () => {
      await provider?.resolveActiveReviewDiff('undo');
    }),
    vscode.commands.registerCommand('auggie.keepFile', async () => {
      await provider?.resolveActiveReviewDiff('keep');
    }),
    vscode.commands.registerCommand('auggie.undoFile', async () => {
      await provider?.resolveActiveReviewDiff('undo');
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand(
      'auggie.keepHunk',
      async (uri?: vscode.Uri, anchorLine?: number) => {
        if (!provider) {
          return;
        }
        const target = uri ?? vscode.window.activeTextEditor?.document.uri;
        const root = provider.workspaceRoot();
        const rel = target ? relFromUri(root, target) : undefined;
        const at =
          anchorLine ??
          (vscode.window.activeTextEditor
            ? vscode.window.activeTextEditor.selection.active.line + 1
            : undefined);
        if (!rel || at == null) {
          return;
        }
        await provider.keepHunkAtLine(rel, at);
      },
    ),
    vscode.commands.registerCommand(
      'auggie.undoHunk',
      async (uri?: vscode.Uri, anchorLine?: number) => {
        if (!provider) {
          return;
        }
        const target = uri ?? vscode.window.activeTextEditor?.document.uri;
        const root = provider.workspaceRoot();
        const rel = target ? relFromUri(root, target) : undefined;
        const at =
          anchorLine ??
          (vscode.window.activeTextEditor
            ? vscode.window.activeTextEditor.selection.active.line + 1
            : undefined);
        if (!rel || at == null) {
          return;
        }
        await provider.undoHunkAtLine(rel, at);
      },
    ),
    vscode.commands.registerCommand('auggie.keepSelectedLines', async () => {
      await provider?.keepSelectedLines();
    }),
    vscode.commands.registerCommand('auggie.undoSelectedLines', async () => {
      await provider?.undoSelectedLines();
    }),
  );

  context.subscriptions.push({
    dispose: () => provider?.dispose(),
  });
}

export function deactivate(): void {
  provider?.dispose();
  provider = undefined;
  reviewCodeLens = undefined;
}
