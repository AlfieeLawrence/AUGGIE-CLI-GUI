import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { AcpTransport, isVirtualAutoModel } from './acpTransport';
import { ModelCatalog } from './modelCatalog';
import { PassthroughModelRouter, type ModelRouter } from './modelRouter';
import { SessionService } from './sessionService';
import { ThreadStore } from './threadStore';
import type {
  HostToWebviewMessage,
  WebviewToHostMessage,
} from './types';
import { WorkspaceReview } from './workspaceReview';

export class ChatViewProvider implements vscode.WebviewViewProvider {
  public static readonly viewType = 'auggieChat.sidebarView';

  private view?: vscode.WebviewView;
  private transport = new AcpTransport();
  private sessions?: SessionService;
  private review?: WorkspaceReview;
  private readonly catalog = new ModelCatalog();
  private readonly threads: ThreadStore;
  private router: ModelRouter;
  private activeSessionId?: string;
  private activeThreadId?: string;
  private activeModel = '';
  private contextPct?: number;
  private cost?: string;
  private ready = false;
  private startPromise: Promise<void> | undefined;
  private currentAssistant = '';
  private currentTurnId = '';

  constructor(private readonly context: vscode.ExtensionContext) {
    this.threads = new ThreadStore(context);
    this.router = new PassthroughModelRouter(this.catalog);
    const cfg = vscode.workspace.getConfiguration('auggieChat');
    const saved = (cfg.get<string>('defaultModel') || '').trim();
    // Virtual Auto ids must never seed ACP startup.
    this.activeModel = isVirtualAutoModel(saved) ? '' : saved;
  }

  private get extensionUri(): vscode.Uri {
    return this.context.extensionUri;
  }

  resolveWebviewView(
    webviewView: vscode.WebviewView,
    _context: vscode.WebviewViewResolveContext,
    _token: vscode.CancellationToken,
  ): void {
    this.view = webviewView;
    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [
        vscode.Uri.joinPath(this.extensionUri, 'dist'),
        vscode.Uri.joinPath(this.extensionUri, 'media'),
        vscode.Uri.joinPath(this.extensionUri, 'webview'),
      ],
    };

    // Register before HTML so early webview posts are never dropped.
    this.context.subscriptions.push(
      webviewView.webview.onDidReceiveMessage((msg: WebviewToHostMessage) => {
        void this.onMessage(msg);
      }),
    );

    webviewView.webview.html = this.getHtml(webviewView.webview);
    this.pushThreads();
    void this.ensureStarted();
  }

  async newTask(): Promise<void> {
    const thread = this.threads.create('New Task');
    this.activeThreadId = thread.id;
    this.activeSessionId = undefined;
    this.pushThreads();
    this.post({ type: 'thread:show', thread });
    this.postTurnState('idle');
    void vscode.window.setStatusBarMessage(`Auggie: New Task (${thread.title})`, 2500);

    try {
      await this.ensureStarted();
      if (!this.ready) {
        throw new Error('Auggie ACP is not ready. Click Reload after fixing login/CLI.');
      }
      await this.transport.newSession();
      this.activeSessionId = this.transport.nativeSessionId;
      this.threads.bindNativeSession(thread.id, this.activeSessionId);
      this.pushThreads();
      await this.refreshSessions();
      this.postTurnState('idle');
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.post({
        type: 'error:banner',
        message: `New Task created. ACP still down: ${message}`,
        recoverable: true,
      });
    }
  }

  async reloadSession(): Promise<void> {
    void vscode.window.setStatusBarMessage('Auggie: Reloading session…', 2500);
    this.ready = false;
    this.startPromise = undefined;

    try {
      await this.transport.dispose();
    } catch {
      // ignore
    }
    this.transport = new AcpTransport();

    try {
      await this.ensureStarted();
      if (!this.ready) {
        throw new Error('ACP did not become ready. Check `auggie login` and the model catalog.');
      }
      await this.refreshMcp();
      await this.refreshModels();
      this.pushThreads();
      this.postTurnState('idle');
      void vscode.window.setStatusBarMessage('Auggie: Session reloaded', 2500);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.post({ type: 'error:banner', message: `Reload failed: ${message}`, recoverable: true });
      void vscode.window.showErrorMessage(`Auggie reload failed: ${message}`);
    }
  }

  dispose(): void {
    void this.transport.dispose();
    this.review?.dispose();
  }

  private workspaceRoot(): string | undefined {
    return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  }

  private async ensureStarted(): Promise<void> {
    if (this.ready) {
      return;
    }
    if (this.startPromise) {
      await this.startPromise;
      return;
    }
    const root = this.workspaceRoot();
    if (!root) {
      this.post({
        type: 'error:banner',
        message: 'Open a folder or workspace so Auggie can bind to your code.',
        recoverable: true,
      });
      return;
    }
    this.startPromise = this.startClient(root);
    try {
      await this.startPromise;
    } finally {
      this.startPromise = undefined;
    }
  }

  private async startClient(root: string): Promise<void> {
    try {
      const cfg = vscode.workspace.getConfiguration('auggieChat');
      const auggiePath = cfg.get<string>('auggiePath') || 'auggie';
      const enableToolSearch = cfg.get<boolean>('enableToolSearch') ?? true;
      const thinking = cfg.get<string>('thinkingEffort') || 'medium';

      this.sessions = new SessionService(root, auggiePath);
      this.review?.dispose();
      this.review = new WorkspaceReview(root);
      this.review.setOnChange((files) => this.post({ type: 'review:files', files }));

      await this.refreshModels();

      const startupModel = this.catalog.resolveOrDefault(
        isVirtualAutoModel(this.activeModel) ? undefined : this.activeModel,
      );
      this.activeModel = startupModel ?? '';

      if (!this.activeThreadId) {
        const existing = this.threads.list()[0];
        this.activeThreadId = existing?.id ?? this.threads.create('New Task').id;
        this.activeSessionId = existing?.nativeSessionId ?? this.activeSessionId;
      }

      this.transport.setHandlers({
        onChunk: (turnId, delta) => {
          if (turnId !== this.currentTurnId) {
            this.currentTurnId = turnId;
            this.currentAssistant = '';
          }
          this.currentAssistant += delta;
          this.post({ type: 'stream:chunk', turnId, delta });
        },
        onStep: (event) => this.post({ type: 'step:update', ...event }),
        onPermission: (callId, label) =>
          this.post({
            type: 'step:update',
            callId,
            status: 'pending_approval',
            label,
          }),
        onUsage: (info) => {
          if (info.contextPct != null) {
            this.contextPct = info.contextPct;
          }
          if (info.cost) {
            this.cost = info.cost;
          }
          this.postTurnState(this.transport.isTurning ? 'running' : 'idle');
        },
        onError: (message, recoverable) =>
          this.post({ type: 'error:banner', message, recoverable }),
        onReady: (sessionId) => {
          this.activeSessionId = sessionId ?? this.activeSessionId;
          if (this.activeThreadId) {
            this.threads.bindNativeSession(this.activeThreadId, this.activeSessionId);
            this.pushThreads();
          }
          void this.refreshSessions();
          void this.refreshMcp();
          this.postTurnState('idle');
        },
      });

      await this.transport.start({
        workspaceRoot: root,
        auggiePath,
        enableToolSearch,
        model: startupModel,
        thinking,
        sessionId: this.activeSessionId,
      });
      this.activeSessionId = this.transport.nativeSessionId ?? this.activeSessionId;
      if (this.activeThreadId) {
        this.threads.bindNativeSession(this.activeThreadId, this.activeSessionId);
      }
      this.ready = true;
      this.pushThreads();
      await this.refreshSessions();
      await this.refreshMcp();
      this.postTurnState('idle');
    } catch (err) {
      this.ready = false;
      const message = err instanceof Error ? err.message : String(err);
      this.post({ type: 'error:banner', message, recoverable: true });
    }
  }

  private async onMessage(msg: WebviewToHostMessage): Promise<void> {
    try {
      switch (msg.type) {
        case 'turn:send':
          await this.handleSend(msg);
          break;
        case 'turn:stop':
          await this.transport.stop();
          this.review?.endTurn();
          this.finalizeAssistantTurn();
          this.postTurnState('idle');
          break;
        case 'tool:approve':
          this.transport.resolvePermission(msg.callId, msg.decision);
          break;
        case 'session:action':
          await this.handleSession(msg.op, msg.sessionId);
          break;
        case 'review:action':
          await this.handleReview(msg.op, msg.paths);
          break;
        case 'mcp:action':
          await this.handleMcp(msg.op);
          break;
        case 'files:search':
          await this.ensureStarted();
          this.post({
            type: 'files:results',
            files: (await this.review?.searchFiles(msg.query)) ?? [],
          });
          break;
        case 'terminal:focus':
          await focusAuggieTerminal();
          break;
        default:
          break;
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.post({ type: 'error:banner', message, recoverable: true });
      this.postTurnState('idle');
    }
  }

  private async handleSend(msg: Extract<WebviewToHostMessage, { type: 'turn:send' }>): Promise<void> {
    await this.ensureStarted();
    if (!this.ready || this.transport.isTurning) {
      this.post({
        type: 'error:banner',
        message: 'Turn already in progress.',
        recoverable: true,
      });
      return;
    }

    if (!this.activeThreadId) {
      this.activeThreadId = this.threads.create('New Task').id;
    }

    // Refresh catalog occasionally so router validation stays current.
    if (this.catalog.models.length === 0) {
      await this.refreshModels();
    }

    const decision = this.router.resolveBeforeTurn({
      prompt: msg.text,
      attachedFiles: msg.attachedFiles,
      currentModel: this.activeModel,
      selectedMode: msg.mode,
      manualModel: msg.manualModel,
      contextPercent: this.contextPct ?? 0,
    });

    if (!decision.model) {
      this.post({
        type: 'error:banner',
        message: 'No models available from Auggie. Run `auggie login`, then Reload Session.',
        recoverable: true,
      });
      return;
    }

    if (decision.model !== this.activeModel || decision.thinking) {
      await this.transport.setModelBeforeTurn(decision.model, decision.thinking);
    }
    this.activeModel = decision.model;

    const turnId = `turn-${Date.now()}`;
    this.currentTurnId = turnId;
    this.currentAssistant = '';
    this.threads.appendMessage(this.activeThreadId, { role: 'user', text: msg.text, turnId });
    this.pushThreads();

    this.review?.startTurn();
    this.postTurnState('running', decision.reason);

    // User text + @-file references only — never assemble system prompts.
    const attachments = msg.attachedFiles
      .map((f) => f.trim())
      .filter(Boolean)
      .map((f) => (f.startsWith('@') ? f : `@${f}`));
    const prompt = [msg.text.trim(), ...attachments].filter(Boolean).join('\n');

    try {
      await this.transport.sendTurn(turnId, prompt);
    } finally {
      this.finalizeAssistantTurn();
      this.review?.endTurn();
      this.post({ type: 'review:files', files: this.review?.listPending() ?? [] });
      this.threads.bindNativeSession(this.activeThreadId, this.transport.nativeSessionId);
      this.activeSessionId = this.transport.nativeSessionId ?? this.activeSessionId;
      this.pushThreads();
      await this.refreshStats();
      this.postTurnState('idle', decision.reason);
    }
  }

  private finalizeAssistantTurn(): void {
    if (!this.activeThreadId || !this.currentTurnId || !this.currentAssistant.trim()) {
      return;
    }
    this.threads.upsertAssistant(this.activeThreadId, this.currentTurnId, this.currentAssistant);
    this.pushThreads();
  }

  private async handleSession(
    op: 'list' | 'new' | 'resume' | 'fork' | 'compact',
    sessionId?: string,
  ): Promise<void> {
    await this.ensureStarted();
    switch (op) {
      case 'list':
        this.pushThreads();
        await this.refreshSessions();
        break;
      case 'new':
        await this.newTask();
        break;
      case 'resume':
        await this.resumeThreadOrSession(sessionId);
        break;
      case 'fork':
        if (!sessionId) {
          throw new Error('fork requires sessionId');
        }
        await this.transport.setSessionBinding({ forkFrom: sessionId });
        this.activeSessionId = this.transport.nativeSessionId;
        const forked = this.threads.create('Fork');
        this.activeThreadId = forked.id;
        this.threads.bindNativeSession(forked.id, this.activeSessionId);
        this.pushThreads();
        await this.refreshSessions();
        this.postTurnState('idle');
        break;
      case 'compact': {
        const turnId = `compact-${Date.now()}`;
        this.postTurnState('running', 'Compact');
        try {
          await this.transport.sendTurn(turnId, '/compact');
        } finally {
          await this.refreshStats();
          this.postTurnState('idle');
        }
        break;
      }
      default:
        break;
    }
  }

  /**
   * `sessionId` may be a UI thread id or a native Auggie session id.
   * UI messages always restore from ThreadStore; native ACP resume is best-effort.
   */
  private async resumeThreadOrSession(sessionId?: string): Promise<void> {
    if (!sessionId) {
      throw new Error('resume requires sessionId');
    }

    const thread =
      this.threads.get(sessionId) ??
      this.threads.list().find((t) => t.nativeSessionId === sessionId);

    if (thread) {
      this.activeThreadId = thread.id;
      this.pushThreads();
    }

    const nativeId = thread?.nativeSessionId ?? (thread ? undefined : sessionId);
    if (nativeId) {
      try {
        await this.transport.setSessionBinding({ sessionId: nativeId });
        this.activeSessionId = nativeId;
        if (thread) {
          this.threads.bindNativeSession(thread.id, this.transport.nativeSessionId ?? nativeId);
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.post({
          type: 'error:banner',
          message: `Native session resume failed (UI history still shown): ${message}`,
          recoverable: true,
        });
      }
    }

    this.pushThreads();
    await this.refreshSessions();
    this.postTurnState('idle');
  }

  private async handleReview(op: 'keep' | 'undo' | 'diff', paths?: string[]): Promise<void> {
    await this.ensureStarted();
    if (!this.review) {
      return;
    }
    if (op === 'keep') {
      await this.review.keep(paths);
    } else if (op === 'undo') {
      await this.review.undo(paths);
    } else if (op === 'diff' && paths?.[0]) {
      await this.review.openDiff(paths[0]);
    }
  }

  private async handleMcp(op: 'refresh' | 'openConfig' | 'reloadSession'): Promise<void> {
    await this.ensureStarted();
    if (op === 'refresh') {
      await this.refreshMcp();
      return;
    }
    if (op === 'openConfig') {
      const configPath =
        this.sessions?.mcpConfigPath() ?? path.join(os.homedir(), '.augment', 'settings.json');
      const uri = vscode.Uri.file(configPath);
      await vscode.commands.executeCommand('vscode.open', uri);
      return;
    }
    if (op === 'reloadSession') {
      await this.reloadSession();
    }
  }

  private async refreshModels(): Promise<void> {
    const cfg = vscode.workspace.getConfiguration('auggieChat');
    const auggiePath = cfg.get<string>('auggiePath') || 'auggie';
    const root = this.workspaceRoot();
    try {
      await this.catalog.refresh(auggiePath, root);
      this.post({
        type: 'models:catalog',
        models: this.catalog.models.map((m) => ({
          id: m.id,
          label: m.label,
          provider: m.provider,
          effortLevels: m.effortLevels,
        })),
        defaultModelId: this.catalog.defaultModelId,
      });
      if (!this.catalog.validate(this.activeModel)) {
        this.activeModel = this.catalog.defaultModelId ?? '';
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.post({
        type: 'error:banner',
        message: `Could not load model catalog: ${message}`,
        recoverable: true,
      });
      this.post({ type: 'models:catalog', models: [], defaultModelId: undefined });
    }
  }

  private pushThreads(): void {
    this.post({
      type: 'threads:list',
      activeThreadId: this.activeThreadId,
      threads: this.threads.list(),
    });
  }

  private async refreshSessions(): Promise<void> {
    if (!this.sessions) {
      return;
    }
    try {
      const sessions = await this.sessions.listSessions();
      this.post({
        type: 'sessions:list',
        activeSessionId: this.activeSessionId,
        sessions,
      });
    } catch (err) {
      // Native list is best-effort; UI threads still populate history.
      const message = err instanceof Error ? err.message : String(err);
      this.post({ type: 'error:banner', message, recoverable: true });
      this.post({
        type: 'sessions:list',
        activeSessionId: this.activeSessionId,
        sessions: [],
      });
    }
  }

  private async refreshMcp(): Promise<void> {
    if (!this.sessions) {
      return;
    }
    try {
      const servers = await this.sessions.listMcpServers();
      this.post({ type: 'mcp:status', servers });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.post({ type: 'error:banner', message, recoverable: true });
      this.post({ type: 'mcp:status', servers: [] });
    }
  }

  private async refreshStats(): Promise<void> {
    if (!this.sessions) {
      return;
    }
    try {
      const stats = await this.sessions.sessionStats(this.activeSessionId);
      if (stats?.contextPct != null) {
        this.contextPct = stats.contextPct;
      }
      if (stats?.cost) {
        this.cost = stats.cost;
      } else if (stats?.creditsUsed != null) {
        this.cost = `${stats.creditsUsed} cr`;
      }
    } catch {
      // stats are best-effort after a turn
    }
  }

  private postTurnState(status: 'idle' | 'running', routeReason?: string): void {
    this.post({
      type: 'turn:state',
      status,
      activeModel: this.activeModel || '—',
      routeReason,
      contextPct: this.contextPct,
      cost: this.cost,
    });
  }

  private post(msg: HostToWebviewMessage): void {
    void this.view?.webview.postMessage(msg);
  }

  private getHtml(webview: vscode.Webview): string {
    const version = this.context.extension.packageJSON.version ?? 'dev';
    const scriptUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.extensionUri, 'dist', 'webview.js'),
    );
    const styleUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.extensionUri, 'webview', 'styles.css'),
    );
    const nonce = getNonce();
    // Cache-bust so VSIX updates don't keep a stale webview.js after install.
    const scriptSrc = scriptUri.with({ query: `v=${encodeURIComponent(String(version)) })}`;
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy"
    content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}'; img-src ${webview.cspSource} data:;" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <link rel="stylesheet" href="${styleUri}" />
  <title>Auggie</title>
</head>
<body>
  <div class="chrome">
    <strong>Auggie</strong>
    <span style="flex:1"></span>
    <button type="button" class="text-btn" id="chrome-new" title="New Task">New</button>
    <button type="button" class="text-btn" id="chrome-reload" title="Reload Session">Reload</button>
  </div>
  <div id="app"></div>
  <script nonce="${nonce}">
    (function () {
      const api = acquireVsCodeApi();
      window.__auggieVscode = api;
      var newBtn = document.getElementById('chrome-new');
      var reloadBtn = document.getElementById('chrome-reload');
      if (newBtn) {
        newBtn.addEventListener('click', function () {
          api.postMessage({ type: 'session:action', op: 'new' });
        });
      }
      if (reloadBtn) {
        reloadBtn.addEventListener('click', function () {
          api.postMessage({ type: 'mcp:action', op: 'reloadSession' });
        });
      }
    })();
  </script>
  <script nonce="${nonce}" src="${scriptSrc}"></script>
</body>
</html>`;
  }
}

function getNonce(): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let nonce = '';
  for (let i = 0; i < 32; i++) {
    nonce += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return nonce;
}

async function focusAuggieTerminal(): Promise<void> {
  const existing = vscode.window.terminals.find((t) => t.name === 'Auggie');
  const terminal = existing ?? vscode.window.createTerminal({ name: 'Auggie' });
  terminal.show(true);
}
