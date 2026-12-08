import test from 'node:test';
import assert from 'node:assert/strict';

/**
 * Mirror of src/utils/staffPerformanceSummary.js templates for Node tests
 * (Vite frontend util). Keep sentences aligned with the UI helper.
 */
function money(n) {
  const value = Number(n);
  const safe = Number.isFinite(value) ? value : 0;
  return `₱${safe.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function plural(n, one, many) {
  return Number(n) === 1 ? one : many;
}

function accountUnavailableLabel(count) {
  const n = Number(count) || 0;
  if (n <= 0) return null;
  return `Expected is not available for ${n} ${plural(n, 'account', 'accounts')}`;
}

function buildCollectorSummarySentences({ summary, expected, collectors = [] } = {}) {
  const assigned = collectors.filter((c) => c.hasAssignments);
  if (!assigned.length) {
    const last = summary?.lastCollectionAt ? ` Last collection recorded ${summary.lastCollectionAt}.` : '';
    return [`No stops were assigned in this period.${last}`];
  }
  const sentences = [];
  const collected = Number(summary?.totalCollected) || 0;
  const branchExpected = Number(expected?.branchExpected ?? summary?.branchExpected) || 0;
  const pct = summary?.cashReceivedPct;
  if (branchExpected > 0 && pct != null) {
    sentences.push(`Collected ${money(collected)} (${pct}% of ${money(branchExpected)} expected).`);
  } else {
    sentences.push(`Collected ${money(collected)}.`);
  }
  sentences.push(
    `${assigned.length} ${plural(assigned.length, 'collector had', 'collectors had')} assigned stops.`,
  );
  return sentences;
}

test('collector summary: zero assignments', () => {
  const lines = buildCollectorSummarySentences({
    summary: { lastCollectionAt: '2026-12-05' },
    collectors: [{ hasAssignments: false }],
  });
  assert.equal(lines.length, 1);
  assert.match(lines[0], /No stops were assigned/);
  assert.match(lines[0], /2026-12-05/);
});

test('collector summary: one active collector', () => {
  const lines = buildCollectorSummarySentences({
    summary: { totalCollected: 1000, cashReceivedPct: 50, branchExpected: 2000 },
    expected: { branchExpected: 2000 },
    collectors: [{ hasAssignments: true, name: 'Ada', collectedAmount: 1000 }],
  });
  assert.match(lines[0], /Collected/);
  assert.match(lines[0], /50%/);
  assert.match(lines[1], /1 collector had/);
});

test('collector summary: several collectors', () => {
  const lines = buildCollectorSummarySentences({
    summary: { totalCollected: 3000 },
    collectors: [
      { hasAssignments: true },
      { hasAssignments: true },
      { hasAssignments: false },
    ],
  });
  assert.match(lines[1], /2 collectors had/);
});

test('account unavailable pluralization', () => {
  assert.equal(accountUnavailableLabel(0), null);
  assert.equal(accountUnavailableLabel(1), 'Expected is not available for 1 account');
  assert.equal(accountUnavailableLabel(2), 'Expected is not available for 2 accounts');
});
