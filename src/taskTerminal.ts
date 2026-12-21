import { spawn, type ChildProcessWithoutNullStreams } from 'child_process';
import * as vscode from 'vscode';
import {
  formatAtomicLogBlock,
  formatCommandHeader,
  formatExitFooter,
  formatMcpFooter,
  formatMcpHeader,
  formatMcpPayload,
} from './commandLogFormat';
import { normalizePtyText } from './ptyText';
import {
  clearStall,
  createStallTracker,
  noteStallOutput,
  shouldMarkNeedsInteractiveTerminal,
  tickStallSilence,
  type StallTrackerState,
} from './stallDetect';
import { attachChildProcessLifecycle, isChildProcessLive } from './processLifecycle';

export {
  formatCommandHeader,
  formatExitFooter,
  formatMcpFooter,
  formatMcpHeader,
} from './commandLogFormat';

export type CommandStatus = 'running' | 'exited' | 'killed';

export interface CommandRecord {
  terminalId: string;
  command: string;
  cwd?: string;
  startedAt: number;
  endedAt?: number;
  status: CommandStatus;
  exitCode?: number | null;
  /** Normalized \\r\\n output chunks (never persisted to session files). */
  chunks: string[];
  /** Live-tail subscribers for replay tabs / shared log. */
  subscribers: Set<(chunk: string) => void>;
  child?: ChildProcessWithoutNullStreams;
  /** True after the shared Log header was written for this command. */
  logStarted?: boolean;
  /** Tab title for shared Log prefixes. */
  tabLabel?: string;
  /** Body buffered for atomic shared-Log flush on exit. */
  logBody: string[];
  stall?: StallTrackerState;
  /**
   * Fast-fail TTY/auth exit (or live stall recovery target).
   * Persists after process exit so Open in Terminal stays available.
   */
  needsInteractiveTerminal?: boolean;
  /** Owning chat tab when known (live task bar isolation). */
  tabId?: string;
}

export interface TaskTerminalMeta {
  callId: string;
  command?: string;
  status?: string;
  exitCode?: number | null;
  cwd?: string;
  tabLabel?: string;
  tabId?: string;
}

export interface TaskActivityEvent {
  callId: string;
  tabId?: string;
  kind: 'shell' | 'mcp' | 'tool';
  fullCommand: string;
  cwd?: string;
  chunk?: string;
  ended?: boolean;
  needsInteractiveTerminal?: boolean;
}

export interface McpActivityRecord {
  kind: 'mcp';
  toolCallId: string;
  server: string;
  toolName: string;
  rawInput?: unknown;
  rawOutput?: unknown;
  startedAt: number;
  endedAt?: number;
  status: CommandStatus;
  chunks: string[];
  subscribers: Set<(chunk: string) => void>;
  logStarted?: boolean;
  tabLabel?: string;
  logBody: string[];
}

interface OpenReplay {
  terminal: vscode.Terminal;
  writeEmitter: vscode.EventEmitter<string>;
  closeEmitter: vscode.EventEmitter<void | number>;
  unsubscribe?: () => void;
}

/**
 * Hybrid ACP terminal host:
 * - In-memory CommandRecord ledger (survives terminal/release until dispose)
 * - One shared `Auggie: Log` master feed (no focus steal)
 * - On-demand replay tabs via openCommandTerminal(terminalId)
 */
export class TaskTerminalService {
  private readonly records = new Map<string, CommandRecord>();
  private readonly mcpRecords = new Map<string, McpActivityRecord>();
  private readonly openById = new Map<string, OpenReplay>();
  private onStopTurn: (() => void) | undefined;
  private onStallChange:
    | ((info: {
        terminalId: string;
        tabId?: string;
        stalledOnInput: boolean;
        needsInteractiveTerminal: boolean;
        command: string;
        cwd?: string;
      }) => void)
    | undefined;
  private onLifecycle:
    | ((event: {
        type: 'created' | 'output' | 'exited' | 'released' | 'announced' | 'status';
        terminalId: string;
        callId?: string;
        command?: string;
        chunk?: string;
        tabId?: string;
        tabLabel?: string;
        code?: number | null;
        signal?: NodeJS.Signals | null;
        status?: string;
        needsInteractiveTerminal?: boolean;
        child?: ChildProcessWithoutNullStreams;
      }) => void)
    | undefined;
  private defaultTabLabel = '';
  private defaultTabId = '';
  /** Owning tab for each command/terminal id, so concurrent tabs stay isolated. */
  private readonly tabByRecordId = new Map<string, string>();
  private stallTimers = new Map<string, ReturnType<typeof setInterval>>();
  /** Shared interactive recovery terminal (user-click only). */
  private interactiveTerminal: vscode.Terminal | undefined;
  private ownerTabId: string | undefined;
  private activityHandler: ((event: TaskActivityEvent) => void) | undefined;
  private interactiveCloseSub?: vscode.Disposable;

  private logTerminal: vscode.Terminal | undefined;
  private logWrite = new vscode.EventEmitter<string>();
  private logClose = new vscode.EventEmitter<void | number>();
  private logOpened = false;
  private logPending: string[] = [];

  setStopHandler(handler: () => void): void {
    this.onStopTurn = handler;
  }

  setStallHandler(
    handler:
      | ((info: {
          terminalId: string;
          tabId?: string;
          stalledOnInput: boolean;
          needsInteractiveTerminal: boolean;
          command: string;
          cwd?: string;
        }) => void)
      | undefined,
  ): void {
    this.onStallChange = handler;
  }

  setDefaultTabLabel(label: string): void {
    this.defaultTabLabel = (label || '').trim();
  }

  setDefaultTabId(tabId: string): void {
    this.defaultTabId = (tabId || '').trim();
  }

  setLifecycleHandler(
    handler:
      | ((event: {
          type: 'created' | 'output' | 'exited' | 'released' | 'announced' | 'status';
          terminalId: string;
          callId?: string;
          command?: string;
          chunk?: string;
          tabId?: string;
          tabLabel?: string;
          code?: number | null;
          signal?: NodeJS.Signals | null;
          status?: string;
          needsInteractiveTerminal?: boolean;
          child?: ChildProcessWithoutNullStreams;
        }) => void)
      | undefined,
  ): void {
    this.onLifecycle = handler;
  }

  isProcessLive(id: string): boolean {
    const rec = this.records.get(id);
    return isChildProcessLive(rec?.child);
  }

  private rememberRecordTab(id: string, tabId?: string): void {
    if (!id) return;
    const explicit = (tabId || '').trim();
    // Keep the tab that first owned this command. A later call without an owner
    // must not move it to whichever tab was created most recently.
    if (explicit && !this.tabByRecordId.has(id)) {
      this.tabByRecordId.set(id, explicit);
      const rec = this.records.get(id);
      if (rec) rec.tabId = explicit;
      return;
    }
    if (this.tabByRecordId.has(id)) return;
    const owner = (this.records.get(id)?.tabId || this.defaultTabId || '').trim();
    if (owner) this.tabByRecordId.set(id, owner);
  }

  private tabForRecord(id: string, tabId?: string): string | undefined {
    return (
      this.tabByRecordId.get(id) ||
      this.records.get(id)?.tabId ||
      tabId ||
      this.defaultTabId ||
      ''
    ).trim() || undefined;
  }

  private emitLifecycle(
    event: Parameters<NonNullable<TaskTerminalService['onLifecycle']>>[0],
  ): void {
    this.onLifecycle?.({
      ...event,
      tabId: this.tabForRecord(event.terminalId, event.tabId),
    });
  }

  /** Tab that is about to spawn an ACP terminal child. */
  setOwnerTab(tabId: string | undefined): void {
    this.ownerTabId = tabId?.trim() || undefined;
  }

  setActivityHandler(handler: ((event: TaskActivityEvent) => void) | undefined): void {
    this.activityHandler = handler;
  }

  /** Feed buffered output from ACP tool_call_update (Auggie-internal bash). */
  ensureTask(meta: TaskTerminalMeta): void {
    const id = meta.callId;
    const existing = this.records.get(id);
    if (existing) {
      if (meta.command?.trim()) existing.command = meta.command.trim();
      if (meta.cwd) existing.cwd = meta.cwd;
      if (meta.tabLabel) existing.tabLabel = meta.tabLabel;
      if (meta.tabId && !existing.tabId) existing.tabId = meta.tabId;
      if (meta.status) {
        existing.status = mapStatus(meta.status, meta.exitCode);
      }
      if (meta.exitCode !== undefined) existing.exitCode = meta.exitCode;
      return;
    }
    const command = meta.command?.trim() || '';
    this.records.set(id, {
      terminalId: id,
      command,
      cwd: meta.cwd,
      startedAt: Date.now(),
      status: mapStatus(meta.status || 'running', meta.exitCode),
      exitCode: meta.exitCode,
      chunks: [],
      subscribers: new Set(),
      tabLabel: meta.tabLabel || this.defaultTabLabel || undefined,
      tabId: meta.tabId || this.ownerTabId || this.defaultTabId || undefined,
      logBody: [],
      stall: command ? createStallTracker(command) : undefined,
    });
  }

  appendOutput(callId: string, text: string, opts?: { echoLive?: boolean }): void {
    if (!text) return;
    this.ensureTask({ callId });
    const rec = this.records.get(callId)!;
    if (rec.command && !rec.logStarted) {
      this.beginLogCommand(rec);
    }
    const normalized = normalizePtyText(text);
    this.emitLifecycle({
      type: 'output',
      terminalId: rec.terminalId,
      command: rec.command,
      chunk: text,
      tabId: this.defaultTabId || undefined,
      tabLabel: rec.tabLabel,
    });
    rec.chunks.push(normalized);
    if (!rec.logBody) rec.logBody = [];
    rec.logBody.push(normalized);
    if (rec.stall) {
      const prev = rec.stall.stalledOnInput;
      rec.stall = noteStallOutput(rec.stall, text);
      if (rec.stall.stalledOnInput) {
        // Persist recovery affordance even if the process later exits.
        rec.needsInteractiveTerminal = true;
      }
      if (
        rec.stall.stalledOnInput !== prev ||
        (rec.stall.stalledOnInput && rec.needsInteractiveTerminal)
      ) {
        this.emitStall(rec);
      }
    }
    // Live replay subscribers get realtime; shared Log waits for atomic flush.
    for (const sub of rec.subscribers) {
      try {
        sub(normalized);
      } catch {
        // ignore
      }
    }
    if (opts?.echoLive !== false) {
      this.emitActivity(rec, { chunk: normalized });
    }
  }

  markStatus(callId: string, status: string, exitCode?: number | null): void {
    this.ensureTask({ callId, status, exitCode });
    const rec = this.records.get(callId)!;
    const mapped = mapStatus(status, exitCode);
    rec.status = mapped;
    if (exitCode !== undefined) rec.exitCode = exitCode;
    if (mapped === 'exited' || mapped === 'killed') {
      this.clearStallTimer(callId);
      if (rec.endedAt != null && rec.chunks.some((c) => c.includes('exit '))) {
        return;
      }
      rec.endedAt = Date.now();
      const code = exitCode ?? (mapped === 'killed' ? 1 : 0);
      const footer = formatExitFooter(code, rec.startedAt, rec.endedAt);
      rec.chunks.push(footer);
      if (!rec.logBody) rec.logBody = [];
      rec.logBody.push(footer);

      // Case B: persist Open in Terminal after fast-fail TTY/auth exits.
      const combined = rec.chunks.join('');
      if (
        shouldMarkNeedsInteractiveTerminal({
          exitCode: code,
          output: combined,
        })
      ) {
        rec.needsInteractiveTerminal = true;
      }

      // Clear live stall flag only — never clear needsInteractiveTerminal.
      if (rec.stall?.stalledOnInput) {
        rec.stall = clearStall(rec.stall);
      }
      this.emitStall(rec);
      this.flushAtomicCommandLog(rec);
      for (const sub of rec.subscribers) {
        try {
          sub(footer);
        } catch {
          // ignore
        }
      }
      this.emitLifecycle({
        type: 'exited',
        terminalId: rec.terminalId,
        callId,
        command: rec.command,
        tabId: this.defaultTabId || undefined,
        tabLabel: rec.tabLabel,
        code: rec.exitCode ?? null,
        status: mapped,
        needsInteractiveTerminal: Boolean(rec.needsInteractiveTerminal),
      });
    }
  }

  private emitStall(rec: CommandRecord): void {
    this.onStallChange?.({
      terminalId: rec.terminalId,
      tabId: this.tabForRecord(rec.terminalId, rec.tabId),
      stalledOnInput: Boolean(rec.stall?.stalledOnInput),
      needsInteractiveTerminal: Boolean(rec.needsInteractiveTerminal),
      command: rec.command,
      cwd: rec.cwd,
    });
  }

  private clearStallTimer(id: string): void {
    const t = this.stallTimers.get(id);
    if (t) {
      clearInterval(t);
      this.stallTimers.delete(id);
    }
  }

  private armStallTimer(rec: CommandRecord): void {
    this.clearStallTimer(rec.terminalId);
    if (!rec.stall?.silenceArmed) return;
    const id = rec.terminalId;
    this.stallTimers.set(
      id,
      setInterval(() => {
        const live = this.records.get(id);
        if (!live?.child || live.status !== 'running' || !live.stall) {
          this.clearStallTimer(id);
          return;
        }
        const prev = live.stall.stalledOnInput;
        live.stall = tickStallSilence(live.stall);
        if (live.stall.stalledOnInput) live.needsInteractiveTerminal = true;
        if (live.stall.stalledOnInput !== prev) this.emitStall(live);
      }, 2000),
    );
  }

  private flushAtomicCommandLog(rec: CommandRecord): void {
    if (!rec.logStarted) return;
    const header = formatCommandHeader(rec.command, rec.startedAt, rec.tabLabel);
    const block = formatAtomicLogBlock([header, ...rec.logBody]);
    this.writeLog(block);
  }

  /** Open or focus a dedicated replay Pseudoterminal for this command. */
  open(callId: string): void {
    this.openCommandTerminal(callId);
  }

  openCommandTerminal(terminalId: string): void {
    const existing = this.openById.get(terminalId);
    if (existing) {
      existing.terminal.show(false);
      return;
    }

    this.ensureTask({ callId: terminalId });
    const rec = this.records.get(terminalId)!;
    const writeEmitter = new vscode.EventEmitter<string>();
    const closeEmitter = new vscode.EventEmitter<void | number>();
    const name = terminalName(rec.command, terminalId);
    let unsub: (() => void) | undefined;

    const pty: vscode.Pseudoterminal = {
      onDidWrite: writeEmitter.event,
      onDidClose: closeEmitter.event,
      open: () => {
        writeEmitter.fire(formatCommandHeader(rec.command, rec.startedAt));
        for (const chunk of rec.chunks) {
          writeEmitter.fire(chunk);
        }
        if (rec.status === 'running') {
          const live = (chunk: string) => writeEmitter.fire(chunk);
          rec.subscribers.add(live);
          unsub = () => rec.subscribers.delete(live);
          const open = this.openById.get(terminalId);
          if (open) open.unsubscribe = unsub;
        }
      },
      close: () => {
        unsub?.();
        this.openById.delete(terminalId);
        writeEmitter.dispose();
        closeEmitter.dispose();
      },
      handleInput: (data: string) => {
        if (data === '\x03') {
          writeEmitter.fire(normalizePtyText('^C\r\n'));
          void this.killAcpTerminal(terminalId);
          this.onStopTurn?.();
        }
      },
    };

    // Allowed createTerminal reason: command-replay-click (explicit pill only).
    const terminal = vscode.window.createTerminal({ name, pty });
    this.openById.set(terminalId, {
      terminal,
      writeEmitter,
      closeEmitter,
      unsubscribe: unsub,
    });
    terminal.show(false);
  }

  // ── Shared Auggie: Log master feed ───────────────────────────────────────

  private ensureLogTerminal(): void {
    if (this.logTerminal) return;

    const writeEmitter = this.logWrite;
    const closeEmitter = this.logClose;
    const self = this;

    const pty: vscode.Pseudoterminal = {
      onDidWrite: writeEmitter.event,
      onDidClose: closeEmitter.event,
      open: () => {
        self.logOpened = true;
        const pending = self.logPending.splice(0);
        for (const chunk of pending) {
          writeEmitter.fire(chunk);
        }
      },
      close: () => {
        self.logOpened = false;
        self.logTerminal = undefined;
        // Keep emitters alive for the next lazy recreate.
      },
      handleInput: (data: string) => {
        if (data === '\x03') {
          self.onStopTurn?.();
        }
      },
    };

    // Allowed createTerminal reason: shared-log (lazy; at most one).
    this.logTerminal = vscode.window.createTerminal({ name: 'Auggie: Log', pty });
    // Do not steal focus — user opens Log from the terminal panel if desired.
  }

  private writeLog(text: string): void {
    if (!text) return;
    const normalized = normalizePtyText(text);
    this.ensureLogTerminal();
    if (!this.logOpened) {
      this.logPending.push(normalized);
      // Cap early buffer so a long idle session cannot grow unbounded.
      if (this.logPending.length > 400) {
        this.logPending.splice(0, this.logPending.length - 400);
      }
      return;
    }
    this.logWrite.fire(normalized);
  }

  private beginLogCommand(rec: CommandRecord): void {
    if (rec.logStarted) return;
    rec.logStarted = true;
    // Header is written atomically with body on exit (prevents mid-line interleave).
  }

  // ── ACP client terminal/* delegation ─────────────────────────────────────

  async createAcpTerminal(params: {
    command: string;
    args?: string[];
    cwd?: string;
    env?: Array<{ name: string; value: string }>;
    tabLabel?: string;
    tabId?: string;
  }): Promise<{ terminalId: string }> {
    const terminalId = `acp-term-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const commandLine = [params.command, ...(params.args ?? [])].join(' ');
    const rec: CommandRecord = {
      terminalId,
      command: commandLine,
      cwd: params.cwd,
      startedAt: Date.now(),
      status: 'running',
      tabId: params.tabId || this.ownerTabId,
      chunks: [],
      subscribers: new Set(),
      tabLabel: params.tabLabel || this.defaultTabLabel || undefined,
      logBody: [],
      stall: createStallTracker(commandLine),
    };
    this.records.set(terminalId, rec);
    this.rememberRecordTab(terminalId, params.tabId);
    this.beginLogCommand(rec);
    this.armStallTimer(rec);

    const env: NodeJS.ProcessEnv = { ...process.env };
    for (const entry of params.env ?? []) {
      env[entry.name] = entry.value;
    }

    // Default stdio is pipe (not 'ignore') so interactive prompts stay readable
    // on stdout/stderr for stall / TTY-failure detection. No node-pty.
    const child = spawn(params.command, params.args ?? [], {
      cwd: params.cwd,
      env,
      windowsHide: true,
      shell: false,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    rec.child = child;
    this.emitLifecycle({
      type: 'created',
      terminalId,
      command: commandLine,
      tabId: params.tabId || this.defaultTabId || undefined,
      tabLabel: rec.tabLabel,
      child,
    });
    this.emitActivity(rec, {});

    child.stdout.on('data', (d: Buffer) => this.appendOutput(terminalId, d.toString('utf8')));
    child.stderr.on('data', (d: Buffer) => this.appendOutput(terminalId, d.toString('utf8')));
    attachChildProcessLifecycle(child, (info) => {
      rec.child = undefined;
      if (info.error) {
        this.appendOutput(terminalId, `\n${info.error.message}\n`);
      }
      const failed = info.error || info.code !== 0;
      this.markStatus(terminalId, failed ? 'error' : 'done', info.code);
      this.emitLifecycle({
        type: 'exited',
        terminalId,
        command: rec.command,
        tabId: params.tabId || this.defaultTabId || undefined,
        tabLabel: rec.tabLabel,
        code: info.code,
        signal: info.signal,
        needsInteractiveTerminal: Boolean(rec.needsInteractiveTerminal),
      });
      this.emitActivity(rec, { ended: true });
    });

    // Never auto-show — shared Log receives the stream without stealing focus.
    return { terminalId };
  }

  /**
   * User-click recovery: kill a live stalled child (if any), then reuse/create
   * a shared `Auggie: Interactive` terminal, reveal it, and pre-fill the command
   * without auto-executing (sendText false).
   */
  openInteractiveForStall(terminalId: string): boolean {
    const rec = this.records.get(terminalId);
    if (!rec) return false;

    const wasRunning = Boolean(rec.child) || rec.status === 'running';
    if (wasRunning) {
      void this.killAcpTerminal(terminalId);
      rec.status = 'killed';
      rec.endedAt = rec.endedAt ?? Date.now();
      if (rec.logStarted && !rec.chunks.some((c) => c.includes('exit '))) {
        this.flushAtomicCommandLog(rec);
      }
    }
    if (rec.stall?.stalledOnInput) {
      rec.stall = clearStall(rec.stall);
    }
    rec.needsInteractiveTerminal = true;
    this.emitStall(rec);

    const terminal = this.ensureInteractiveTerminal(rec.cwd);
    terminal.show(false);
    if (rec.command) {
      terminal.sendText(rec.command, false);
    }
    return true;
  }

  private ensureInteractiveTerminal(cwd?: string): vscode.Terminal {
    const existing = this.interactiveTerminal;
    if (existing) {
      return existing;
    }
    const terminal = vscode.window.createTerminal({
      name: 'Auggie: Interactive',
      cwd,
    });
    this.interactiveTerminal = terminal;
    this.interactiveCloseSub?.dispose();
    this.interactiveCloseSub = vscode.window.onDidCloseTerminal((t) => {
      if (t === this.interactiveTerminal) {
        this.interactiveTerminal = undefined;
      }
    });
    return terminal;
  }

  recentOutput(limit = 6000): string {
    const text = [...this.records.values()].map((rec) => rec.chunks.join('')).filter(Boolean).join('\n');
    return text.length > limit ? text.slice(text.length - limit) : text;
  }

  lastFailedOutput(): string | undefined {
    const failed = [...this.records.values()].reverse().find((rec) => typeof rec.exitCode === 'number' && rec.exitCode !== 0);
    if (!failed) return undefined;
    const command = String((failed as { command?: string }).command || '').trim();
    const output = failed.chunks.join('').trim();
    const tail = output.length > 4000 ? output.slice(output.length - 4000) : output;
    return [command ? `Command: ${command}` : '', tail].filter(Boolean).join('\n');
  }

  isStalled(terminalId: string): boolean {
    return Boolean(this.records.get(terminalId)?.stall?.stalledOnInput);
  }

  needsInteractive(terminalId: string): boolean {
    return Boolean(this.records.get(terminalId)?.needsInteractiveTerminal);
  }

  async acpTerminalOutput(terminalId: string): Promise<{
    output: string;
    exitCode: number | null;
    truncated: boolean;
  }> {
    const rec = this.records.get(terminalId);
    return {
      output: rec ? rec.chunks.join('') : '',
      exitCode: rec?.exitCode ?? null,
      truncated: false,
    };
  }

  async waitAcpTerminal(terminalId: string): Promise<{ exitCode: number }> {
    const rec = this.records.get(terminalId);
    if (!rec?.child) {
      return { exitCode: rec?.exitCode ?? 0 };
    }
    return await new Promise((resolve) => {
      rec.child!.on('close', (code) => resolve({ exitCode: code ?? 0 }));
    });
  }

  async killAcpTerminal(terminalId: string): Promise<Record<string, never>> {
    const rec = this.records.get(terminalId);
    const child = rec?.child;
    if (child && !child.killed) {
      child.kill();
      if (rec) {
        rec.status = 'killed';
        rec.endedAt = Date.now();
      }
    }
    return {};
  }

  /**
   * ACP terminal/release: drop ChildProcess ref but keep CommandRecord so
   * historical commands remain clickable until the chat tab disposes.
   */
  async releaseAcpTerminal(terminalId: string): Promise<Record<string, never>> {
    await this.killAcpTerminal(terminalId);
    const rec = this.records.get(terminalId);
    if (rec) {
      rec.child = undefined;
      if (rec.status === 'running') {
        this.markStatus(terminalId, 'killed', rec.exitCode ?? 1);
      }
      this.emitLifecycle({
        type: 'released',
        terminalId,
        command: rec.command,
        tabId: this.defaultTabId || undefined,
        tabLabel: rec.tabLabel,
        needsInteractiveTerminal: Boolean(rec.needsInteractiveTerminal),
      });
    } else {
      this.emitLifecycle({
        type: 'released',
        terminalId,
        tabId: this.defaultTabId || undefined,
      });
    }
    return {};
  }

  /** Announce a tool bash command into the shared Log (no focus). */
  announceCommand(callId: string, command: string, tabLabel?: string, tabId?: string): void {
    this.ensureTask({
      callId,
      command,
      status: 'running',
      tabLabel: tabLabel || this.defaultTabLabel || undefined,
      tabId,
    });
    this.rememberRecordTab(callId, tabId);
    const rec = this.records.get(callId)!;
    if (!rec.stall && command) rec.stall = createStallTracker(command);
    this.beginLogCommand(rec);
    this.armStallTimer(rec);
    this.emitLifecycle({
      type: 'announced',
      terminalId: callId,
      callId,
      command,
      tabId: this.defaultTabId || undefined,
      tabLabel: rec.tabLabel,
    });
  }

  getRecord(terminalId: string): CommandRecord | undefined {
    return this.records.get(terminalId);
  }

  getMcpRecord(toolCallId: string): McpActivityRecord | undefined {
    return this.mcpRecords.get(toolCallId);
  }

  /** Focus (or lazily create) the shared Auggie: Log terminal. */
  showLogTerminal(preserveFocus = false): void {
    this.ensureLogTerminal();
    this.logTerminal?.show(preserveFocus);
  }

  /** Start / update an MCP activity in the shared Log + replay ledger. */
  beginMcpActivity(input: {
    toolCallId: string;
    server: string;
    toolName: string;
    rawInput?: unknown;
    tabLabel?: string;
  }): void {
    const id = input.toolCallId.trim();
    if (!id) return;
    let rec = this.mcpRecords.get(id);
    if (!rec) {
      rec = {
        kind: 'mcp',
        toolCallId: id,
        server: input.server || 'mcp',
        toolName: input.toolName || 'tool',
        rawInput: input.rawInput,
        startedAt: Date.now(),
        status: 'running',
        chunks: [],
        subscribers: new Set(),
        tabLabel: input.tabLabel || this.defaultTabLabel || undefined,
        logBody: [],
      };
      this.mcpRecords.set(id, rec);
    } else {
      if (input.server) rec.server = input.server;
      if (input.toolName) rec.toolName = input.toolName;
      if (input.rawInput != null) rec.rawInput = input.rawInput;
      if (input.tabLabel) rec.tabLabel = input.tabLabel;
    }
    if (!rec.logStarted) {
      rec.logStarted = true;
      // Defer shared Log write until complete for atomic blocks.
      const args = formatMcpPayload(rec.rawInput);
      if (args) {
        rec.chunks.push(args);
        rec.logBody.push(args);
        for (const sub of rec.subscribers) sub(args);
      }
    }
  }

  completeMcpActivity(input: {
    toolCallId: string;
    ok: boolean;
    rawOutput?: unknown;
    server?: string;
    toolName?: string;
    rawInput?: unknown;
  }): void {
    const id = input.toolCallId.trim();
    if (!id) return;
    this.beginMcpActivity({
      toolCallId: id,
      server: input.server || this.mcpRecords.get(id)?.server || 'mcp',
      toolName: input.toolName || this.mcpRecords.get(id)?.toolName || 'tool',
      rawInput: input.rawInput ?? this.mcpRecords.get(id)?.rawInput,
    });
    const rec = this.mcpRecords.get(id)!;
    if (rec.endedAt != null) return;
    if (input.rawOutput != null) {
      rec.rawOutput = input.rawOutput;
      const out = formatMcpPayload(input.rawOutput);
      if (out) {
        rec.chunks.push(out);
        rec.logBody.push(out);
        for (const sub of rec.subscribers) sub(out);
      }
    }
    rec.endedAt = Date.now();
    rec.status = input.ok ? 'exited' : 'exited';
    const footer = formatMcpFooter(input.ok, rec.startedAt, rec.endedAt);
    rec.chunks.push(footer);
    rec.logBody.push(footer);
    const header = formatMcpHeader(rec.server, rec.toolName, rec.startedAt, rec.tabLabel);
    this.writeLog(formatAtomicLogBlock([header, ...rec.logBody]));
    for (const sub of rec.subscribers) sub(footer);
  }

  openMcpLog(toolCallId: string): void {
    const id = toolCallId.trim();
    if (!id) return;
    const existing = this.openById.get(`mcp:${id}`);
    if (existing) {
      existing.terminal.show(false);
      return;
    }
    let rec = this.mcpRecords.get(id);
    if (!rec) {
      this.beginMcpActivity({
        toolCallId: id,
        server: 'mcp',
        toolName: 'tool',
      });
      rec = this.mcpRecords.get(id)!;
    }
    const writeEmitter = new vscode.EventEmitter<string>();
    const closeEmitter = new vscode.EventEmitter<void | number>();
    const name = `Auggie: MCP ${rec.server}/${rec.toolName}`.slice(0, 60);
    let unsub: (() => void) | undefined;
    const key = `mcp:${id}`;
    const pty: vscode.Pseudoterminal = {
      onDidWrite: writeEmitter.event,
      onDidClose: closeEmitter.event,
      open: () => {
        for (const chunk of rec!.chunks) writeEmitter.fire(chunk);
        if (rec!.status === 'running') {
          const live = (chunk: string) => writeEmitter.fire(chunk);
          rec!.subscribers.add(live);
          unsub = () => rec!.subscribers.delete(live);
          const open = this.openById.get(key);
          if (open) open.unsubscribe = unsub;
        }
      },
      close: () => {
        unsub?.();
        this.openById.delete(key);
        writeEmitter.dispose();
        closeEmitter.dispose();
      },
      handleInput: () => {
        // read-only replay
      },
    };
    // Allowed createTerminal reason: mcp-replay-click (explicit MCP pill only).
    const terminal = vscode.window.createTerminal({ name, pty });
    this.openById.set(key, { terminal, writeEmitter, closeEmitter, unsubscribe: unsub });
    terminal.show(false);
  }

  clearTurn(): void {
    // Keep finished buffers for click-after-the-fact.
  }

  dispose(): void {
    for (const id of [...this.stallTimers.keys()]) {
      this.clearStallTimer(id);
    }
    this.interactiveCloseSub?.dispose();
    this.interactiveCloseSub = undefined;
    this.interactiveTerminal = undefined;
    for (const rec of this.records.values()) {
      try {
        rec.child?.kill();
      } catch {
        // ignore
      }
      rec.child = undefined;
      rec.subscribers.clear();
    }
    this.records.clear();
    for (const rec of this.mcpRecords.values()) {
      rec.subscribers.clear();
    }
    this.mcpRecords.clear();
    for (const open of this.openById.values()) {
      try {
        open.terminal.dispose();
      } catch {
        // ignore
      }
      open.unsubscribe?.();
      open.writeEmitter.dispose();
      open.closeEmitter.dispose();
    }
    this.openById.clear();
    try {
      this.logTerminal?.dispose();
    } catch {
      // ignore
    }
    this.logTerminal = undefined;
    this.logPending = [];
    this.logOpened = false;
    this.logWrite.dispose();
    this.logClose.dispose();
    this.logWrite = new vscode.EventEmitter<string>();
    this.logClose = new vscode.EventEmitter<void | number>();
  }

  private emitActivity(
    rec: CommandRecord,
    extra: { chunk?: string; ended?: boolean },
  ): void {
    const activityTabId = this.tabForRecord(rec.terminalId, rec.tabId);
    if (!this.activityHandler || !activityTabId) return;
    this.activityHandler({
      callId: rec.terminalId,
      tabId: activityTabId,
      kind: 'shell',
      fullCommand: rec.command,
      cwd: rec.cwd,
      chunk: extra.chunk,
      ended: Boolean(extra.ended),
      needsInteractiveTerminal: Boolean(rec.needsInteractiveTerminal),
    });
  }
}

function mapStatus(status: string, exitCode?: number | null): CommandStatus {
  const s = String(status || '').toLowerCase();
  if (s === 'killed' || s === 'cancelled') return 'killed';
  if (s === 'done' || s === 'completed' || s === 'exited' || s === 'success') {
    return 'exited';
  }
  if (s === 'error' || s === 'failed') return 'exited';
  if (typeof exitCode === 'number') return 'exited';
  if (s === 'running' || s === 'pending_approval' || s === 'in_progress') return 'running';
  return 'running';
}

function terminalName(command: string | undefined, callId: string): string {
  const short = (command || 'shell').replace(/\s+/g, ' ').trim().slice(0, 40);
  return `Auggie: ${short || callId.slice(0, 8)}`;
}
