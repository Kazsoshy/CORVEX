/**
 * Step 8: each report card has its own loading skeleton and inline error with Retry; tabs, menus, tables and
 * dialogs work from the keyboard.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

register('./helpers/jsxLoader.mjs', import.meta.url);

const { ReportTabPlaceholder, ReportCardSkeleton, ReportCardError, SortTh } = await import(
  '../../src/components/branchManager/ReportsShared.jsx'
);

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const layout = [
  { title: 'Summary', shape: 'kpi' },
  [{ title: 'Trend', shape: 'chart' }, { title: 'Split', shape: 'chart' }],
  { title: 'Rows', shape: 'table' },
];

test('loading state: one skeleton per card, announced politely, no error text', () => {
  const html = renderToStaticMarkup(createElement(ReportTabPlaceholder, { state: 'loading', layout }));
  assert.equal((html.match(/role="status"/g) || []).length, 4);
  assert.equal((html.match(/aria-busy="true"/g) || []).length, 4);
  for (const title of ['Summary', 'Trend', 'Split', 'Rows']) assert.ok(html.includes(title), title);
  assert.ok(!html.includes('role="alert"'));
  assert.ok(!html.includes('Retry'));
});

test('error state: each card shows its own alert and a Retry button', () => {
  const html = renderToStaticMarkup(
    createElement(ReportTabPlaceholder, { state: 'error', layout, onRetry: () => {}, what: 'collection report' }),
  );
  assert.equal((html.match(/role="alert"/g) || []).length, 4);
  assert.equal((html.match(/>Retry</g) || []).length, 4);
  assert.ok(html.includes('could not be loaded'));
});

test('a card error without a retry handler shows no button; skeleton has screen-reader text', () => {
  const err = renderToStaticMarkup(createElement(ReportCardError, { title: 'Rows' }));
  assert.ok(!err.includes('Retry'));
  const sk = renderToStaticMarkup(createElement(ReportCardSkeleton, { title: 'Rows', shape: 'table' }));
  assert.ok(sk.includes('Loading Rows'));
});

test('sortable headers expose aria-sort', () => {
  const header = (active, dir) => renderToStaticMarkup(
    createElement('table', null, createElement('thead', null, createElement('tr', null,
      createElement(SortTh, { label: 'Name', active, dir, onClick: () => {} })))),
  );
  assert.ok(header(true, 'asc').includes('aria-sort="ascending"'));
  assert.ok(header(true, 'desc').includes('aria-sort="descending"'));
  assert.ok(header(false, 'asc').includes('aria-sort="none"'));
});

test('the page loads each report on its own and no longer blocks on one full-page loader', () => {
  const src = read('src/components/branchManager/BranchReportsPage.jsx');
  assert.ok(src.includes('const loadReport = async (key'));
  assert.ok(!src.includes('Loading reports...'));
  for (const key of ['collection', 'sales', 'delinquency', 'inventory']) {
    assert.ok(src.includes(`status.${key} !== 'ready'`), `${key} placeholder`);
    assert.ok(src.includes(`loadReport('${key}')`), `${key} retry reloads only that report`);
  }
});

test('keyboard: tab list, labelled export menu, focusable tables, dialogs trap focus', () => {
  const src = read('src/components/branchManager/BranchReportsPage.jsx');
  assert.ok(src.includes('role="tablist"') && src.includes('role="tab"') && src.includes('aria-selected={tab === t.key}'));
  assert.ok(src.includes("event.key === 'ArrowRight'"));
  assert.ok(src.includes('label="Export report"'));
  assert.equal((src.match(/role="region" aria-label="[^"]+ table" tabIndex=\{0\}/g) || []).length, 5);
  assert.equal((src.match(/useDialogA11y\(/g) || []).length, 2);
  const hook = read('src/hooks/useDialogA11y.js');
  assert.ok(hook.includes("'Escape'") && hook.includes("'Tab'") && hook.includes('previous.focus'));
});
