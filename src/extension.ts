import * as vscode from 'vscode';
import { acpLog } from './acpLog';
import { ChatViewProvider } from './chatViewProvider';
import { ReviewContentProvider } from './workspaceReview';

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

  context.subscriptions.push(
    vscode.workspace.registerTextDocumentContentProvider('auggie-review', new ReviewContentProvider()),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('auggieChat.open', async () => {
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

  context.subscriptions.push({
    dispose: () => provider?.dispose(),
  });
}

export function deactivate(): void {
  provider?.dispose();
  provider = undefined;
}
