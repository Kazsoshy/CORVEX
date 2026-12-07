import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';

register('./helpers/jsxLoader.mjs', import.meta.url);

const { CollectionsExpectedSub } = await import('../../src/components/branchManager/ReportsShared.jsx');
const html = (data) => renderToString(createElement(CollectionsExpectedSub, { data })).replaceAll('<!-- -->', '');

test('shows the real percentage of expected, never a placeholder', () => {
  const out = html({ expectedCollection: { branchExpected: 117871.26 }, summary: { cashReceivedPct: 61.2 } });
  assert.match(out, /cash received · 61\.2% of ₱117,871\.26 expected/);
  assert.doesNotMatch(out, /Z%/);
  assert.doesNotMatch(out, /exceed/);
});

test('above 100% says so, with the real number', () => {
  const out = html({ expectedCollection: { branchExpected: 1000 }, summary: { cashReceivedPct: 223 } });
  assert.match(out, /223% of ₱1,000\.00 expected \(can exceed 100%\)/);
});

test('nothing expected: only the label', () => {
  const out = html({ expectedCollection: { branchExpected: 0 }, summary: { cashReceivedPct: null } });
  assert.match(out, />cash received</);
  assert.doesNotMatch(out, /%/);
});

test('the placeholder text is gone from the page source', () => {
  const src = readFileSync(new URL('../../src/components/branchManager/BranchReportsPage.jsx', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /Z% may exceed/);
});
