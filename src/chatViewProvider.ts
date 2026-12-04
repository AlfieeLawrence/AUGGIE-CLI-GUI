import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { acpLog } from './acpLog';
import { AcpTransport, isVirtualAutoModel, type PermissionPreset } from './acpTransport';
import {
  resolveDefaultEffort,
  resolveDefaultModel,
  type ThinkingEffort,
} from './defaults';
import { ModelCatalog } from './modelCatalog';
import { PassthroughModelRouter, type ModelRouter } from './modelRouter';
import { resumeTargetForThread } from './sessionFiles';
import { SessionService } from './sessionService';
import type { TrackedChange } from './reviewTracker';
import { sanitizeStepSummary, upsertStep, type StepSummary } from './stepSummary';
import { TaskTerminalService } from './taskTerminal';
import { ThreadStore } from './threadStore';
import type {
  HostToWebviewMessage,
  WebviewToHostMessage,
} from './types';
import { WorkspaceReview } from './workspaceReview';

export class ChatViewProvider implements vscode.WebviewViewProvider {
  public static readonly viewType = 'auggieChat.sidebarView';

  private view?: vscode.WebviewView;
  private viewVisible = false;
  private transport = new AcpTransport();
  private readonly terminals = new TaskTerminalService();
  private sessions?: SessionService;
  private review?: WorkspaceReview;
  /**
   * In-memory pending Keep/Undo snapshots per UI thread.
   * Never written to workspaceState/disk — closing VS Code auto-keeps edits.
   */
  private readonly reviewByThread = new Map<string, Map<string, TrackedChange>>();
  private readonly catalog = new ModelCatalog();
  private readonly threads: ThreadStore;
  private router: ModelRouter;
  private activeSessionId?: string;
  private activeThreadId?: string;
  private activeModel = '';
  private activeEffort: ThinkingEffort = 'medium';
  private lastRouteReason?: string;
  private permissionPreset: PermissionPreset = 'assisted';
  private contextPct?: number;
  private cost?: string;
  private ready = false;
  private startPromise: Promise<void> | undefined;
  private currentAssistant = '';
  private currentTurnId = '';
  /** Live turn steps (display-only); flushed onto the assistant message on finalize. */
  private readonly currentTurnSteps = new Map<string, StepSummary>();
  /** Native ACP resume fell back to a fresh session while UI history remains. */
  private freshContext = false;

  constructor(private readonly context: vscode.ExtensionContext) {
    this.threads = new ThreadStore(context);
    this.router = new PassthroughModelRouter(this.catalog);
    this.terminals.setStopHandler(() => {
      void this.transport.stop();
    });
    this.transport.setTerminalService(this.terminals);
    this.readSettingsIntoState();
  }

  private readSettingsIntoState(): void {
    const cfg = vscode.workspace.getConfiguration('auggieChat');
    const saved = (cfg.get<string>('defaultModel') || '').trim();
    // Virtual Auto ids must never seed ACP startup.
    this.activeModel = isVirtualAutoModel(saved) ? '' : saved;
    this.activeEffort = this.readConfiguredEffort();
    const preset = (cfg.get<string>('permissionPreset') || 'assisted').toLowerCase();
    this.permissionPreset = preset === 'strict' ? 'strict' : 'assisted';
  }

  private readConfiguredEffort(): ThinkingEffort {
    const cfg = vscode.workspace.getConfiguration('auggieChat');
    const preferred =
      cfg.get<string>('defaultEffort') ??
      cfg.get<string>('thinkingEffort') ??
      'medium';
    return (preferred || '') as ThinkingEffort;
  }

  /** Apply validated defaultModel/defaultEffort from settings + live catalog. */
  private applyDefaultsFromCatalog(): void {
    const cfg = vscode.workspace.getConfiguration('auggieChat');
    const preferredModel = (cfg.get<string>('defaultModel') || '').trim();
    const resolvedModel = resolveDefaultModel(
      this.catalog.models,
      isVirtualAutoModel(preferredModel) ? undefined : preferredModel,
      this.catalog.defaultModelId,
    );
    if (resolvedModel) {
      this.activeModel = resolvedModel;
    }
    const modelInfo = this.catalog.models.find((m) => m.id === this.activeModel);
    this.activeEffort = resolveDefaultEffort(modelInfo, this.readConfiguredEffort());
  }

  private get extensionUri(): vscode.Uri {
    return this.context.extensionUri;
  }

  isViewVisible(): boolean {
    return this.viewVisible;
  }

  async hideView(): Promise<void> {
    // Custom webview views have no hide API — toggle the side bar that hosts them.
    await vscode.commands.executeCommand('workbench.action.closeAuxiliaryBar');
    if (this.viewVisible) {
      await vscode.commands.executeCommand('workbench.action.toggleSidebarVisibility');
    }
  }

  resolveWebviewView(
    webviewView: vscode.WebviewView,
    _context: vscode.WebviewViewResolveContext,
    _token: vscode.CancellationToken,
  ): void {
    this.view = webviewView;
    this.viewVisible = webviewView.visible;
    webviewView.onDidChangeVisibility(() => {
      this.viewVisible = webviewView.visible;
    });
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
    this.pushReviewForActiveThread();
    void this.ensureStarted();
  }

  async newTask(): Promise<void> {
    this.persistActiveReview();
    const thread = this.threads.create('New chat');
    this.activeThreadId = thread.id;
    this.reviewByThread.set(thread.id, new Map());
    this.review?.importSnapshots(new Map());
    this.currentTurnSteps.clear();
    this.post({ type: 'review:files', files: [] });
    this.activeSessionId = undefined;
    this.freshContext = false;
    this.lastRouteReason = undefined;
    this.pushThreads();
    this.post({ type: 'thread:show', thread, freshContext: false });
    this.postTurnState('idle');
    void vscode.window.setStatusBarMessage(`Auggie: New chat (${thread.title})`, 2500);

    try {
      await this.ensureStarted();
      if (!this.ready) {
        throw new Error('Auggie ACP is not ready. Click Reload after fixing login/CLI.');
      }
      // Re-apply settings defaults on every New Chat.
      await this.refreshModels({ applyDefaults: true });
      // Truly new ACP conversation — no --session/--fork (prevents workspace history bleed).
      await this.transport.newSession();
      if (this.activeModel) {
        await this.transport.setModelBeforeTurn(this.activeModel, this.activeEffort || undefined, {
          allowRespawn: false,
        });
      }
      this.activeSessionId = this.transport.nativeSessionId;
      if (this.activeSessionId) {
        this.threads.bindNativeSession(thread.id, this.activeSessionId);
      }
      this.pushThreads();
      await this.refreshSessions();
      this.postTurnState('idle');
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.post({
        type: 'error:banner',
        message: `New chat created. ACP still down: ${message}`,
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
    this.transport.setTerminalService(this.terminals);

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
    this.terminals.dispose();
    this.review?.dispose();
    acpLog.dispose();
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
      this.readSettingsIntoState();
      const cfg = vscode.workspace.getConfiguration('auggieChat');
      const auggiePath = cfg.get<string>('auggiePath') || 'auggie';
      const enableToolSearch = cfg.get<boolean>('enableToolSearch') ?? true;

      this.sessions = new SessionService(root, auggiePath);
      this.review?.dispose();
      this.review = new WorkspaceReview(root);
      this.review.setOnChange((files) => {
        if (this.activeThreadId && this.review) {
          // Keep the in-memory full snapshot (with baselines) for this thread only.
          this.reviewByThread.set(this.activeThreadId, this.review.exportSnapshots());
        }
        this.post({ type: 'review:files', files });
      });
      // Reload only restores this VS Code session's in-memory map — never disk.
      if (this.activeThreadId) {
        this.review.importSnapshots(this.reviewByThread.get(this.activeThreadId));
      }

      await this.refreshModels({ applyDefaults: true });

      const startupModel = this.activeModel || undefined;
      const thinking = this.activeEffort || undefined;

      if (!this.activeThreadId) {
        const existing = this.threads.list()[0];
        this.activeThreadId = existing?.id ?? this.threads.create('New chat').id;
      }
      const activeThread = this.threads.get(this.activeThreadId);
      // Only resume a real native target (UUID or non-empty session file).
      // Empty pin files caused Auggie to continue the workspace's last session.
      const resumeTarget = resumeTargetForThread(activeThread?.nativeSessionId);
      this.activeSessionId = resumeTarget;

      this.transport.setTerminalService(this.terminals);
      this.transport.setHandlers({
        onChunk: (turnId, delta) => {
          if (turnId !== this.currentTurnId) {
            this.currentTurnId = turnId;
            this.currentAssistant = '';
          }
          this.currentAssistant += delta;
          this.post({ type: 'stream:chunk', turnId, delta });
        },
        onStep: (event) => this.handleStepEvent(event),
        // Permission UI is driven solely by onStep(pending_approval) — avoid duplicate cards.
        onPermission: () => {
          /* no-op: step card already posted */
        },
        onUsage: (info) => {
          if (info.contextPct != null) {
            this.contextPct = info.contextPct;
          }
          if (info.cost) {
            this.cost = info.cost;
          }
          this.postTurnState(this.transport.isTurning ? 'running' : 'idle');
        },
        onError: (message, recoverable) => {
          if (/native session resume failed|ui history is unchanged|started a fresh acp session/i.test(message)) {
            this.markFreshContext(message);
            return;
          }
          this.post({ type: 'error:banner', message, recoverable });
        },
        onSoftResume: () => {
          this.markFreshContext('Native session resume failed; started a fresh ACP session');
        },
        onContextBreak: (reason) => {
          this.markFreshContext(reason);
        },
        onReady: (sessionId) => {
          this.activeSessionId = sessionId ?? this.activeSessionId;
          if (this.activeThreadId && this.activeSessionId) {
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
        sessionId: resumeTarget,
        permissionPreset: this.permissionPreset,
      });
      this.activeSessionId = this.transport.nativeSessionId ?? this.activeSessionId;
      if (this.activeThreadId && this.activeSessionId) {
        this.threads.bindNativeSession(this.activeThreadId, this.activeSessionId);
      }
      this.ready = true;
      this.pushThreads();
      const active = this.activeThreadId ? this.threads.get(this.activeThreadId) : undefined;
      if (active) {
        this.post({
          type: 'thread:show',
          thread: active,
          freshContext: this.freshContext,
        });
      }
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
        case 'thread:action':
          await this.handleThreadAction(msg.op, msg.threadId, msg.title);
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
        case 'files:pick':
          await this.handleFilesPick();
          break;
        case 'terminal:focus':
          if (msg.callId) {
            this.terminals.open(msg.callId);
          } else {
            focusAuggieTerminal();
          }
          break;
        case 'config:set':
          await this.handleConfigSet(msg);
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
      this.activeThreadId = this.threads.create('New chat').id;
    }

    // Refresh catalog occasionally so router validation stays current.
    if (this.catalog.models.length === 0) {
      await this.refreshModels();
    }

    const effort = (msg.thinkingEffort ?? this.activeEffort ?? this.readConfiguredEffort()) as ThinkingEffort;

    const decision = this.router.resolveBeforeTurn({
      prompt: msg.text,
      attachedFiles: msg.attachedFiles,
      currentModel: this.activeModel,
      manualModel: msg.manualModel,
      thinkingEffort: effort,
      contextPercent: this.contextPct ?? 0,
    });
    if (!decision.thinking) {
      decision.thinking = effort;
    }

    if (!decision.model) {
      this.post({
        type: 'error:banner',
        message: 'No models available from Auggie. Run `auggie login`, then Reload Session.',
        recoverable: true,
      });
      return;
    }

    if (decision.model && (decision.model !== this.activeModel || decision.thinking !== this.activeEffort)) {
      const switchResult = await this.transport.setModelBeforeTurn(
        decision.model,
        decision.thinking || undefined,
        { allowRespawn: !decision.liveSwitchOnly },
      );
      if (switchResult.switched || !decision.liveSwitchOnly) {
        this.activeModel = decision.model;
        if (decision.thinking != null) {
          this.activeEffort = decision.thinking;
        }
      }
      if (switchResult.respawned) {
        // onContextBreak already fires Fresh context + divider from transport.
        acpLog.warn('model switch used ACP respawn', switchResult);
      }
    } else if (decision.model) {
      this.activeModel = decision.model;
      if (decision.thinking != null) {
        this.activeEffort = decision.thinking;
      }
    }

    this.lastRouteReason = decision.reason;
    const turnId = `turn-${Date.now()}`;
    this.currentTurnId = turnId;
    this.currentAssistant = '';
    this.currentTurnSteps.clear();
    this.threads.appendMessage(this.activeThreadId, { role: 'user', text: msg.text, turnId });
    this.pushThreads();

    // Snapshot dirty/untracked working-tree files before Auggie runs so Undo
    // restores pre-turn content (never HEAD) for already-dirty paths.
    await this.review?.startTurn();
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

  private async handleConfigSet(
    msg: Extract<WebviewToHostMessage, { type: 'config:set' }>,
  ): Promise<void> {
    if (msg.permissionPreset) {
      const next: PermissionPreset = msg.permissionPreset === 'strict' ? 'strict' : 'assisted';
      this.permissionPreset = next;
      await vscode.workspace
        .getConfiguration('auggieChat')
        .update('permissionPreset', next, vscode.ConfigurationTarget.Global);
      // Permission flags are CLI argv — require an ACP respawn to take effect.
      if (this.ready) {
        try {
          await this.transport.setPermissionPreset(next);
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          this.post({
            type: 'error:banner',
            message: `Permission preset saved, but ACP reload failed: ${message}`,
            recoverable: true,
          });
        }
      }
      await this.refreshModels();
      this.postTurnState(this.transport.isTurning ? 'running' : 'idle');
    }
  }

  private handleStepEvent(event: {
    callId: string;
    status: import('./types').StepStatus;
    label: string;
    command?: string;
    path?: string;
    kind?: import('./stepSummary').StepKind;
  }): void {
    // Persist/post only the lightweight StepSummary — never stdout or file bodies.
    const step = sanitizeStepSummary(event);
    upsertStep(this.currentTurnSteps, step);
    if (this.activeThreadId && this.currentTurnId) {
      this.threads.setTurnSteps(
        this.activeThreadId,
        this.currentTurnId,
        [...this.currentTurnSteps.values()],
      );
    }
    this.post({
      type: 'step:update',
      turnId: this.currentTurnId || undefined,
      ...step,
    });
  }

  private finalizeAssistantTurn(): void {
    if (!this.activeThreadId || !this.currentTurnId) {
      return;
    }
    const steps = [...this.currentTurnSteps.values()];
    if (!this.currentAssistant.trim() && steps.length === 0) {
      return;
    }
    this.threads.upsertAssistant(this.activeThreadId, this.currentTurnId, this.currentAssistant, {
      model: this.activeModel,
      effort: this.activeEffort || undefined,
      routeReason: this.lastRouteReason,
      steps: steps.length ? steps : undefined,
    });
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
        // Re-push catalog — startup models:catalog can race the webview listener.
        await this.refreshModels();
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
        this.persistActiveReview();
        const forked = this.threads.create('Fork');
        this.activeThreadId = forked.id;
        this.reviewByThread.set(forked.id, new Map());
        this.review?.importSnapshots(new Map());
        this.threads.bindNativeSession(forked.id, this.activeSessionId);
        this.pushThreads();
        this.pushReviewForActiveThread();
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

    // Snapshot current thread's review before switching away.
    this.persistActiveReview();

    const thread =
      this.threads.get(sessionId) ??
      this.threads.list().find((t) => t.nativeSessionId === sessionId);

    this.freshContext = false;
    if (thread) {
      this.activeThreadId = thread.id;
      this.currentTurnSteps.clear();
      // Swap in this thread's in-memory review (or empty) so Session A never leaks into B.
      this.review?.importSnapshots(this.reviewByThread.get(thread.id) ?? new Map());
      // Always paint UI history first — native ACP resume is best-effort on 1.x.
      this.post({ type: 'thread:show', thread, freshContext: false });
      this.pushThreads();
      this.pushReviewForActiveThread();
    }

    const priorNative = thread?.nativeSessionId;
    const nativeId =
      resumeTargetForThread(priorNative) ??
      (thread
        ? undefined
        : resumeTargetForThread(sessionId) ??
          (isLikelyNativeSession(sessionId) ? sessionId : undefined));
    if (nativeId) {
      try {
        await this.transport.setSessionBinding({ sessionId: nativeId });
        // Keep the resumed UUID — do not replace with a different runtime id from a failed fallback.
        this.activeSessionId = nativeId;
        if (thread) {
          this.threads.bindNativeSession(thread.id, nativeId);
        }
        this.freshContext = false;
      } catch {
        // Preserve priorNative on the thread so a later retry can still resume.
        this.activeSessionId = priorNative;
        this.markFreshContext('Native session resume failed; agent context may be empty until retry');
      }
    } else if (thread) {
      // UI-only history with no resumable native UUID — agent starts fresh under this UI thread.
      // Do NOT overwrite a future-bound id; there isn't one yet.
      try {
        await this.transport.newSession();
        this.activeSessionId = this.transport.nativeSessionId;
        if (this.activeSessionId) {
          this.threads.bindNativeSession(thread.id, this.activeSessionId);
        }
        this.markFreshContext('No native session to resume; started a fresh ACP session');
      } catch {
        this.markFreshContext('No native session to resume for this chat');
      }
    }

    if (thread) {
      this.post({
        type: 'thread:show',
        thread,
        freshContext: this.freshContext,
      });
    }
    this.pushThreads();
    await this.refreshSessions();
    this.postTurnState('idle');
  }

  private async handleThreadAction(
    op: 'rename' | 'delete',
    threadId: string,
    title?: string,
  ): Promise<void> {
    const existing = this.threads.get(threadId);
    if (!existing) {
      return;
    }

    if (op === 'rename') {
      // Webviews cannot use window.prompt — host InputBox is required.
      const next =
        title?.trim() ||
        (
          await vscode.window.showInputBox({
            title: 'Rename chat',
            value: existing.title || 'New chat',
            prompt: 'Chat title',
            ignoreFocusOut: true,
          })
        )?.trim();
      if (!next) {
        return;
      }
      this.threads.rename(threadId, next);
      this.pushThreads();
      if (threadId === this.activeThreadId) {
        const thread = this.threads.get(threadId);
        if (thread) {
          this.post({
            type: 'thread:show',
            thread,
            freshContext: this.freshContext,
          });
        }
      }
      return;
    }

    const confirm = await vscode.window.showWarningMessage(
      `Delete “${existing.title || 'New chat'}”?`,
      { modal: true },
      'Delete',
    );
    if (confirm !== 'Delete') {
      return;
    }

    this.threads.remove(threadId);
    this.reviewByThread.delete(threadId);
    if (this.activeThreadId === threadId) {
      const next = this.threads.list()[0] ?? this.threads.create('New chat');
      this.activeThreadId = next.id;
      this.activeSessionId = next.nativeSessionId;
      this.freshContext = false;
      this.currentTurnSteps.clear();
      this.review?.importSnapshots(this.reviewByThread.get(next.id) ?? new Map());
      this.post({ type: 'thread:show', thread: next, freshContext: false });
      this.pushReviewForActiveThread();
    }
    this.pushThreads();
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

  private async refreshModels(opts?: { applyDefaults?: boolean }): Promise<void> {
    const cfg = vscode.workspace.getConfiguration('auggieChat');
    const auggiePath = cfg.get<string>('auggiePath') || 'auggie';
    const root = this.workspaceRoot();
    try {
      await this.catalog.refresh(auggiePath, root);
      if (opts?.applyDefaults) {
        this.applyDefaultsFromCatalog();
      } else if (!this.catalog.validate(this.activeModel)) {
        // Mid-session: only fall back if the current selection vanished from the catalog.
        this.activeModel =
          resolveDefaultModel(this.catalog.models, undefined, this.catalog.defaultModelId) ?? '';
        const modelInfo = this.catalog.models.find((m) => m.id === this.activeModel);
        this.activeEffort = resolveDefaultEffort(modelInfo, this.activeEffort);
      } else {
        const modelInfo = this.catalog.models.find((m) => m.id === this.activeModel);
        this.activeEffort = resolveDefaultEffort(modelInfo, this.activeEffort);
      }
      this.post({
        type: 'models:catalog',
        models: this.catalog.models.map((m) => ({
          id: m.id,
          label: m.label,
          provider: m.provider,
          effortLevels: m.effortLevels,
        })),
        defaultModelId: this.activeModel || this.catalog.defaultModelId,
        thinkingEffort: this.activeEffort,
        permissionPreset: this.permissionPreset,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.post({
        type: 'error:banner',
        message: `Could not load model catalog: ${message}`,
        recoverable: true,
      });
      this.post({
        type: 'models:catalog',
        models: [],
        defaultModelId: undefined,
        permissionPreset: this.permissionPreset,
      });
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
    } catch {
      // Native list is best-effort; UI threads still populate history.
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
    } catch {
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

  private markFreshContext(reason: string): void {
    const isForkSwitch = /session fork|switched model via/i.test(reason);
    // Fork is expected to keep agent memory — soft divider, don't brand as "fresh".
    this.freshContext = !isForkSwitch;
    acpLog.warn('context break', { reason, freshContext: this.freshContext });
    this.post({
      type: 'feed:divider',
      text: isForkSwitch ? 'Model switched' : 'Fresh agent session',
      reason,
    });
    this.postTurnState(this.transport.isTurning ? 'running' : 'idle');
  }

  private postTurnState(status: 'idle' | 'running', routeReason?: string): void {
    this.post({
      type: 'turn:state',
      status,
      activeModel: this.activeModel || '—',
      activeEffort: this.activeEffort || undefined,
      routeReason,
      contextPct: this.contextPct,
      cost: this.cost,
      freshContext: this.freshContext,
    });
  }

  private persistActiveReview(): void {
    if (!this.activeThreadId || !this.review) {
      return;
    }
    this.reviewByThread.set(this.activeThreadId, this.review.exportSnapshots());
  }

  /** Always emit this thread's dock — including `[]` so Session A never sticks on B. */
  private pushReviewForActiveThread(): void {
    if (!this.activeThreadId) {
      this.post({ type: 'review:files', files: [] });
      return;
    }
    const files = this.review?.listPending() ?? [];
    this.post({ type: 'review:files', files });
  }

  private async handleFilesPick(): Promise<void> {
    const root = this.workspaceRoot();
    const picked = await vscode.window.showOpenDialog({
      canSelectMany: true,
      canSelectFiles: true,
      canSelectFolders: false,
      openLabel: 'Attach',
      defaultUri: root ? vscode.Uri.file(root) : undefined,
    });
    if (!picked?.length) {
      return;
    }
    const rels = picked.map((uri) => {
      if (!root) {
        return uri.fsPath;
      }
      const rel = path.relative(root, uri.fsPath).replace(/\\/g, '/');
      return rel && !rel.startsWith('..') ? rel : uri.fsPath;
    });
    this.post({ type: 'files:picked', files: rels });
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
    // Cache-bust so VSIX updates don't keep a stale webview after install.
    const vq = `v=${encodeURIComponent(String(version))}`;
    const scriptSrc = scriptUri.with({ query: vq });
    const styleSrc = styleUri.with({ query: vq });
    // Single icon chrome — webview/main.ts owns the toolbar (no duplicate "Auggie" titles).
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy"
    content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}'; img-src ${webview.cspSource} data:;" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <link rel="stylesheet" href="${styleSrc}" />
  <title>Auggie</title>
</head>
<body>
  <div class="chrome" aria-label="Chat toolbar"></div>
  <div id="app"></div>
  <script nonce="${nonce}">
    (function () {
      window.__auggieVscode = acquireVsCodeApi();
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

function isLikelyNativeSession(value: string | undefined): boolean {
  if (!value?.trim()) {
    return false;
  }
  const v = value.trim();
  if (v.startsWith('ui-')) {
    return false;
  }
  return /[\\/]/.test(v) || /\.jsonl?$/i.test(v) || /^[0-9a-f-]{8,}$/i.test(v);
}
