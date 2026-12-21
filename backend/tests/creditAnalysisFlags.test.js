/**
 * Delinquent customer flags for the credit analysis block of GET /reports/delinquency (pure logic).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DELINQUENT_FLAG_DAYS,
  SEVERE_FLAG_DAYS,
  buildDelinquentCreditFlags,
} from '../lib/creditExposure.js';

const account = (customerId, daysOverdue, outstanding) => ({
  customerId: String(customerId),
  customerName: `Customer ${customerId}`,
  customerCode: `C-${customerId}`,
  daysOverdue,
  outstanding,
  overdueReason: 'Missed payments',
  collectorName: 'Collector A',
});

describe('buildDelinquentCreditFlags', () => {
  it('uses the existing long (61+) and severe (90+) bands', () => {
    assert.equal(DELINQUENT_FLAG_DAYS, 61);
    assert.equal(SEVERE_FLAG_DAYS, 90);
  });

  it('flags only accounts at 61+ days and separates severe from delinquent', () => {
    const accounts = [
      account(1, 30, 1000),
      account(2, 60, 1000),
      account(3, 61, 2000),
      account(4, 90, 3000),
      account(5, 120, 4000),
    ];
    const out = buildDelinquentCreditFlags(accounts);
    assert.equal(out.delinquentAccounts, 3);
    assert.equal(out.severeAccounts, 2);
    assert.equal(out.flaggedAmount, 9000);
    assert.equal(out.shareOfOverduePct, 81.8);
    assert.deepEqual(out.customers.map((c) => [c.customerId, c.flag]), [
      ['5', 'severe'],
      ['4', 'severe'],
      ['3', 'delinquent'],
    ]);
  });

  it('attaches credit limit, utilization and over-limit from the standing map', () => {
    const standing = new Map([
      [7, { creditLimit: 10000, creditUsed: 12500, utilizationPct: 125, overLimit: true }],
    ]);
    const out = buildDelinquentCreditFlags([account(7, 75, 5000), account(8, 80, 100)], standing);
    const seven = out.customers.find((c) => c.customerId === '7');
    const eight = out.customers.find((c) => c.customerId === '8');
    assert.equal(seven.creditLimit, 10000);
    assert.equal(seven.utilizationPct, 125);
    assert.equal(seven.overLimit, true);
    assert.equal(eight.creditLimit, 0);
    assert.equal(eight.utilizationPct, null);
    assert.equal(eight.overLimit, false);
  });

  it('returns an empty flag set when nothing is overdue', () => {
    const out = buildDelinquentCreditFlags([]);
    assert.equal(out.delinquentAccounts, 0);
    assert.equal(out.flaggedAmount, 0);
    assert.equal(out.shareOfOverduePct, null);
    assert.deepEqual(out.customers, []);
  });

  it('caps the customer list but keeps the totals over every flagged account', () => {
    const accounts = Array.from({ length: 15 }, (_, i) => account(i + 1, 61 + i, 100));
    const out = buildDelinquentCreditFlags(accounts, new Map(), { limit: 10 });
    assert.equal(out.customers.length, 10);
    assert.equal(out.delinquentAccounts, 15);
    assert.equal(out.flaggedAmount, 1500);
  });
});
