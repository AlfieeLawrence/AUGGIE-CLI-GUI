import assert from 'node:assert/strict';
import test from 'node:test';
import {
  emptyChangedFiles,
  keepChangedFiles,
  listChangedFiles,
  overlappingChangedPaths,
  planRestartAllAuggie,
  recordAttributedEdit,
  refreshTrackedPathsOnly,
  shellTouchedPaths,
  stateAfterRestart,
  undoTargetPaths,
  type CliRestartTab,
} from './changeMonitor';
import { terminateWithGrace } from './cli';
import {
  buildMcpInventory,
  collectConfigTomlRefs,
  formatMcpRestartNotice,
  formatMcpServerLine,
  inventoryMentions,
} from './mcpInventory';
import { isLocalSlashAction, parseLeadingSlashCommand, routeLocalSlash } from './slashCommands';

test('tab 2 stays empty when tab 1 edits, on create and on switch', () => {
  let tab1 = emptyChangedFiles();
  const tab2 = emptyChangedFiles();
  tab1 = recordAttributedEdit(tab1, {
    path: 'src/a.ts',
    status: 'modified',
    before: 'old\n',
    after: 'new\n',
  });
  tab1 = recordAttributedEdit(tab1, {
    path: 'src/b.ts',
    status: 'added',
    before: null,
    after: 'created\n',
  });
  assert.equal(listChangedFiles(tab1).length, 2);
  // Opening or switching to tab 2 hydrates only tab 2's monitor.
  assert.deepEqual(listChangedFiles(tab2), []);
  assert.equal(tab2.size, 0);
});

test('git status and watcher refreshes do not seed an idle tab', () => {
  const idle = emptyChangedFiles();
  const afterGit = refreshTrackedPathsOnly(idle, [
    { path: 'src/a.ts', after: 'from-git\n' },
    { path: 'src/b.ts', after: 'from-watcher\n' },
  ]);
  assert.equal(afterGit.size, 0);

  let active = recordAttributedEdit(emptyChangedFiles(), {
    path: 'src/a.ts',
    status: 'modified',
    before: 'old\n',
    after: 'mid\n',
  });
  active = refreshTrackedPathsOnly(active, [
    { path: 'src/a.ts', after: 'newer\n' },
    { path: 'src/unrelated.ts', after: 'nope\n' },
  ]);
  assert.deepEqual(
    [...active.keys()],
    ['src/a.ts'],
  );
  assert.equal(active.get('src/a.ts')?.after, 'newer\n');
  assert.ok((active.get('src/a.ts')?.additions ?? 0) >= 1);
});

test('Keep All and Undo All only touch the active tab', () => {
  let tab1 = recordAttributedEdit(emptyChangedFiles(), {
    path: 'src/a.ts',
    status: 'modified',
    before: 'a\n',
    after: 'b\n',
  });
  const tab2 = recordAttributedEdit(emptyChangedFiles(), {
    path: 'src/b.ts',
    status: 'modified',
    before: 'c\n',
    after: 'd\n',
  });
  const kept = keepChangedFiles(tab1);
  assert.equal(kept.size, 0);
  assert.equal(tab2.size, 1);
  assert.deepEqual(undoTargetPaths(tab2), ['src/b.ts']);
  assert.deepEqual(undoTargetPaths(tab2, ['src/a.ts']), []);
  tab1 = recordAttributedEdit(emptyChangedFiles(), {
    path: 'src/a.ts',
    status: 'modified',
    before: 'a\n',
    after: 'b\n',
  });
  assert.deepEqual(undoTargetPaths(tab1, ['src/a.ts', 'src/b.ts']), ['src/a.ts']);
});

test('shared path warns before revert and does not drop the other tab', () => {
  const tabs = [
    { tabId: 't1', title: 'One', paths: ['src/a.ts'] },
    { tabId: 't2', title: 'Two', paths: ['src/a.ts', 'src/c.ts'] },
  ];
  const overlaps = overlappingChangedPaths(tabs, 't1', ['src/a.ts']);
  assert.equal(overlaps.length, 1);
  assert.equal(overlaps[0]?.title, 'Two');
  assert.deepEqual(overlaps[0]?.paths, ['src/a.ts']);
  let t2 = recordAttributedEdit(emptyChangedFiles(), {
    path: 'src/a.ts',
    status: 'modified',
    before: 'two-before\n',
    after: 'two-after\n',
  });
  const t1Kept = keepChangedFiles(
    recordAttributedEdit(emptyChangedFiles(), {
      path: 'src/a.ts',
      status: 'modified',
      before: 'one-before\n',
      after: 'one-after\n',
    }),
  );
  assert.equal(t1Kept.has('src/a.ts'), false);
  assert.equal(t2.get('src/a.ts')?.before, 'two-before\n');
  t2 = keepChangedFiles(t2, ['src/a.ts']);
  assert.equal(t2.size, 0);
});

test('restart plan kills every live child, respawns active, hibernates background', () => {
  const tabs: CliRestartTab[] = [
    {
      tabId: 'active',
      active: true,
      hasTransport: true,
      everSpawned: true,
      sessionId: 'sess-a',
      permissionMode: 'assisted',
      pendingQueue: [{ id: 'q', text: 'later' }],
      changedFilePaths: ['src/a.ts'],
      explicitlyAllowedPaths: ['/tmp/note.txt'],
      filesChangedExpanded: true,
      hibernated: false,
    },
    {
      tabId: 'back',
      active: false,
      hasTransport: true,
      everSpawned: true,
      sessionId: 'sess-b',
      permissionMode: 'strict',
      pendingQueue: [],
      changedFilePaths: ['src/b.ts'],
      explicitlyAllowedPaths: ['/tmp/other.txt'],
      filesChangedExpanded: false,
      hibernated: false,
    },
  ];
  const plan = planRestartAllAuggie(tabs);
  assert.deepEqual(plan.terminateTabIds.sort(), ['active', 'back']);
  assert.equal(plan.respawnTabId, 'active');
  assert.deepEqual(plan.hibernateTabIds, ['back']);
  const active = stateAfterRestart(tabs[0]!, plan);
  const back = stateAfterRestart(tabs[1]!, plan);
  assert.equal(active.hibernated, false);
  assert.equal(active.hasTransport, true);
  assert.equal(active.sessionId, 'sess-a');
  assert.equal(active.permissionMode, 'assisted');
  assert.equal(active.pendingQueue.length, 1);
  assert.deepEqual(active.changedFilePaths, ['src/a.ts']);
  assert.deepEqual(active.explicitlyAllowedPaths, ['/tmp/note.txt']);
  assert.equal(back.hibernated, true);
  assert.equal(back.hasTransport, false);
  assert.equal(back.sessionId, 'sess-b');
  assert.deepEqual(back.changedFilePaths, ['src/b.ts']);
  assert.equal(back.filesChangedExpanded, false);
});

test('terminateWithGrace SIGTERMs then SIGKILLs only if still alive after the grace', async () => {
  const signals: string[] = [];
  const exited = await terminateWithGrace({
    pid: 42,
    graceMs: 1000,
    isAlive: () => false,
    term: () => signals.push('term'),
    kill: () => signals.push('kill'),
    sleep: async () => undefined,
    now: () => 0,
  });
  assert.equal(exited, 'exited');
  assert.deepEqual(signals, ['term']);

  let clock = 0;
  const killed = await terminateWithGrace({
    pid: 7,
    graceMs: 2000,
    isAlive: () => true,
    term: () => signals.push('term2'),
    kill: () => signals.push('kill2'),
    sleep: async () => {
      clock += 2000;
    },
    now: () => clock,
  });
  assert.equal(killed, 'killed');
  assert.deepEqual(signals, ['term', 'term2', 'kill2']);
});

test('/restart-mcp, /restart-auggie, and /mcp are intercepted before session/prompt', () => {
  for (const raw of ['/restart-mcp', '/restart-auggie', '/mcp']) {
    const parsed = parseLeadingSlashCommand(raw);
    assert.ok(parsed);
    assert.equal(isLocalSlashAction(parsed!.name), true);
    const action = routeLocalSlash(parsed!.name);
    assert.ok(action === 'restart-mcp' || action === 'mcp');
  }
  assert.equal(routeLocalSlash('restart-auggie'), 'restart-mcp');
  assert.equal(routeLocalSlash('mcp'), 'mcp');
  const passthrough = parseLeadingSlashCommand('/compact');
  assert.equal(isLocalSlashAction(passthrough!.name), false);
});

test('shell touched paths ignore reads and flags', () => {
  assert.deepEqual(shellTouchedPaths('cat src/a.ts'), []);
  assert.deepEqual(shellTouchedPaths('echo hi > src/out.ts'), ['src/out.ts']);
  assert.deepEqual(shellTouchedPaths('mv src/a.ts src/b.ts'), ['src/a.ts', 'src/b.ts']);
});

test('/mcp inventory parses names, transport, and toml sources without secrets', () => {
  const settings = {
    mcpServers: {
      postgres: {
        command: 'pg-mcp',
        args: ['--config', '/tmp/pg.toml', '--password', 'super-secret'],
        env: { PGPASSWORD: 'super-secret' },
      },
      arcadedb: {
        url: 'http://127.0.0.1:2480/mcp',
        headers: { Authorization: 'Bearer secret-token' },
      },
    },
  };
  const toml = `
# id = "ignored"
# password = "comment-secret"
[[servers]]
id = "not-a-source"
password = "block-secret"

[[sources]]
id = "postgres"
password = "pg-secret-value"

[[sources]]
id = "playwright"
`;
  assert.deepEqual(collectConfigTomlRefs(settings), ['/tmp/pg.toml']);
  const cards = buildMcpInventory({
    settingsDocs: [settings],
    tomlByPath: { '/tmp/pg.toml': toml },
    cliNames: ['postgres', 'playwright'],
  });
  const postgres = cards.find((c) => c.name === 'postgres');
  const arcade = cards.find((c) => c.name === 'arcadedb');
  const playwright = cards.find((c) => c.name === 'playwright');
  assert.equal(postgres?.transport, 'stdio');
  assert.ok(postgres?.sources.includes('postgres (local)'));
  assert.equal(arcade?.transport, 'http');
  assert.equal(playwright?.transport, 'stdio');
  assert.equal(inventoryMentions(cards, 'super-secret'), false);
  assert.equal(inventoryMentions(cards, 'secret-token'), false);
  assert.equal(inventoryMentions(cards, 'pg-secret-value'), false);
  assert.equal(inventoryMentions(cards, 'comment-secret'), false);
  assert.match(formatMcpServerLine(postgres!), /postgres · stdio · postgres \(local\)/);
  assert.match(formatMcpRestartNotice(cards), /arcadedb, playwright, postgres/);
});
