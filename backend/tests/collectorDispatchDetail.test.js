import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { register } from 'node:module';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';

register('./helpers/jsxLoader.mjs', import.meta.url);

const { CollectorDispatchDetailPage, rowVisitChips } = await import(
  '../../src/components/branchManager/CollectorDispatchDetailPage.jsx'
);

test('completed stops show an outcome chip and never Overdue', () => {
  const outcomes = [
    ['Collected', 'Collected'],
    ['Partial payment', 'Partial'],
    ['Promise to Pay', 'Promise to Pay'],
    ['Customer not available', 'Not available'],
    ['Customer refused', 'Refused'],
    ['Early settlement', 'Settled (early discount)'],
  ];
  for (const [visitOutcome, chip] of outcomes) {
    const chips = rowVisitChips({
      status: 'Completed',
      visitOutcome,
      visitReasons: ['Overdue', 'Due'],
    });
    assert.deepEqual(chips, [chip], visitOutcome);
    assert.ok(!chips.includes('Overdue'), visitOutcome);
  }
  assert.deepEqual(
    rowVisitChips({ status: 'Pending', visitReasons: ['Overdue'] }),
    ['Overdue'],
  );
});

test('CollectorDispatchDetailPage renders without throwing', () => {
  const html = renderToString(createElement(CollectorDispatchDetailPage, {
    collectorId: '4',
    navigate: () => {},
    opsBase: '/branch-manager',
    showToast: () => {},
  }));
  assert.match(html, /Loading collector dispatch/);
  assert.equal(html.includes('visitReasonChips'), false);
});

test('Daily Dispatch ranking rows open the SAW result breakdown in the table', () => {
  const src = readFileSync(
    fileURLToPath(new URL('../../src/components/branchManager/CollectorDispatchDetailPage.jsx', import.meta.url)),
    'utf8',
  );
  assert.match(src, /toggleSawBreakdown/);
  assert.match(src, /data-saw-breakdown=\{id\}/);
  assert.match(src, /aria-label="SAW result breakdown"/);
  assert.match(src, /<SawBreakdown row=\{row\} cohortLabel="this collector's customers" \/>/);
  assert.equal(src.includes('SawBreakdownPanel'), false);
});
