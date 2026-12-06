import test from 'node:test';
import assert from 'node:assert/strict';
import { filterEligibleRows, filterOrgEligibleRows, runSawPipeline } from '../lib/sawCollection.js';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const base = {
  customer_id: 26,
  collector_id: 4,
  status: 'Active',
  outstanding_balance: 19080,
  invoice_status: 'Unpaid',
  due_date: '2026-12-26',
  cust_lat: 7.07,
  cust_lon: 125.61,
  branch_lat: 7.08,
  branch_lon: 125.60,
};

test('follow-up return keeps unpaid account eligible even when installment due is future', () => {
  const blocked = filterEligibleRows([{ ...base, follow_up_return: false }], 4, {
    asOfDate: '2026-12-07',
  });
  assert.equal(blocked.length, 0);

  const allowed = filterEligibleRows([{ ...base, follow_up_return: true }], 4, {
    asOfDate: '2026-12-07',
  });
  assert.equal(allowed.length, 1);
});

test('org eligibility also keeps follow-up returns with future installment due', () => {
  const blocked = filterOrgEligibleRows([{ ...base, follow_up_return: false }], {
    asOfDate: '2026-12-07',
  });
  assert.equal(blocked.length, 0);

  const allowed = filterOrgEligibleRows([{ ...base, follow_up_return: true }], {
    asOfDate: '2026-12-07',
  });
  assert.equal(allowed.length, 1);
});

test('runSawPipeline scores follow-up return rows with future installment due', () => {
  const ranked = runSawPipeline([{ ...base, follow_up_return: true }], {
    asOfDate: '2026-12-07',
  });
  assert.equal(ranked.length, 1);
  assert.equal(Number(ranked[0].customer_id), 26);
  assert.equal(Number(ranked[0].days_overdue), 0);
});

test('org SAW compute merges follow-up return rows before scoring', () => {
  const root = path.dirname(fileURLToPath(import.meta.url));
  const src = readFileSync(path.join(root, '../lib/sawCollectionData.js'), 'utf8');
  assert.match(src, /fetchOrgSawFollowUpReturnRows/);
  assert.match(src, /mergeOrgSawSourceRows\(dueRaw, followReturnRaw\)/);
  assert.match(src, /follow_up_reason IN \('ptp', 'retry'\)/);
});
