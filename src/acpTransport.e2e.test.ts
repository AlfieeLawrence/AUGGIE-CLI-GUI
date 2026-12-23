import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, it } from 'node:test';
import { AcpTransport } from './acpTransport';
import { ThreadStore } from './threadStore';

const mockAgent = path.resolve(__dirname, '..', 'scripts', 'mock-acp-agent.mjs');

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'auggie-acp-e2e-'));
}

function readLog(logPath: string): string {
  return fs.existsSync(logPath) ? fs.readFileSync(logPath, 'utf8') : '';
}

function spawnCount(log: string): number {
  return (log.match(/^spawn /gm) || []).length;
}

async function withTransport(
  mode: string,
  run: (ctx: {
    transport: AcpTransport;
    events: Array<{ type: string; detail?: unknown }>;
    logPath: string;
    sessionId: string | undefined;
  }) => Promise<void>,
): Promise<void> {
  const dir = tempDir();
  const logPath = path.join(dir, 'methods.log');
  const statePath = path.join(dir, 'state.json');
  // The SDK splits auggiePath on whitespace, so run the mock from the (space-free) temp dir.
  const agentPath = path.join(dir, 'mock-acp-agent.mjs');
  fs.copyFileSync(mockAgent, agentPath);
  fs.writeFileSync(logPath, '');
  fs.writeFileSync(statePath, JSON.stringify({ prompts: 0, crashes: 0 }));
  process.env.MOCK_ACP_MODE = mode;
  process.env.MOCK_ACP_LOG = logPath;
  process.env.MOCK_ACP_STATE = statePath;

  const transport = new AcpTransport();
  const events: Array<{ type: string; detail?: unknown }> = [];
  transport.setHandlers({
    onChunk: (_turnId, delta) => events.push({ type: 'chunk', detail: delta }),
    onStep: () => {},
    onPermission: () => {},
    onError: (message) => events.push({ type: 'error', detail: message }),
    onDisconnect: (info) => events.push({ type: 'disconnect', detail: info }),
    onReady: (sessionId) => events.push({ type: 'ready', detail: sessionId }),
  });

  try {
    await transport.start({
      workspaceRoot: dir,
      auggiePath: `node ${agentPath}`,
      model: 'claude-sonnet-4-5',
      allowIndexing: false,
    });
    await run({ transport, events, logPath, sessionId: transport.nativeSessionId });
  } finally {
    await transport.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe('ACP child-process recovery', () => {
  it('start stays alive and the first session/prompt completes without a reconnect respawn', async () => {
    await withTransport('ok', async ({ transport, events, logPath, sessionId }) => {
      assert.equal(transport.isAlive(), true);
      assert.ok(sessionId);
      await transport.sendTurn('turn-1', 'hello', { expectedSessionId: sessionId });
      const log = readLog(logPath);
      assert.equal(spawnCount(log), 1);
      assert.match(log, /recv session\/prompt/);
      assert.equal(events.some((event) => event.type === 'chunk' && event.detail === 'mock-ok'), true);
      assert.equal(transport.isAlive(), true);
      assert.equal(transport.isTurning, false);
    });
  });

  it('follow-up after the child exits respawns on the same session and completes', async () => {
    await withTransport('EXIT_AFTER_TURN', async ({ transport, logPath, sessionId }) => {
      await transport.sendTurn('turn-1', 'hello', { expectedSessionId: sessionId });
      const deadline = Date.now() + 2000;
      while (transport.isAlive() && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 30));
      }
      assert.equal(transport.isAlive(), false);
      await transport.sendTurn('turn-2', 'follow up', { expectedSessionId: sessionId });
      const log = readLog(logPath);
      assert.equal(spawnCount(log), 2);
      assert.equal((log.match(/recv session\/prompt/g) || []).length, 2);
      assert.match(log, /recv session\/resume|recv session\/load|recv session\/new/);
      assert.equal(transport.nativeSessionId, sessionId);
      assert.equal(transport.isAlive(), true);
    });
  });

  it('CRASH_ONCE retries once before output and then completes', async () => {
    await withTransport('CRASH_ONCE', async ({ transport, events, logPath, sessionId }) => {
      await transport.sendTurn('turn-1', 'CRASH_ONCE please', { expectedSessionId: sessionId });
      const log = readLog(logPath);
      assert.equal(spawnCount(log), 2);
      assert.equal((log.match(/recv session\/prompt/g) || []).length, 2);
      assert.equal(events.some((event) => event.type === 'chunk' && event.detail === 'mock-ok'), true);
      assert.equal(transport.isTurning, false);
      assert.equal(transport.isAlive(), true);
    });
  });

  it('CRASH_ALWAYS fails with exit code and stderr tail and returns to idle', async () => {
    await withTransport('CRASH_ALWAYS', async ({ transport, events, sessionId }) => {
      await transport.sendTurn('turn-1', 'CRASH_ALWAYS please', { expectedSessionId: sessionId });
      const error = events.find((event) => event.type === 'error');
      assert.ok(error, 'expected onError after repeated crash');
      assert.match(String(error?.detail), /exit code 17/);
      assert.match(String(error?.detail), /mock crash before output/);
      assert.equal(transport.isTurning, false);
    });
  });

  it('mid-turn crash cleans up running state', async () => {
    await withTransport('CRASH_MID', async ({ transport, events, sessionId }) => {
      await transport.sendTurn('turn-1', 'CRASH_MID please', { expectedSessionId: sessionId });
      assert.equal(events.some((event) => event.type === 'chunk' && event.detail === 'partial '), true);
      assert.equal(transport.isTurning, false);
      assert.equal(
        events.some((event) => event.type === 'disconnect' || event.type === 'error'),
        true,
      );
    });
  });
});

describe('open tab persistence', () => {
  it('persisting a second tab does not drop a previous empty open tab', () => {
    const mem = new Map<string, unknown>();
    const store = new ThreadStore({
      workspaceState: {
        get: (key: string, fallback: unknown) => (mem.has(key) ? mem.get(key) : fallback),
        update: async (key: string, value: unknown) => {
          mem.set(key, value);
        },
      },
    } as never);
    store.persist({ id: 'tab-a', title: 'New chat', updatedAt: '1', messages: [] });
    store.persist({ id: 'tab-b', title: 'New chat', updatedAt: '2', messages: [] });
    assert.equal(store.get('tab-a')?.id, 'tab-a');
    assert.equal(store.get('tab-b')?.id, 'tab-b');
  });
});
