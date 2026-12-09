import assert from 'node:assert/strict';
import test from 'node:test';
import {
  formatCliStatusLine,
  formatExcludedModelsSummary,
  nextSettingsScrollAnchors,
  PERMISSION_SEGMENTS,
} from './settingsUi';

test('formatExcludedModelsSummary always renders Excluded models (N)', () => {
  assert.equal(formatExcludedModelsSummary(0), 'Excluded models (0)');
  assert.equal(formatExcludedModelsSummary(3), 'Excluded models (3)');
  assert.equal(formatExcludedModelsSummary(-2), 'Excluded models (0)');
  assert.equal(formatExcludedModelsSummary(Number.NaN), 'Excluded models (0)');
  assert.equal(formatExcludedModelsSummary(2.9), 'Excluded models (2)');
  assert.ok(formatExcludedModelsSummary(0).trim().length > 0);
});

test('permission segments map Read-Only to strict preset', () => {
  assert.deepEqual(
    PERMISSION_SEGMENTS.map((s) => s.id),
    ['strict', 'assisted', 'interactive_plus', 'autopilot'],
  );
  assert.equal(PERMISSION_SEGMENTS[0]?.label, 'Read-Only');
});

test('nextSettingsScrollAnchors preserves panel scroll across toggles', () => {
  const base = { panelScrollTop: 180, scrollTop: 40, dropdownOpen: true };
  const afterChip = nextSettingsScrollAnchors(base, {});
  assert.deepEqual(afterChip, base);

  const afterSegment = nextSettingsScrollAnchors(base, { panelScrollTop: 180 });
  assert.equal(afterSegment.panelScrollTop, 180);
  assert.equal(afterSegment.dropdownOpen, true);

  const afterToggle = nextSettingsScrollAnchors(base, { scrollTop: 40, dropdownOpen: true });
  assert.equal(afterToggle.scrollTop, 40);
  assert.equal(afterToggle.panelScrollTop, 180);
});

test('formatCliStatusLine matches Settings CLI card copy', () => {
  assert.equal(
    formatCliStatusLine({ installedVersion: '1.2.3' }),
    'v1.2.3 · Up to date',
  );
  assert.equal(
    formatCliStatusLine({
      installedVersion: '1.2.3',
      updateAvailable: true,
      latestVersion: '1.3.0',
    }),
    'v1.2.3 · Update available (v1.3.0)',
  );
  assert.equal(
    formatCliStatusLine({ installedVersion: '', checkFailed: true }),
    'Version unknown · Check failed',
  );
});
