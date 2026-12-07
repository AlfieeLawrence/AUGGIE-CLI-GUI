import assert from 'node:assert/strict';
import test from 'node:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  branchToThreadMessages,
  jsonlStatDrifted,
  loadSessionTranscript,
  parseJsonlEntries,
  selectActiveBranch,
} from './sessionHistory';
import { clearHandedOffTab, setHandedOffTab } from './terminalHandoff';
import { clearSessionTelemetryCaches } from './sessionTelemetry';

function line(obj: Record<string, unknown>): string {
  return JSON.stringify(obj);
}

test('selectActiveBranch walks parentId from latest leaf and excludes stale branches', () => {
  // Tree:
  //   root(model) → userA → asstA → userB → asstB (abandoned)
  //                       ↘ userC → asstC (active leaf — appended last)
  const jsonl = [
    line({ type: 'session', version: 3, id: 'sess-1' }),
    line({ type: 'model_change', id: 'm1', parentId: null }),
    line({
      type: 'message',
      id: 'u1',
      parentId: 'm1',
      message: { role: 'user', content: [{ type: 'text', text: 'hello from GUI' }] },
    }),
    line({
      type: 'message',
      id: 'a1',
      parentId: 'u1',
      message: {
        role: 'assistant',
        model: 'claude-haiku-5-5',
        content: [{ type: 'text', text: 'hi' }],
      },
    }),
    // Abandoned branch
    line({
      type: 'message',
      id: 'u-stale',
      parentId: 'a1',
      message: { role: 'user', content: [{ type: 'text', text: 'stale branch' }] },
    }),
    line({
      type: 'message',
      id: 'a-stale',
      parentId: 'u-stale',
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: 'should not appear' }],
      },
    }),
    // Active CLI branch forked from a1 (same parent as stale) — appended later
    line({
      type: 'message',
      id: 'u-cli',
      parentId: 'a1',
      message: { role: 'user', content: [{ type: 'text', text: 'from CLI TUI' }] },
    }),
    line({
      type: 'message',
      id: 'a-cli',
      parentId: 'u-cli',
      timestamp: '2026-12-07T12:00:00.000Z',
      message: {
        role: 'assistant',
        model: 'claude-opus-5-5',
        content: [
          { type: 'text', text: 'CLI reply' },
          {
            type: 'toolCall',
            id: 'tc1',
            name: 'bash',
            input: { command: 'echo hi' },
          },
        ],
      },
    }),
    line({
      type: 'message',
      id: 'tr1',
      parentId: 'a-cli',
      message: {
        role: 'toolResult',
        toolCallId: 'tc1',
        content: [{ type: 'text', text: 'hi' }],
      },
    }),
  ].join('\n');

  const entries = parseJsonlEntries(jsonl);
  const { leafId, branch } = selectActiveBranch(entries);
  assert.equal(leafId, 'tr1');
  const ids = branch.map((e) => e.id);
  assert.ok(ids.includes('u-cli'));
  assert.ok(ids.includes('a-cli'));
  assert.ok(!ids.includes('u-stale'));
  assert.ok(!ids.includes('a-stale'));

  const messages = branchToThreadMessages(branch);
  assert.equal(messages.length, 4); // u1, a1, u-cli, a-cli (toolResult folded)
  assert.equal(messages[0]?.role, 'user');
  assert.equal(messages[0]?.text, 'hello from GUI');
  assert.equal(messages[2]?.text, 'from CLI TUI');
  assert.equal(messages[3]?.role, 'assistant');
  assert.equal(messages[3]?.text, 'CLI reply');
  assert.equal(messages[3]?.model, 'claude-opus-5-5');
  assert.ok(messages[3]?.steps?.some((s) => s.callId === 'tc1' && s.status === 'done'));
  assert.ok(!messages.some((m) => m.text.includes('stale') || m.text.includes('should not')));
});

test('loadSessionTranscript reads sessions-v2/--workspace--/<uuid>.jsonl active chain', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'auggie-hist-'));
  const prev = process.env.AUGMENT_CACHE_DIR;
  process.env.AUGMENT_CACHE_DIR = root;
  try {
    clearSessionTelemetryCaches();
    const uuid = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
    const nest = path.join(root, 'sessions-v2', '--workspace--');
    fs.mkdirSync(nest, { recursive: true });
    const jsonl = path.join(nest, `${uuid}.jsonl`);
    fs.writeFileSync(
      jsonl,
      [
        line({ type: 'session', version: 3, id: uuid }),
        line({ type: 'model_change', id: 'm1', parentId: null }),
        line({
          type: 'message',
          id: 'u1',
          parentId: 'm1',
          message: { role: 'user', content: [{ type: 'text', text: 'ping' }] },
        }),
        line({
          type: 'message',
          id: 'a1',
          parentId: 'u1',
          message: {
            role: 'assistant',
            model: 'claude-haiku-5-5',
            content: [{ type: 'text', text: 'pong' }],
          },
        }),
      ].join('\n'),
    );

    const parsed = loadSessionTranscript(uuid);
    assert.ok(parsed);
    assert.equal(parsed!.jsonlPath, jsonl);
    assert.equal(parsed!.leafId, 'a1');
    assert.equal(parsed!.messages.length, 2);
    assert.equal(parsed!.messages[1]?.text, 'pong');
    assert.ok(parsed!.stat.size > 0);
    assert.ok(parsed!.stat.mtimeMs > 0);
  } finally {
    if (prev === undefined) delete process.env.AUGMENT_CACHE_DIR;
    else process.env.AUGMENT_CACHE_DIR = prev;
    fs.rmSync(root, { recursive: true, force: true });
    clearSessionTelemetryCaches();
  }
});

test('jsonlStatDrifted detects external append; Refresh clears only that tab banner', () => {
  assert.equal(jsonlStatDrifted(undefined, { mtimeMs: 1, size: 10 }), true);
  assert.equal(jsonlStatDrifted({ mtimeMs: 1, size: 10 }, { mtimeMs: 1, size: 10 }), false);
  assert.equal(jsonlStatDrifted({ mtimeMs: 1, size: 10 }, { mtimeMs: 2, size: 10 }), true);
  assert.equal(jsonlStatDrifted({ mtimeMs: 1, size: 10 }, { mtimeMs: 1, size: 99 }), true);

  // Simulate Refresh Session clearing only the handed-off tab banner.
  let handed = setHandedOffTab({}, 'tab-a', {
    terminalName: 'Auggie — A',
    openedAt: 1,
    jsonlStat: { mtimeMs: 1, size: 10 },
  });
  handed = setHandedOffTab(handed, 'tab-b', {
    terminalName: 'Auggie — B',
    openedAt: 2,
  });
  // External append → drift on tab-a
  const drifted = jsonlStatDrifted(handed['tab-a']?.jsonlStat, { mtimeMs: 5, size: 500 });
  assert.equal(drifted, true);
  handed = clearHandedOffTab(handed, 'tab-a');
  assert.equal(handed['tab-a'], undefined);
  assert.ok(handed['tab-b']);
});

test('pre-send drift: external append changes mtime/size before session/prompt', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'auggie-drift-'));
  const prev = process.env.AUGMENT_CACHE_DIR;
  process.env.AUGMENT_CACHE_DIR = root;
  try {
    clearSessionTelemetryCaches();
    const uuid = 'cccccccc-cccc-cccc-cccc-cccccccccccc';
    const nest = path.join(root, 'sessions-v2', '--ws--');
    fs.mkdirSync(nest, { recursive: true });
    const jsonl = path.join(nest, `${uuid}.jsonl`);
    const base = [
      line({ type: 'session', version: 3, id: uuid }),
      line({ type: 'model_change', id: 'm1', parentId: null }),
      line({
        type: 'message',
        id: 'u1',
        parentId: 'm1',
        message: { role: 'user', content: [{ type: 'text', text: 'gui' }] },
      }),
      line({
        type: 'message',
        id: 'a1',
        parentId: 'u1',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'ok' }],
        },
      }),
    ].join('\n');
    fs.writeFileSync(jsonl, base);
    const before = loadSessionTranscript(uuid)!;
    assert.equal(before.messages.length, 2);

    // CLI appends a new turn (new leaf).
    const appended =
      base +
      '\n' +
      [
        line({
          type: 'message',
          id: 'u2',
          parentId: 'a1',
          message: { role: 'user', content: [{ type: 'text', text: 'cli turn' }] },
        }),
        line({
          type: 'message',
          id: 'a2',
          parentId: 'u2',
          message: {
            role: 'assistant',
            content: [{ type: 'text', text: 'cli answer' }],
          },
        }),
      ].join('\n');
    // Ensure mtime/size change on Windows.
    const oldStat = before.stat;
    fs.writeFileSync(jsonl, appended);
    const st = fs.statSync(jsonl);
    // Touch if needed
    if (st.mtimeMs === oldStat.mtimeMs && st.size === oldStat.size) {
      const now = Date.now() / 1000 + 2;
      fs.utimesSync(jsonl, now, now);
    }

    assert.equal(
      jsonlStatDrifted(oldStat, { mtimeMs: fs.statSync(jsonl).mtimeMs, size: fs.statSync(jsonl).size }),
      true,
    );

    const after = loadSessionTranscript(uuid)!;
    assert.equal(after.leafId, 'a2');
    assert.equal(after.messages.length, 4);
    assert.equal(after.messages[2]?.text, 'cli turn');
    assert.equal(after.messages[3]?.text, 'cli answer');
    // Auto-sync before prompt would replace tab.messages with `after.messages`
    // and recycle ACP — covered here as the pure disk→messages contract.
  } finally {
    if (prev === undefined) delete process.env.AUGMENT_CACHE_DIR;
    else process.env.AUGMENT_CACHE_DIR = prev;
    fs.rmSync(root, { recursive: true, force: true });
    clearSessionTelemetryCaches();
  }
});
