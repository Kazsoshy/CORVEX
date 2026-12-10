import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mapPayloadContainsCustomerPii,
  stripMapPayloadForOrgViewer,
} from '../lib/mapPayloadPrivacy.js';

const sample = {
  period: 'month',
  range: { start: '2026-03-01', end: '2026-03-31' },
  branches: [
    {
      id: 1,
      name: 'Davao City Branch',
      lat: 7.19,
      lng: 125.45,
      managerName: 'Ana Reyes',
      activeAccounts: 2,
      portfolioBalance: 1500,
      overdueExposure: 1000,
      parPct: 66.7,
    },
  ],
  staff: {
    collectors: [{ id: '9', name: 'Collector' }],
    salesAgents: [],
  },
  accounts: [
    {
      id: 'c1',
      customerCode: 'CUST-1',
      customerName: 'Juan Dela Cruz',
      branchId: 1,
      territoryId: 10,
      balance: 1000,
      hasOverdueInvoice: true,
      paymentStatus: 'Overdue',
      lat: 7.201,
      lng: 125.461,
      hasMapLocation: true,
    },
    {
      id: 'c2',
      customerCode: 'CUST-2',
      customerName: 'Maria Santos',
      branchId: 1,
      territoryId: 10,
      balance: 500,
      hasOverdueInvoice: false,
      paymentStatus: 'Current',
      lat: 7.202,
      lng: 125.462,
      hasMapLocation: true,
    },
  ],
  accountsMissingLocation: [
    {
      id: 'c3',
      customerCode: 'CUST-3',
      customerName: 'Pedro Reyes',
      branchId: 1,
    },
  ],
  visits: [
    {
      visitId: 1,
      customerName: 'Juan Dela Cruz',
      customerId: 'c1',
      lat: 7.201,
      lng: 125.461,
    },
  ],
  territories: [
    {
      id: 10,
      name: 'Agdao',
      branchId: 1,
      branchName: 'Davao City Branch',
      status: 'Active',
      hasMapLocation: true,
      lat: 7.2,
      lng: 125.46,
      radiusMeters: 600,
      activeAccounts: 2,
      portfolioBalance: 1500,
      overdueExposure: 1000,
      parPct: 66.7,
    },
  ],
  areaAssignments: [{ assignmentId: 1, salesAgentName: 'Agent' }],
  summary: {
    customersOnMap: 2,
    customersMissingLocation: 1,
    totalActiveCustomers: 3,
    asOf: '2026-03-08',
  },
};

test('OM map payload strip removes customer names, codes, and per-account coordinates', () => {
  assert.equal(mapPayloadContainsCustomerPii(sample), true);
  const stripped = stripMapPayloadForOrgViewer(sample);
  assert.equal(mapPayloadContainsCustomerPii(stripped), false);
  assert.equal(stripped.accounts.length, 0);
  assert.equal(stripped.accountsMissingLocation.length, 0);
  assert.equal(stripped.visits.length, 0);
  assert.equal(stripped.areaAssignments.length, 0);
  assert.equal(stripped.staff.collectors.length, 0);
  assert.equal(stripped.territories[0].activeAccounts, 2);
  assert.equal(stripped.territories[0].portfolioBalance, 1500);
  assert.equal(stripped.territories[0].overdueExposure, 1000);
  assert.ok(stripped.territories[0].lat != null);
  assert.ok(stripped.branches[0].lat != null);
  assert.match(JSON.stringify(stripped), /Agdao/);
  assert.doesNotMatch(JSON.stringify(stripped), /Juan Dela Cruz|CUST-1|7\.201/);
});
