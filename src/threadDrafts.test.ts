import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createDraftThread,
  focusOrCreateDraft,
  historyThreads,
  promoteDraftToHistory,
  pruneEmptyThreads,
} from './threadDrafts';

test('opening and closing an unused draft tab leaves History untouched', () => {
  const history: Array<{ id: string; title: string; messages: unknown[]; isDraft?: boolean }> = [
    { id: 'real', title: 'Prior chat', messages: [{ role: 'user', text: 'hi' }] },
  ];
  const before = history.length;

  const { draft, created } = focusOrCreateDraft(undefined);
  assert.equal(created, true);
  assert.equal(draft.isDraft, true);
  assert.equal(draft.messages.length, 0);

  // Draft is only in-memory — History array unchanged.
  assert.equal(history.length, before);
  assert.deepEqual(
    historyThreads([...history, draft]),
    [history[0]],
  );

  // Closing unused draft: discard reference; prune empties; History still prior chat only.
  const afterClose = pruneEmptyThreads(history);
  assert.equal(afterClose.length, 1);
  assert.equal(afterClose[0]?.id, 'real');
});

test('second + focuses the existing empty draft instead of opening another', () => {
  const first = createDraftThread();
  const again = focusOrCreateDraft(first);
  assert.equal(again.created, false);
  assert.equal(again.draft.id, first.id);
});

test('sending a first message promotes the draft into History', () => {
  let history: Array<{
    id: string;
    title: string;
    messages: Array<{ role: string; text: string }>;
    isDraft?: boolean;
  }> = [];

  const draft = createDraftThread();
  assert.equal(historyThreads(history).length, 0);

  draft.messages.push({ role: 'user', text: 'Ship it', at: new Date().toISOString() });
  draft.title = 'Ship it';
  history = promoteDraftToHistory(history, draft);

  assert.equal(history.length, 1);
  assert.equal(history[0]?.id, draft.id);
  assert.equal((history[0] as { isDraft?: boolean }).isDraft, undefined);
  assert.equal(historyThreads(history).length, 1);
  assert.equal(history[0]?.messages[0]?.text, 'Ship it');
});

test('pruneEmptyThreads removes legacy 0-message History entries', () => {
  const pruned = pruneEmptyThreads([
    { id: 'a', messages: [] },
    { id: 'b', messages: [{ text: 'x' }] },
    { id: 'c', messages: [] },
  ]);
  assert.deepEqual(
    pruned.map((t) => t.id),
    ['b'],
  );
});
