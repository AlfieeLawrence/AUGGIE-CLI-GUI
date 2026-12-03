/**
 * Shared Host ↔ Webview message contract for Auggie Local Chat V2.
 * All postMessage traffic must use these discriminated unions — no ad-hoc shapes.
 */

// ─── Shared primitives ───────────────────────────────────────────────────────

export type TurnMode = 'manual' | 'auto';

export type TurnStatus = 'idle' | 'running';

export type StepStatus = 'running' | 'done' | 'error' | 'pending_approval';

export type ReviewFileStatus = 'added' | 'modified' | 'deleted';

export type SessionOp = 'list' | 'new' | 'resume' | 'fork' | 'compact';

export type ThreadOp = 'rename' | 'delete';

export type ReviewOp = 'keep' | 'undo' | 'diff';

export type McpOp = 'refresh' | 'openConfig' | 'reloadSession';

export type ToolDecision = 'allow' | 'deny';

export interface ReviewFile {
  path: string;
  status: ReviewFileStatus;
  /** Line additions vs pre-edit snapshot (best-effort). */
  additions?: number;
  /** Line deletions vs pre-edit snapshot (best-effort). */
  deletions?: number;
}

export interface SessionSummary {
  id: string;
  title: string;
  updatedAt: string;
}

export interface McpServerStatus {
  name: string;
  status: string;
}

export interface CatalogModelInfo {
  id: string;
  label: string;
  provider?: string;
  effortLevels?: string[];
}

export interface ThreadMessageView {
  role: 'user' | 'assistant';
  text: string;
  turnId?: string;
  at: string;
}

export interface ThreadSummary {
  id: string;
  title: string;
  updatedAt: string;
  nativeSessionId?: string;
  messages: ThreadMessageView[];
}

// ─── Webview → Host ──────────────────────────────────────────────────────────

export type WebviewToHostMessage =
  | {
      type: 'turn:send';
      text: string;
      attachedFiles: string[];
      mode: TurnMode;
      manualModel?: string;
      thinkingEffort?: 'low' | 'medium' | 'high' | 'max';
    }
  | {
      type: 'turn:stop';
    }
  | {
      type: 'tool:approve';
      callId: string;
      decision: ToolDecision;
    }
  | {
      type: 'session:action';
      op: SessionOp;
      sessionId?: string;
    }
  | {
      type: 'thread:action';
      op: ThreadOp;
      threadId: string;
      title?: string;
    }
  | {
      type: 'review:action';
      op: ReviewOp;
      paths?: string[];
    }
  | {
      type: 'mcp:action';
      op: McpOp;
    }
  | {
      type: 'files:search';
      query: string;
    }
  | {
      /** Open the live Pseudoterminal for a shell tool call (does not re-run). */
      type: 'terminal:focus';
      callId?: string;
    };

// ─── Host → Webview ──────────────────────────────────────────────────────────

export type HostToWebviewMessage =
  | {
      type: 'stream:chunk';
      turnId: string;
      delta: string;
    }
  | {
      type: 'step:update';
      callId: string;
      status: StepStatus;
      label: string;
      command?: string;
      path?: string;
    }
  | {
      type: 'turn:state';
      status: TurnStatus;
      activeModel: string;
      routeReason?: string;
      contextPct?: number;
      cost?: string;
      /** True when native ACP resume fell back to a fresh session. */
      freshContext?: boolean;
    }
  | {
      type: 'review:files';
      files: ReviewFile[];
    }
  | {
      type: 'sessions:list';
      activeSessionId?: string;
      sessions: SessionSummary[];
    }
  | {
      type: 'mcp:status';
      servers: McpServerStatus[];
    }
  | {
      type: 'files:results';
      files: string[];
    }
  | {
      type: 'error:banner';
      message: string;
      recoverable: boolean;
    }
  | {
      type: 'models:catalog';
      models: CatalogModelInfo[];
      defaultModelId?: string;
      thinkingEffort?: 'low' | 'medium' | 'high' | 'max';
    }
  | {
      /** UI-only thread index (visible history). Native sessionId is best-effort on Auggie 1.x. */
      type: 'threads:list';
      activeThreadId?: string;
      threads: ThreadSummary[];
    }
  | {
      /** Force the webview to show this thread (clears transcript if empty/new). */
      type: 'thread:show';
      thread: ThreadSummary;
      freshContext?: boolean;
    }
  | {
      /** Inline transcript divider when agent context was reset. */
      type: 'feed:divider';
      text: string;
      reason?: string;
    };

/** Any message crossing the Host ↔ Webview boundary. */
export type ExtensionMessage = WebviewToHostMessage | HostToWebviewMessage;
