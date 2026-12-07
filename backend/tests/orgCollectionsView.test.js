import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';

register('./helpers/jsxLoader.mjs', import.meta.url);

const { OrgCollectionsView } = await import('../../src/components/branchManager/OrgCollectionsView.jsx');

const up = { direction: 'up', pct: 100, label: 'up 100% vs previous period' };
const none = { direction: null, pct: null, label: 'No prior data' };
const row = (o) => ({
  branchId: 1, branchName: 'Alpha', status: 'Active', isUnassigned: false, collected: 1000, paymentCount: 2,
  expected: 2000, cashReceivedPct: 50, previousCollected: 500, trend: up, stopsClosed: 3, stopsAssigned: 4,
  stopsClosedPct: 75, activeAccounts: 12, usual: null, hasData: true, ...o,
});
const data = {
  summary: { avgDaily: 33, cashReceivedPct: 50, trend: up },
  series: [{ day: '2026-03-10', amount: 1000 }],
  chartGroupBy: 'day',
  byBranch: {
    rows: [
      row({}),
      row({ branchId: 2, branchName: 'Beta', collected: 0, expected: 0, cashReceivedPct: null, trend: none, stopsClosed: 0, stopsAssigned: 0, stopsClosedPct: null, hasData: false }),
      row({ branchId: 3, branchName: 'Gamma', status: 'Inactive' }),
      row({ branchId: null, branchName: 'Unassigned', status: null, isUnassigned: true, collected: 0, expected: 100, cashReceivedPct: 0, trend: none, stopsClosedPct: null, hasData: true }),
    ],
    totals: { collected: 2000, expected: 2100, paymentCount: 4, activeAccounts: 24, stopsClosed: 6, stopsAssigned: 8, stopsClosedPct: 75 },
  },
};
const html = renderToString(createElement(OrgCollectionsView, { data, onViewBranch: () => {} }))
  .replaceAll('<!-- -->', '');

test('shows the collected-of-expected line labelled cash received', () => {
  assert.match(html, /Collected ₱2,000\.00 of ₱2,100\.00 expected/);
  assert.match(html, /cash received/);
  assert.match(html, /Stops closed/);
});

test('the rate column is named Collected vs expected (%); Cash received is only the KPI sub-label', () => {
  assert.match(html, />Collected vs expected \(%\)</);
  assert.doesNotMatch(html, /<button[^>]*>Cash received/);
  assert.equal((html.match(/cash received/g) || []).length, 1);
});

test('growth shows a percentage only with a previous total above zero', () => {
  // Alpha has a previous total, Beta/Unassigned do not
  assert.match(html, /\+100%/);
  // Unassigned (previous 0) shows words, not 0% or -100%
  assert.match(html, /Unassigned<\/strong><\/td>.*?<span class="muted">No prior data<\/span>/);
  const prevZero = renderToString(createElement(OrgCollectionsView, {
    data: {
      ...data,
      byBranch: { ...data.byBranch, rows: [row({ previousCollected: 0, trend: none })] },
    },
    onViewBranch: () => {},
  })).replaceAll('<!-- -->', '');
  assert.match(prevZero, /Alpha<\/strong><\/td>.*?<span class="muted">No prior data<\/span>/);
  assert.doesNotMatch(prevZero, /Alpha<\/strong><\/td>.*?(\+0%|-100%|>0%<)/);
});

test('every active branch has one View branch link; Unassigned and deactivated do not act', () => {
  assert.equal((html.match(/aria-label="View branch Alpha"/g) || []).length, 1);
  assert.equal((html.match(/aria-label="View branch Beta"/g) || []).length, 1);
  assert.doesNotMatch(html, /View branch Unassigned/);
  assert.match(html, /aria-label="View branch Gamma"[^>]*disabled/);
});

test('a branch with nothing recorded says No data, and totals row is present', () => {
  assert.match(html, /Beta<\/strong><\/td><td colSpan="6"[^>]*>No data/);
  assert.match(html, /<tfoot>/);
  assert.match(html, /Gamma<\/strong><span class="muted"> \(deactivated\)/);
});

test('the rate sits next to its size: Collected vs expected (%) then Active accounts', () => {
  const head = html.slice(html.indexOf('<thead>'), html.indexOf('</thead>'));
  assert.ok(head.indexOf('Collected vs expected (%)') < head.indexOf('Active accounts'));
  assert.ok(head.indexOf('Active accounts') < head.indexOf('Growth'));
  assert.match(html, /<td[^>]*>50%<\/td><td[^>]*>12<\/td>/); // Alpha: 50% of expected, 12 active accounts
  assert.match(html, /<tfoot>.*<strong>24<\/strong>/); // total accounts
  assert.match(html, /Active accounts are customers with an open installment balance/);
});

test('"Usual" appears only when the branch has enough completed periods, with its footnote', () => {
  const usual = { kind: 'month', value: 800, enoughHistory: true, periodsWithData: 3 };
  const notEnough = { kind: 'month', value: null, enoughHistory: false, periodsWithData: 2 };
  const render = (rows) => renderToString(createElement(OrgCollectionsView, {
    data: { ...data, byBranch: { ...data.byBranch, rows } },
    onViewBranch: () => {},
  })).replaceAll('<!-- -->', '');
  const withUsual = render([row({ usual }), row({ branchId: 2, branchName: 'Beta', usual: notEnough })]);
  assert.equal((withUsual.match(/Usual ₱800\.00/g) || []).length, 1); // Alpha only
  assert.doesNotMatch(withUsual, /Not enough history/);
  assert.match(withUsual, /Usual is the average of the last 3 completed months, shown only when all 3 had data/);
  assert.doesNotMatch(html, /Usual/); // no Usual at all outside week / month views
});

test('stops closed is described as one definition and is not a score', () => {
  assert.match(html, /Stops closed = \(productive \+ worked, no cash\)/);
  assert.doesNotMatch(html, /Compliance/);
});

test('Unassigned is always the last row', () => {
  assert.ok(html.indexOf('Unassigned') > html.indexOf('Gamma'));
  assert.ok(html.indexOf('Unassigned') > html.indexOf('Beta'));
});
