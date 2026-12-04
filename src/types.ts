/**
 * Shared Host ↔ Webview message contract for Auggie Local Chat V2.
 * All postMessage traffic must use these discriminated unions — no ad-hoc shapes.
 */

import type { ThinkingEffort } from './defaults';
import type { StepKind, StepSummary } from './stepSummary';

export type { ThinkingEffort, StepKind, StepSummary };

// ─── Shared primitives ───────────────────────────────────────────────────────

export type TurnStatus = 'idle' | 'running';

export type StepStatus = 'running' | 'done' | 'error' | 'pending_approval';

export type ReviewFileStatus = 'added' | 'modified' | 'deleted';

export type SessionOp = 'list' | 'new' | 'resume' | 'fork' | 'compact';

export type ThreadOp = 'rename' | 'delete';

export type ReviewOp = 'keep' | 'undo' | 'diff';

export type McpOp = 'refresh' | 'openConfig' | 'reloadSession';

export type ToolDecision = 'allow' | 'deny';

export type PermissionPreset = 'assisted' | 'strict';

export interface ReviewFile {
  path: string;
  status: ReviewFileStatus;
  additions?: number;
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
  /** Assistant-turn model id (persisted for badges). */
  model?: string;
  /** Assistant-turn effort (persisted for badges). */
  effort?: string;
  routeReason?: string;
  /** Display-only tool/command steps for this assistant turn (never sent to Auggie). */
  steps?: StepSummary[];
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
      manualModel?: string;
      thinkingEffort?: ThinkingEffort;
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
      type: 'files:pick';
    }
  | {
      type: 'terminal:focus';
      callId?: string;
    }
  | {
      type: 'config:set';
      permissionPreset?: PermissionPreset;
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
      turnId?: string;
      callId: string;
      status: StepStatus;
      label: string;
      command?: string;
      path?: string;
      kind?: StepKind;
      diffCounts?: { additions?: number; deletions?: number };
    }
  | {
      type: 'turn:state';
      status: TurnStatus;
      activeModel: string;
      activeEffort?: string;
      routeReason?: string;
      contextPct?: number;
      cost?: string;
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
      type: 'files:picked';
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
      thinkingEffort?: ThinkingEffort;
      permissionPreset?: PermissionPreset;
    }
  | {
      type: 'threads:list';
      activeThreadId?: string;
      threads: ThreadSummary[];
    }
  | {
      type: 'thread:show';
      thread: ThreadSummary;
      freshContext?: boolean;
    }
  | {
      type: 'feed:divider';
      text: string;
      reason?: string;
    };

export type ExtensionMessage = WebviewToHostMessage | HostToWebviewMessage;
