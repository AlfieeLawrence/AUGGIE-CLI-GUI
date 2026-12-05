import * as vscode from 'vscode';
import { acpLog } from './acpLog';
import { ChatViewProvider } from './chatViewProvider';
import { BeforeBaselineContentProvider, ReviewContentProvider } from './workspaceReview';

let provider: ChatViewProvider | undefined;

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

  const statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 90);
  statusBar.name = 'Auggie';
  statusBar.text = '$(comment-discussion) Auggie';
  statusBar.tooltip = 'Toggle Auggie Chat (Ctrl+Shift+A / ⌘⇧A)';
  statusBar.command = 'auggieChat.open';
  statusBar.show();
  context.subscriptions.push(statusBar);

  context.subscriptions.push(
    vscode.commands.registerCommand('auggieChat.open', async () => {
      // Toggle: if the view is already visible, hide its side bar; otherwise focus it.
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
      if (!provider) {
        return;
      }
      await provider.resolveActiveReviewDiff('keep');
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('auggieChat.reviewUndoFile', async () => {
      if (!provider) {
        return;
      }
      await provider.resolveActiveReviewDiff('undo');
    }),
  );

  context.subscriptions.push({
    dispose: () => provider?.dispose(),
  });
}

export function deactivate(): void {
  provider?.dispose();
  provider = undefined;
}
