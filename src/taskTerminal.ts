import { spawn, type ChildProcessWithoutNullStreams } from 'child_process';
import * as vscode from 'vscode';
import { normalizePtyText } from './ptyText';

export interface TaskTerminalMeta {
  callId: string;
  command?: string;
  status?: string;
  exitCode?: number | null;
}

interface TaskBuffer {
  meta: TaskTerminalMeta;
  chunks: string[];
  emitter: vscode.EventEmitter<string>;
  closed: boolean;
}

interface OpenTerminal {
  terminal: vscode.Terminal;
  writeEmitter: vscode.EventEmitter<string>;
  closeEmitter: vscode.EventEmitter<void | number>;
  subscription: vscode.Disposable;
}

/**
 * Mirrors shell/bash tool output into a VS Code Pseudoterminal on click.
 * Also implements ACP client terminal/* when the agent delegates execution.
 */
export class TaskTerminalService {
  private readonly buffers = new Map<string, TaskBuffer>();
  private readonly openByCallId = new Map<string, OpenTerminal>();
  private readonly acpChildren = new Map<string, ChildProcessWithoutNullStreams>();
  private onStopTurn: (() => void) | undefined;

  setStopHandler(handler: () => void): void {
    this.onStopTurn = handler;
  }

  /** Feed buffered output from ACP tool_call_update (Auggie-internal bash). */
  ensureTask(meta: TaskTerminalMeta): void {
    const existing = this.buffers.get(meta.callId);
    if (existing) {
      existing.meta = { ...existing.meta, ...meta };
      return;
    }
    this.buffers.set(meta.callId, {
      meta: { ...meta },
      chunks: [],
      emitter: new vscode.EventEmitter<string>(),
      closed: false,
    });
  }

  appendOutput(callId: string, text: string): void {
    if (!text) {
      return;
    }
    this.ensureTask({ callId });
    const buf = this.buffers.get(callId)!;
    const normalized = normalizePtyText(text);
    buf.chunks.push(normalized);
    buf.emitter.fire(normalized);
  }

  markStatus(callId: string, status: string, exitCode?: number | null): void {
    this.ensureTask({ callId, status, exitCode });
    const buf = this.buffers.get(callId)!;
    buf.meta.status = status;
    if (exitCode !== undefined) {
      buf.meta.exitCode = exitCode;
    }
    if (status === 'done' || status === 'error') {
      buf.closed = true;
      const code = exitCode ?? (status === 'error' ? 1 : 0);
      const footer = normalizePtyText(`\n[exit ${code}]\n`);
      buf.chunks.push(footer);
      buf.emitter.fire(footer);
    }
  }

  /** Open or focus the Pseudoterminal for a tool callId. */
  open(callId: string): void {
    const existing = this.openByCallId.get(callId);
    if (existing) {
      existing.terminal.show(true);
      return;
    }

    this.ensureTask({ callId });
    const buf = this.buffers.get(callId)!;
    const writeEmitter = new vscode.EventEmitter<string>();
    const closeEmitter = new vscode.EventEmitter<void | number>();
    const name = terminalName(buf.meta.command, callId);

    const pty: vscode.Pseudoterminal = {
      onDidWrite: writeEmitter.event,
      onDidClose: closeEmitter.event,
      open: () => {
        const header = normalizePtyText(
          `$ ${buf.meta.command || '(shell)'}\n` +
            (buf.meta.status ? `[status: ${buf.meta.status}]\n` : '') +
            `\n`,
        );
        writeEmitter.fire(header);
        for (const chunk of buf.chunks) {
          writeEmitter.fire(chunk);
        }
      },
      close: () => {
        subscription.dispose();
        this.openByCallId.delete(callId);
        writeEmitter.dispose();
        closeEmitter.dispose();
      },
      handleInput: (data: string) => {
        // Ctrl+C → stop the active ACP turn (does not re-run the command).
        if (data === '\x03') {
          writeEmitter.fire(normalizePtyText('^C\n'));
          this.onStopTurn?.();
        }
      },
    };

    const subscription = buf.emitter.event((chunk) => writeEmitter.fire(chunk));
    const terminal = vscode.window.createTerminal({ name, pty });
    this.openByCallId.set(callId, { terminal, writeEmitter, closeEmitter, subscription });
    terminal.show(true);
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
    this.ensureTask({ callId: terminalId, command: commandLine, status: 'running' });
    this.appendOutput(terminalId, '');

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
    this.acpChildren.set(terminalId, child);

    child.stdout.on('data', (d: Buffer) => this.appendOutput(terminalId, d.toString('utf8')));
    child.stderr.on('data', (d: Buffer) => this.appendOutput(terminalId, d.toString('utf8')));
    child.on('close', (code) => {
      this.markStatus(terminalId, code === 0 ? 'done' : 'error', code);
      this.acpChildren.delete(terminalId);
    });
    child.on('error', (err) => {
      this.appendOutput(terminalId, `\n${err.message}\n`);
      this.markStatus(terminalId, 'error', 1);
      this.acpChildren.delete(terminalId);
    });

    // Auto-open so the user sees live output when ACP delegates.
    this.open(terminalId);
    return { terminalId };
  }

  async acpTerminalOutput(terminalId: string): Promise<{
    output: string;
    exitCode: number | null;
    truncated: boolean;
  }> {
    const buf = this.buffers.get(terminalId);
    return {
      output: buf ? buf.chunks.join('') : '',
      exitCode: buf?.meta.exitCode ?? null,
      truncated: false,
    };
  }

  async waitAcpTerminal(terminalId: string): Promise<{ exitCode: number }> {
    const child = this.acpChildren.get(terminalId);
    if (!child) {
      const code = this.buffers.get(terminalId)?.meta.exitCode ?? 0;
      return { exitCode: code ?? 0 };
    }
    return await new Promise((resolve) => {
      child.on('close', (code) => resolve({ exitCode: code ?? 0 }));
    });
  }

  async killAcpTerminal(terminalId: string): Promise<Record<string, never>> {
    const child = this.acpChildren.get(terminalId);
    if (child && !child.killed) {
      child.kill();
    }
    return {};
  }

  async releaseAcpTerminal(terminalId: string): Promise<Record<string, never>> {
    await this.killAcpTerminal(terminalId);
    this.acpChildren.delete(terminalId);
    return {};
  }

  clearTurn(): void {
    // Keep finished buffers for click-after-the-fact; drop only running flags.
  }

  dispose(): void {
    for (const child of this.acpChildren.values()) {
      try {
        child.kill();
      } catch {
        // ignore
      }
    }
    this.acpChildren.clear();
    for (const open of this.openByCallId.values()) {
      try {
        open.terminal.dispose();
      } catch {
        // ignore
      }
      open.subscription.dispose();
      open.writeEmitter.dispose();
      open.closeEmitter.dispose();
    }
    this.openByCallId.clear();
    for (const buf of this.buffers.values()) {
      buf.emitter.dispose();
    }
    this.buffers.clear();
  }
}

function terminalName(command: string | undefined, callId: string): string {
  const short = (command || 'shell').replace(/\s+/g, ' ').trim().slice(0, 40);
  return `Auggie: ${short || callId.slice(0, 8)}`;
}
