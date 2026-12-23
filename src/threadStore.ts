import * as vscode from 'vscode';
import { isSessionFilePath, sessionFileHasContent } from './sessionFiles';
import { sanitizeSteps, type StepSummary } from './stepSummary';
import { newThreadId, pruneEmptyThreads } from './threadDrafts';

export interface ThreadMessageAttachment {
  id: string;
  path: string;
  name: string;
  kind: 'image' | 'file';
  mimeType?: string;
}

export interface ThreadMessage {
  role: 'user' | 'assistant';
  text: string;
  turnId?: string;
  at: string;
  model?: string;
  effort?: string;
  routeReason?: string;
  routeProfile?: string;
  /** Display-only steps; never reinjected into prompts. */
  steps?: StepSummary[];
  /** Intermediate narration sealed before tool calls — shown inside the collapsed activity block. */
  activityNotes?: import('./turnActivity').ActivityNoteEntry[];
  /** Estimated per-turn cost label for the response footer. */
  costLabel?: string;
  /** User attachments — paths/metadata only (never base64). */
  attachments?: ThreadMessageAttachment[];
}

export type SyncedJsonlStat = {
  path?: string;
  mtimeMs: number;
  size: number;
};

export interface ThreadRecord {
  id: string;
  title: string;
  updatedAt: string;
  nativeSessionId?: string;
  messages: ThreadMessage[];
  /** Last `.jsonl` mtime/size synced into `messages` (drift detection). */
  lastSyncedJsonlStat?: SyncedJsonlStat;
}

const STORAGE_KEY = 'auggieChat.uiThreads.v2';
const MAX_THREADS = 40;
const MAX_MESSAGES_PER_THREAD = 200;
const MAX_ACTIVITY_NOTES = 24;
const MAX_ACTIVITY_NOTE_CHARS = 2000;

function sanitizeActivityNotes(
  notes: ReadonlyArray<{ text: string; beforeCallId?: string }>,
): Array<{ text: string; beforeCallId?: string }> {
  return notes
    .slice(-MAX_ACTIVITY_NOTES)
    .map((n) => ({
      text: String(n.text || '').slice(0, MAX_ACTIVITY_NOTE_CHARS),
      ...(n.beforeCallId ? { beforeCallId: String(n.beforeCallId).slice(0, 200) } : {}),
    }))
    .filter((n) => n.text.trim());
}

/**
 * UI-only thread index (metadata + visible messages + native sessionId).
 * Does NOT reinject history into prompts.
 */
export class ThreadStore {
  constructor(private readonly context: vscode.ExtensionContext) {
    // Drop legacy blank History rows left by older builds.
    this.pruneEmpty();
  }

  list(): ThreadRecord[] {
    return this.read()
      .slice()
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  /** Persisted chats with at least one message (History panel). */
  listHistory(): ThreadRecord[] {
    return this.list().filter((t) => t.messages.length > 0);
  }

  get(id: string): ThreadRecord | undefined {
    return this.read().find((t) => t.id === id);
  }

  /** Remove any 0-message threads from workspaceState. */
  pruneEmpty(): number {
    const before = this.read();
    const next = pruneEmptyThreads(before);
    if (next.length !== before.length) {
      this.write(next);
    }
    return before.length - next.length;
  }

  /**
   * Persist a draft/ephemeral thread into storage.
   * The incoming record is kept even when still empty so the first `appendMessage`
   * can land; other blank rows are pruned. Prefer calling this immediately before
   * the first user message.
   */
  persist(thread: ThreadRecord): ThreadRecord {
    // Keep other open tabs even when they still have 0 messages (failed first send).
    // History UI already hides empty rows; pruning them here closed the previous tab.
    const others = this.read().filter((t) => t.id !== thread.id);
    const record: ThreadRecord = {
      id: thread.id,
      title: thread.title,
      updatedAt: thread.updatedAt || new Date().toISOString(),
      nativeSessionId: thread.nativeSessionId,
      messages: thread.messages.slice(),
      lastSyncedJsonlStat: thread.lastSyncedJsonlStat,
    };
    others.unshift(record);
    this.write(others.slice(0, MAX_THREADS));
    return record;
  }

  create(title = 'New chat'): ThreadRecord {
    // Prefer drafts via createDraftThread + persist-on-first-send.
    // Kept for fork / rare callers that need an immediately stored id.
    const thread: ThreadRecord = {
      id: newThreadId(),
      title,
      updatedAt: new Date().toISOString(),
      messages: [],
    };
    return this.persist(thread);
  }

  /** Drop the native session binding (Edit & Rewind → fresh/forked session). */
  clearNativeSession(threadId: string): void {
    this.update(threadId, (t) => {
      t.nativeSessionId = undefined;
    });
  }

  /**
   * Edit & Rewind: keep only messages BEFORE the `userOrdinal`-th user message
   * (0-based among user-role messages). The target prompt is re-sent by the host.
   */
  truncateFromUserMessage(threadId: string, userOrdinal: number): void {
    this.update(threadId, (t) => {
      let seen = -1;
      const cut = t.messages.findIndex((m) => {
        if (m.role !== 'user') return false;
        seen += 1;
        return seen === userOrdinal;
      });
      if (cut < 0) return;
      t.messages = t.messages.slice(0, cut);
      t.updatedAt = new Date().toISOString();
    });
  }

  bindNativeSession(threadId: string, nativeSessionId: string | undefined): void {
    if (!nativeSessionId) {
      return;
    }
    // Never persist empty session file pins — they break resume and cause workspace bleed.
    if (isSessionFilePath(nativeSessionId) && !sessionFileHasContent(nativeSessionId)) {
      return;
    }
    this.update(threadId, (t) => {
      t.nativeSessionId = nativeSessionId;
    });
  }

  setLastUserTurn(
    threadId: string,
    turnId: string,
    attachments?: ThreadMessageAttachment[],
  ): void {
    this.update(threadId, (t) => {
      const current = t.messages[t.messages.length - 1];
      if (current?.role !== 'user') return;
      current.turnId = turnId;
      if (attachments?.length) current.attachments = attachments;
    });
  }

  appendMessage(
    threadId: string,
    message: Omit<ThreadMessage, 'at'> & { at?: string },
  ): void {
    this.update(threadId, (t) => {
      t.messages.push({
        ...message,
        at: message.at ?? new Date().toISOString(),
      });
      if (t.messages.length > MAX_MESSAGES_PER_THREAD) {
        t.messages = t.messages.slice(-MAX_MESSAGES_PER_THREAD);
      }
      if (
        message.role === 'user' &&
        (!t.title || t.title === 'New Task' || t.title === 'New chat')
      ) {
        t.title = message.text.trim().slice(0, 80) || t.title;
      }
      t.updatedAt = new Date().toISOString();
    });
  }

  /** Replace the entire UI transcript (e.g. after CLI TUI disk rehydrate). */
  replaceMessages(threadId: string, messages: ThreadMessage[]): void {
    this.update(threadId, (t) => {
      t.messages = messages.slice(-MAX_MESSAGES_PER_THREAD);
      t.updatedAt = new Date().toISOString();
      if (
        (!t.title || t.title === 'New Task' || t.title === 'New chat') &&
        messages.length
      ) {
        const firstUser = messages.find((m) => m.role === 'user' && m.text.trim());
        if (firstUser) {
          t.title = firstUser.text.trim().slice(0, 80);
        }
      }
    });
  }

  setLastSyncedJsonlStat(threadId: string, stat: SyncedJsonlStat | undefined): void {
    this.update(threadId, (t) => {
      t.lastSyncedJsonlStat = stat;
    });
  }

  /** Replace assistant text for an in-progress turn (streaming finalize). */
  upsertAssistant(
    threadId: string,
    turnId: string,
    text: string,
    meta?: {
      model?: string;
      effort?: string;
      routeReason?: string;
      routeProfile?: string;
      steps?: StepSummary[];
      activityNotes?: import('./turnActivity').ActivityNoteEntry[];
      costLabel?: string;
    },
  ): void {
    this.update(threadId, (t) => {
      const existing = [...t.messages]
        .reverse()
        .find((m) => m.turnId === turnId && m.role === 'assistant');
      if (existing) {
        existing.text = text;
        if (meta?.model) existing.model = meta.model;
        if (meta?.effort != null) existing.effort = meta.effort;
        if (meta?.routeReason != null) existing.routeReason = meta.routeReason;
        if (meta?.routeProfile != null) existing.routeProfile = meta.routeProfile;
        if (meta?.steps) existing.steps = sanitizeSteps(meta.steps);
        if (meta?.activityNotes) {
          existing.activityNotes = sanitizeActivityNotes(meta.activityNotes);
        } else if (meta && 'activityNotes' in meta) {
          delete existing.activityNotes;
        }
        if (meta?.costLabel != null) existing.costLabel = meta.costLabel;
      } else {
        t.messages.push({
          role: 'assistant',
          text,
          turnId,
          at: new Date().toISOString(),
          model: meta?.model,
          effort: meta?.effort,
          routeReason: meta?.routeReason,
          routeProfile: meta?.routeProfile,
          steps: meta?.steps ? sanitizeSteps(meta.steps) : undefined,
          activityNotes: meta?.activityNotes
            ? sanitizeActivityNotes(meta.activityNotes)
            : undefined,
          costLabel: meta?.costLabel,
        });
      }
      t.updatedAt = new Date().toISOString();
    });
  }

  /** Attach/replace display-only steps on an assistant turn (creates stub if needed). */
  setTurnSteps(threadId: string, turnId: string, steps: StepSummary[]): void {
    const light = sanitizeSteps(steps);
    this.update(threadId, (t) => {
      const existing = [...t.messages]
        .reverse()
        .find((m) => m.turnId === turnId && m.role === 'assistant');
      if (existing) {
        existing.steps = light;
      } else {
        t.messages.push({
          role: 'assistant',
          text: '',
          turnId,
          at: new Date().toISOString(),
          steps: light,
        });
      }
      t.updatedAt = new Date().toISOString();
    });
  }

  rename(threadId: string, title: string): void {
    const next = title.trim().slice(0, 120);
    if (!next) {
      return;
    }
    this.update(threadId, (t) => {
      t.title = next;
      t.updatedAt = new Date().toISOString();
    });
  }

  remove(threadId: string): void {
    this.write(this.read().filter((t) => t.id !== threadId));
  }

  private update(threadId: string, mutator: (t: ThreadRecord) => void): void {
    const all = this.read();
    const thread = all.find((t) => t.id === threadId);
    if (!thread) {
      return;
    }
    mutator(thread);
    this.write(all);
  }

  private read(): ThreadRecord[] {
    const raw = this.context.workspaceState.get<ThreadRecord[]>(STORAGE_KEY, []);
    return Array.isArray(raw) ? raw : [];
  }

  private write(threads: ThreadRecord[]): void {
    void this.context.workspaceState.update(STORAGE_KEY, threads);
  }
}
