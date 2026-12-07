import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

register('./helpers/jsxLoader.mjs', import.meta.url);

const { GrowthCell, UsualNote, usualFootnote } = await import('../../src/components/branchManager/ReportsShared.jsx');

const cell = (props) => renderToStaticMarkup(createElement('table', null, createElement('tbody', null, createElement('tr', null, createElement(GrowthCell, props)))));
const up = { direction: 'up', pct: 12.5, label: 'up 12.5% vs previous period' };
const down = { direction: 'down', pct: -8, label: 'down 8% vs previous period' };
const flat = { direction: 'flat', pct: 0, label: 'flat' };
const none = { direction: null, pct: null, label: 'No prior data' };

test('growth wording is the same in every row and in the total row', () => {
  for (const trend of [none, null, undefined, { direction: 'up', pct: null }]) {
    assert.match(cell({ trend }), />No prior data</);
    assert.match(cell({ trend, total: true }), /<strong>No prior data<\/strong>/);
    assert.doesNotMatch(cell({ trend }), /%/); // never a percentage computed from nothing
  }
  assert.match(cell({ trend: up }), />\+12\.5%</);
  assert.match(cell({ trend: down }), />-8%</);
  assert.match(cell({ trend: flat }), />0%</);
});

test('colors: more cash is good, more overdue is bad', () => {
  assert.match(cell({ trend: up }), /#047857/);
  assert.match(cell({ trend: down }), /#b91c1c/);
  assert.match(cell({ trend: up, invert: true }), /#b91c1c/);
  assert.match(cell({ trend: down, invert: true }), /#047857/);
});

test('Usual is rendered only with enough completed periods', () => {
  const fmt = (n) => `PHP ${n}`;
  const html = (usual) => renderToStaticMarkup(createElement(UsualNote, { usual, format: fmt }));
  assert.match(html({ kind: 'week', value: 5, enoughHistory: true, periodsWithData: 3 }), /Usual PHP 5/);
  assert.equal(html({ kind: 'week', value: null, enoughHistory: false, periodsWithData: 2 }), '');
  assert.equal(html({ kind: 'week', value: 0, enoughHistory: false, periodsWithData: 0 }), '');
  assert.equal(html(null), '');
  assert.equal(usualFootnote([{ usual: null }]), null);
  assert.match(usualFootnote([{ usual: null }, { usual: { kind: 'week' } }]), /last 3 completed weeks/);
});

test('Collections, Sales and Delinquency tables all use the one shared growth cell', () => {
  const dir = '../../src/components/branchManager/';
  for (const f of ['OrgCollectionsView.jsx', 'OrgSalesView.jsx', 'OrgDelinquencyView.jsx']) {
    const src = readFileSync(new URL(dir + f, import.meta.url), 'utf8');
    assert.match(src, /<GrowthCell /, f);
    assert.doesNotMatch(src, /function growthText|function growthColor/, f); // no private copies
  }
});
