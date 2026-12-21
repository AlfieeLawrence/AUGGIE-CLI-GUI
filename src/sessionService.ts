import * as os from 'os';
import * as path from 'path';
import { parseCliJson, runAuggie } from './cli';
import { resolveMcpServerOrigins } from './mcpGuardrails';
import type { McpServerStatus, SessionSummary } from './types';

export interface SessionStats {
  sessionId: string;
  title?: string | null;
  messageCount?: number;
  toolCount?: number;
  creditsUsed?: number | null;
  parentCreditsUsed?: number | null;
  subAgentCreditsUsed?: number | null;
  contextUsed?: number | null;
  contextSize?: number | null;
  contextPct?: number | null;
  cost?: string | null;
  raw: Record<string, unknown>;
}

export class SessionService {
  constructor(
    private readonly workspaceRoot: string,
    private readonly auggiePath: string = 'auggie',
  ) {}

  async listSessions(limit = 30): Promise<SessionSummary[]> {
    const result = await runAuggie(['session', 'list', '--json', '-n', String(limit)], {
      cwd: this.workspaceRoot,
      auggiePath: this.auggiePath,
      timeoutMs: 20_000,
    });
    if (result.code !== 0) {
      throw new Error(result.stderr.trim() || 'auggie session list failed');
    }
    const parsedResult = parseCliJson(result.stdout || '[]');
    if (!parsedResult.ok) throw new Error(parsedResult.error);
    const parsed = parsedResult.value;
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed.map((entry) => {
      const row = entry as Record<string, unknown>;
      const id = String(row.sessionId ?? row.id ?? '');
      const title =
        String(row.title ?? row.name ?? row.firstMessage ?? '').trim() ||
        `Session ${id.slice(0, 8)}`;
      const updatedAt = String(row.modified ?? row.updatedAt ?? row.created ?? new Date().toISOString());
      return { id, title, updatedAt };
    }).filter((s) => s.id);
  }

  async sessionStats(sessionId?: string): Promise<SessionStats | null> {
    const args = ['session', 'stats', '--json'];
    if (sessionId?.trim()) {
      args.splice(2, 0, sessionId.trim());
    }
    const result = await runAuggie(args, {
      cwd: this.workspaceRoot,
      auggiePath: this.auggiePath,
      timeoutMs: 20_000,
    });
    if (result.code !== 0) {
      throw new Error(result.stderr.trim() || 'auggie session stats failed');
    }
    const text = result.stdout.trim();
    if (!text) {
      return null;
    }
    const parsedStats = parseCliJson(text);
    if (!parsedStats.ok) throw new Error(parsedStats.error);
    const raw = parsedStats.value as Record<string, unknown>;
    const credits =
      typeof raw.creditsUsed === 'number'
        ? raw.creditsUsed
        : typeof raw.credits === 'number'
          ? raw.credits
          : null;
    const contextUsed = numberOrNull(
      raw.contextUsed ?? raw.used ?? (raw.contextUsage as { used?: unknown } | undefined)?.used,
    );
    const contextSize = numberOrNull(
      raw.contextSize ??
        raw.size ??
        raw.contextWindow ??
        (raw.contextUsage as { size?: unknown; contextWindow?: unknown } | undefined)?.size ??
        (raw.contextUsage as { contextWindow?: unknown } | undefined)?.contextWindow,
    );
    const contextPct =
      contextUsed != null && contextSize && contextSize > 0
        ? Math.round((contextUsed / contextSize) * 1000) / 10
        : numberOrNull(raw.contextPct ?? raw.contextPercent);

    return {
      sessionId: String(raw.sessionId ?? sessionId ?? ''),
      title: (raw.title as string | null | undefined) ?? null,
      messageCount: numberOrNull(raw.messageCount) ?? undefined,
      toolCount: numberOrNull(raw.toolCount) ?? undefined,
      creditsUsed: credits,
      parentCreditsUsed: numberOrNull(raw.parentCreditsUsed),
      subAgentCreditsUsed: numberOrNull(raw.subAgentCreditsUsed),
      contextUsed,
      contextSize,
      contextPct,
      cost: credits != null ? `${credits} cr` : typeof raw.cost === 'string' ? raw.cost : null,
      raw,
    };
  }

  /**
   * Read-only MCP status from `auggie mcp list`.
   * Empty list means unconfigured — never treat as "healthy".
   */
  async listMcpServers(timeoutMs = 20_000): Promise<McpServerStatus[]> {
    const result = await runAuggie(['mcp', 'list'], {
      cwd: this.workspaceRoot,
      auggiePath: this.auggiePath,
      timeoutMs,
    });
    const combined = `${result.stdout}\n${result.stderr}`.trim();
    if (/no mcp servers configured/i.test(combined)) {
      return [];
    }
    if (result.code !== 0 && !result.stdout.trim()) {
      throw new Error(result.stderr.trim() || 'auggie mcp list failed');
    }

    const origins = resolveMcpServerOrigins(this.workspaceRoot);
    const withOrigin = (name: string, status: string): McpServerStatus => ({
      name,
      status,
      origin: origins.get(name),
    });

    // Prefer JSON if the CLI ever emits it; otherwise parse the text table.
    // Never surface headers/env from settings — names + status + origin only.
    const trimmed = result.stdout.trim();
    if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        if (Array.isArray(parsed)) {
          return parsed.map((entry) => {
            const row = entry as Record<string, unknown>;
            return withOrigin(
              String(row.name ?? row.id ?? 'server'),
              String(row.status ?? row.state ?? 'configured'),
            );
          });
        }
        if (parsed && typeof parsed === 'object' && Array.isArray((parsed as { servers?: unknown }).servers)) {
          return ((parsed as { servers: unknown[] }).servers).map((entry) => {
            const row = entry as Record<string, unknown>;
            return withOrigin(
              String(row.name ?? row.id ?? 'server'),
              String(row.status ?? row.state ?? 'configured'),
            );
          });
        }
      } catch {
        // fall through to text parse
      }
    }

    const servers: McpServerStatus[] = [];
    for (const line of trimmed.split(/\r?\n/)) {
      const text = line.trim();
      if (!text || /^(name|mcp|server)/i.test(text) || /^[-═]+$/.test(text)) {
        continue;
      }
      // Common shapes: "name  status" or "- name (status)"
      const bullet = text.match(/^[-*]\s+(\S+)\s*(?:\(([^)]+)\))?/);
      if (bullet) {
        servers.push(withOrigin(bullet[1], bullet[2] || 'configured'));
        continue;
      }
      const cols = text.split(/\s{2,}|\t+/).map((c) => c.trim()).filter(Boolean);
      if (cols.length >= 1) {
        servers.push(withOrigin(cols[0].replace(/:$/, ''), cols[1] || 'configured'));
      }
    }

    // Include origin-only entries that CLI didn't list (still no secrets).
    for (const [name, origin] of origins) {
      if (!servers.some((s) => s.name === name)) {
        servers.push({ name, status: 'configured', origin });
      }
    }
    return servers;
  }

  /** Path to Auggie's user settings (MCP + preferences). */
  mcpConfigPath(): string {
    return path.join(os.homedir(), '.augment', 'settings.json');
  }
}

function numberOrNull(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === 'string' && value.trim() && Number.isFinite(Number(value))) {
    return Number(value);
  }
  return null;
}
