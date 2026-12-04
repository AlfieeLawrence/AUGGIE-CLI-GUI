import * as vscode from 'vscode';
import { isSessionFilePath, sessionFileHasContent } from './sessionFiles';
import { sanitizeSteps, type StepSummary } from './stepSummary';

export interface ThreadMessage {
  role: 'user' | 'assistant';
  text: string;
  turnId?: string;
  at: string;
  model?: string;
  effort?: string;
  routeReason?: string;
  /** Display-only steps; never reinjected into prompts. */
  steps?: StepSummary[];
}

export interface ThreadRecord {
  id: string;
  title: string;
  updatedAt: string;
  nativeSessionId?: string;
  messages: ThreadMessage[];
}

const STORAGE_KEY = 'auggieChat.uiThreads.v2';
const MAX_THREADS = 40;
const MAX_MESSAGES_PER_THREAD = 200;

/**
 * UI-only thread index (metadata + visible messages + native sessionId).
 * Does NOT reinject history into prompts.
 */
export class ThreadStore {
  constructor(private readonly context: vscode.ExtensionContext) {}

  list(): ThreadRecord[] {
    return this.read()
      .slice()
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  get(id: string): ThreadRecord | undefined {
    return this.read().find((t) => t.id === id);
  }

  create(title = 'New chat'): ThreadRecord {
    const thread: ThreadRecord = {
      id: `ui-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      title,
      updatedAt: new Date().toISOString(),
      messages: [],
    };
    const all = this.read();
    all.unshift(thread);
    this.write(all.slice(0, MAX_THREADS));
    return thread;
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

  /** Replace assistant text for an in-progress turn (streaming finalize). */
  upsertAssistant(
    threadId: string,
    turnId: string,
    text: string,
    meta?: {
      model?: string;
      effort?: string;
      routeReason?: string;
      steps?: StepSummary[];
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
        if (meta?.steps) existing.steps = sanitizeSteps(meta.steps);
      } else {
        t.messages.push({
          role: 'assistant',
          text,
          turnId,
          at: new Date().toISOString(),
          model: meta?.model,
          effort: meta?.effort,
          routeReason: meta?.routeReason,
          steps: meta?.steps ? sanitizeSteps(meta.steps) : undefined,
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
