import { spawn, type ChildProcessWithoutNullStreams } from 'child_process';
import * as vscode from 'vscode';
import {
  formatCommandHeader,
  formatExitFooter,
  formatMcpFooter,
  formatMcpHeader,
  formatMcpPayload,
} from './commandLogFormat';
import { normalizePtyText } from './ptyText';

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
}

export interface TaskTerminalMeta {
  callId: string;
  command?: string;
  status?: string;
  exitCode?: number | null;
  cwd?: string;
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

  private logTerminal: vscode.Terminal | undefined;
  private logWrite = new vscode.EventEmitter<string>();
  private logClose = new vscode.EventEmitter<void | number>();
  private logOpened = false;
  private logPending: string[] = [];

  setStopHandler(handler: () => void): void {
    this.onStopTurn = handler;
  }

  /** Feed buffered output from ACP tool_call_update (Auggie-internal bash). */
  ensureTask(meta: TaskTerminalMeta): void {
    const id = meta.callId;
    const existing = this.records.get(id);
    if (existing) {
      if (meta.command?.trim()) existing.command = meta.command.trim();
      if (meta.cwd) existing.cwd = meta.cwd;
      if (meta.status) {
        existing.status = mapStatus(meta.status, meta.exitCode);
      }
      if (meta.exitCode !== undefined) existing.exitCode = meta.exitCode;
      return;
    }
    this.records.set(id, {
      terminalId: id,
      command: meta.command?.trim() || '',
      cwd: meta.cwd,
      startedAt: Date.now(),
      status: mapStatus(meta.status || 'running', meta.exitCode),
      exitCode: meta.exitCode,
      chunks: [],
      subscribers: new Set(),
    });
  }

  appendOutput(callId: string, text: string): void {
    if (!text) return;
    this.ensureTask({ callId });
    const rec = this.records.get(callId)!;
    if (rec.command && !rec.logStarted) {
      this.beginLogCommand(rec);
    }
    const normalized = normalizePtyText(text);
    rec.chunks.push(normalized);
    this.emitChunk(rec, normalized);
  }

  markStatus(callId: string, status: string, exitCode?: number | null): void {
    this.ensureTask({ callId, status, exitCode });
    const rec = this.records.get(callId)!;
    const mapped = mapStatus(status, exitCode);
    rec.status = mapped;
    if (exitCode !== undefined) rec.exitCode = exitCode;
    if (mapped === 'exited' || mapped === 'killed') {
      if (rec.endedAt != null && rec.chunks.some((c) => c.includes('exit '))) {
        return;
      }
      rec.endedAt = Date.now();
      const code = exitCode ?? (mapped === 'killed' ? 1 : 0);
      const footer = formatExitFooter(code, rec.startedAt, rec.endedAt);
      rec.chunks.push(footer);
      this.emitChunk(rec, footer);
    }
  }

  private emitChunk(rec: CommandRecord, chunk: string): void {
    if (rec.logStarted) {
      this.writeLog(chunk);
    }
    for (const sub of rec.subscribers) {
      try {
        sub(chunk);
      } catch {
        // ignore subscriber errors
      }
    }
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
    this.writeLog(formatCommandHeader(rec.command, rec.startedAt));
  }

  // ── ACP client terminal/* delegation ─────────────────────────────────────

  async createAcpTerminal(params: {
    command: string;
    args?: string[];
    cwd?: string;
    env?: Array<{ name: string; value: string }>;
  }): Promise<{ terminalId: string }> {
    const terminalId = `acp-term-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const commandLine = [params.command, ...(params.args ?? [])].join(' ');
    const rec: CommandRecord = {
      terminalId,
      command: commandLine,
      cwd: params.cwd,
      startedAt: Date.now(),
      status: 'running',
      chunks: [],
      subscribers: new Set(),
    };
    this.records.set(terminalId, rec);
    this.beginLogCommand(rec);

    const env: NodeJS.ProcessEnv = { ...process.env };
    for (const entry of params.env ?? []) {
      env[entry.name] = entry.value;
    }

    const child = spawn(params.command, params.args ?? [], {
      cwd: params.cwd,
      env,
      windowsHide: true,
      shell: false,
    });
    rec.child = child;

    child.stdout.on('data', (d: Buffer) => this.appendOutput(terminalId, d.toString('utf8')));
    child.stderr.on('data', (d: Buffer) => this.appendOutput(terminalId, d.toString('utf8')));
    child.on('close', (code) => {
      rec.child = undefined;
      this.markStatus(terminalId, code === 0 ? 'done' : 'error', code);
    });
    child.on('error', (err) => {
      this.appendOutput(terminalId, `\n${err.message}\n`);
      rec.child = undefined;
      this.markStatus(terminalId, 'error', 1);
    });

    // Never auto-show — shared Log receives the stream without stealing focus.
    return { terminalId };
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
    }
    return {};
  }

  /** Announce a tool bash command into the shared Log (no focus). */
  announceCommand(callId: string, command: string): void {
    this.ensureTask({ callId, command, status: 'running' });
    const rec = this.records.get(callId)!;
    this.beginLogCommand(rec);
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
      };
      this.mcpRecords.set(id, rec);
    } else {
      if (input.server) rec.server = input.server;
      if (input.toolName) rec.toolName = input.toolName;
      if (input.rawInput != null) rec.rawInput = input.rawInput;
    }
    if (!rec.logStarted) {
      rec.logStarted = true;
      const header = formatMcpHeader(rec.server, rec.toolName, rec.startedAt);
      rec.chunks.push(header);
      this.writeLog(header);
      const args = formatMcpPayload(rec.rawInput);
      if (args) {
        rec.chunks.push(args);
        this.writeLog(args);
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
        this.writeLog(out);
        for (const sub of rec.subscribers) sub(out);
      }
    }
    rec.endedAt = Date.now();
    rec.status = input.ok ? 'exited' : 'exited';
    const footer = formatMcpFooter(input.ok, rec.startedAt, rec.endedAt);
    rec.chunks.push(footer);
    this.writeLog(footer);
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
