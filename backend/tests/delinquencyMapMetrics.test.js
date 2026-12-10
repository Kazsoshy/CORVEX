import test from 'node:test';
import assert from 'node:assert/strict';
import { loadDelinquencyMapMetrics } from '../lib/branchReports.js';
import { paymentStandingFromFlags } from '../lib/customerStanding.js';
import {
  mapPayloadContainsCustomerPii,
  stripMapPayloadForOrgViewer,
} from '../lib/mapPayloadPrivacy.js';

function fakePool(rows) {
  return {
    async query() {
      return { rows };
    },
  };
}

test('Spot Cash is never Overdue; installment past-due is Overdue', () => {
  assert.equal(
    paymentStandingFromFlags({ outstandingBalance: 500, hasOverdueInvoice: false }),
    'Has Balance',
  );
  assert.equal(
    paymentStandingFromFlags({ outstandingBalance: 500, hasOverdueInvoice: true }),
    'Overdue',
  );
  assert.equal(
    paymentStandingFromFlags({ outstandingBalance: 0, hasOverdueInvoice: true }),
    'Current',
  );
});

test('loadDelinquencyMapMetrics excludes Spot Cash and cancelled, counts installment overdue', async () => {
  const asOf = '2026-03-08';
  const rows = [
    // installment overdue
    {
      customer_id: 1,
      due_date: '2026-03-01',
      remainder: 1000,
      branch_id: 10,
      territory_id: 100,
      latitude: 7.2,
      longitude: 125.4,
    },
    // installment current (due today — not overdue)
    {
      customer_id: 2,
      due_date: asOf,
      remainder: 400,
      branch_id: 10,
      territory_id: 100,
      latitude: 7.21,
      longitude: 125.41,
    },
    // installment overdue, no pin
    {
      customer_id: 3,
      due_date: '2026-02-01',
      remainder: 250,
      branch_id: 10,
      territory_id: 100,
      latitude: null,
      longitude: null,
    },
    // other territory same branch
    {
      customer_id: 4,
      due_date: '2026-01-15',
      remainder: 100,
      branch_id: 10,
      territory_id: 200,
      latitude: 7.3,
      longitude: 125.5,
    },
  ];

  const metrics = await loadDelinquencyMapMetrics(fakePool(rows), { asOf });
  assert.equal(metrics.summary.overdueAccounts, 3);
  assert.equal(metrics.summary.overdueOnMap, 2);
  assert.equal(metrics.summary.overdueMissingLocation, 1);
  assert.equal(
    metrics.summary.overdueOnMap + metrics.summary.overdueMissingLocation,
    metrics.summary.overdueAccounts,
  );
  assert.equal(metrics.summary.overdueAmount, 1350);
  assert.equal(metrics.summary.portfolioBalance, 1750);
  assert.equal(metrics.customerById['1'].isOverdue, true);
  assert.equal(metrics.customerById['2'].isOverdue, false);

  const territorySum = metrics.territories.reduce((sum, row) => sum + row.overdueExposure, 0);
  const branchSum = metrics.branches.reduce((sum, row) => sum + row.overdueExposure, 0);
  assert.equal(territorySum, metrics.summary.overdueAmount);
  assert.equal(branchSum, metrics.summary.overdueAmount);

  const branch10 = metrics.branches.find((row) => Number(row.branchId) === 10);
  const territoriesForBranch = metrics.territories.filter((row) => Number(row.branchId) === 10);
  const territoryPortfolio = territoriesForBranch.reduce((sum, row) => sum + row.portfolioBalance, 0);
  assert.equal(territoryPortfolio, branch10.portfolioBalance);
});

test('zero portfolio shows No data', async () => {
  const { register } = await import('node:module');
  register(
    `data:text/javascript,${encodeURIComponent(`
      export async function resolve(specifier, context, next) {
        try { return await next(specifier, context); } catch (error) {
          if (specifier.startsWith('.')) {
            for (const suffix of ['.js', '.jsx', '/index.js']) {
              try { return await next(specifier + suffix, context); } catch { /* try next */ }
            }
          }
          throw error;
        }
      }
    `)}`,
    import.meta.url,
  );
  const { formatParLabel } = await import('../../src/utils/orgNetworkMap.js');
  assert.equal(formatParLabel(0, 0), 'No data');
  assert.equal(formatParLabel(12.5, 1000), '12.5%');
});

test('OM strip keeps delinquency aggregates without customer PII', () => {
  const full = {
    branches: [{
      id: 1,
      name: 'Davao City Branch',
      lat: 7.19,
      lng: 125.45,
      activeAccounts: 2,
      portfolioBalance: 1400,
      overdueExposure: 1000,
      parPct: 71.4,
    }],
    territories: [{
      id: 100,
      name: 'Agdao',
      branchId: 1,
      branchName: 'Davao City Branch',
      hasMapLocation: true,
      lat: 7.2,
      lng: 125.46,
      activeAccounts: 2,
      portfolioBalance: 1400,
      overdueExposure: 1000,
      parPct: 71.4,
    }],
    accounts: [{
      id: '1',
      customerName: 'Juan',
      customerCode: 'C1',
      lat: 7.2,
      lng: 125.4,
    }],
    accountsMissingLocation: [],
    visits: [],
    summary: {
      overdueAccounts: 1,
      overdueOnMap: 1,
      overdueMissingLocation: 0,
      overdueAmount: 1000,
      portfolioBalance: 1400,
    },
    delinquency: {
      asOf: '2026-03-08',
      definition: 'Installment only',
      summary: { overdueAccounts: 1 },
      customers: [{ customerId: '1', isOverdue: true }],
      customerById: { 1: { customerId: '1' } },
      branches: [],
      territories: [],
    },
  };
  assert.equal(mapPayloadContainsCustomerPii(full), true);
  const stripped = stripMapPayloadForOrgViewer(full);
  assert.equal(mapPayloadContainsCustomerPii(stripped), false);
  assert.equal(stripped.territories[0].overdueExposure, 1000);
  assert.equal(stripped.branches[0].portfolioBalance, 1400);
  assert.equal(stripped.delinquency.customers.length, 0);
});
