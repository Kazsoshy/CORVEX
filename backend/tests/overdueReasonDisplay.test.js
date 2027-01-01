import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';

register('./helpers/jsxLoader.mjs', import.meta.url);

const { OverviewPanel } = await import('../../src/components/shared/customerDetail/OverviewPanel.jsx');
const { MoneyPanel } = await import('../../src/components/shared/customerDetail/MoneyPanel.jsx');
const strip = (html) => html.replaceAll('<!-- -->', '');

const overdueCustomer = {
  customer_id: 1,
  first_name: 'Ana',
  last_name: 'Santos',
  status: 'Active',
  paymentStanding: 'Overdue',
  hasOverdueInvoice: true,
  daysOverdue: 43,
  overdueReason: 'Delayed collections',
  overdueReasonDetail: 'Customer promised to pay on 2026-12-06.',
  outstanding_balance: 12300,
  recentSales: [],
};

test('sales customer overview shows the recorded overdue reason', () => {
  const html = strip(renderToString(createElement(OverviewPanel, {
    role: 'sales',
    customer: overdueCustomer,
  })));
  assert.match(html, /Overdue reason/);
  assert.match(html, /Delayed collections/);
  assert.match(html, /Customer promised to pay on 2026-12-06/);
});

test('branch manager money panel shows overdue reason beside overdue status', () => {
  const html = strip(renderToString(createElement(
    MemoryRouter,
    null,
    createElement(MoneyPanel, {
      role: 'branch_manager',
      customer: overdueCustomer,
    }),
  )));
  assert.match(html, /Overdue status/);
  assert.match(html, /Overdue reason/);
  assert.match(html, /Delayed collections/);
});

test('current accounts do not show an overdue reason row', () => {
  const html = strip(renderToString(createElement(OverviewPanel, {
    role: 'operating_manager',
    customer: {
      ...overdueCustomer,
      paymentStanding: 'Current',
      hasOverdueInvoice: false,
      daysOverdue: 0,
      overdueReason: null,
    },
  })));
  assert.doesNotMatch(html, /Overdue reason/);
});
