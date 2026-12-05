import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addBusinessDays,
  validatePromiseDate,
  planFollowUpForOutcome,
  loadSawExcludedCustomerIds,
  FOLLOW_UP,
  FOLLOW_UP_STATUS,
} from '../lib/collectionFollowUp.js';

test('addBusinessDays skips Saturday and Sunday', () => {
  // 2026-05-01 is Friday → +1 business day = Monday 2026-05-04
  assert.equal(addBusinessDays('2026-05-01', 1), '2026-05-04');
  assert.equal(addBusinessDays('2026-05-01', 2), '2026-05-05');
});

test('validatePromiseDate rejects past and too-far dates', () => {
  const today = '2026-05-05';
  assert.equal(validatePromiseDate('2026-05-04', { today, ptpMaxDaysAhead: 7 }).ok, false);
  assert.equal(validatePromiseDate('2026-05-05', { today, ptpMaxDaysAhead: 7 }).ok, true);
  assert.equal(validatePromiseDate('2026-05-13', { today, ptpMaxDaysAhead: 7 }).ok, false);
  assert.equal(validatePromiseDate('2026-05-12', { today, ptpMaxDaysAhead: 7 }).ok, true);
});

test('planFollowUpForOutcome PTP sets next_visit_date = promise_date', async () => {
  const pool = {
    query: async () => ({ rows: [] }),
  };
  const plan = await planFollowUpForOutcome(pool, {
    branchId: null,
    customerId: 1,
    activityType: 'Promise to Pay',
    promiseDate: '2026-05-08',
    promisedAmount: 500,
    outstanding: 2000,
    today: '2026-05-05',
  });
  assert.equal(plan.ok, true);
  assert.equal(plan.followUpReason, FOLLOW_UP.PTP);
  assert.equal(plan.nextVisitDate, '2026-05-08');
  assert.equal(plan.promiseDate, '2026-05-08');
  assert.match(plan.toastMessage || '', /Next visit:/);
});

test('planFollowUpForOutcome Not Available retries then escalates to bm_review', async () => {
  let naCount = 0;
  const pool = {
    query: async (sql) => {
      if (String(sql).includes('not_available_count')) {
        return { rows: [{ not_available_count: naCount }] };
      }
      return { rows: [] };
    },
  };
  const first = await planFollowUpForOutcome(pool, {
    branchId: null,
    customerId: 9,
    activityType: 'Customer Not Available',
    today: '2026-05-05',
  });
  assert.equal(first.ok, true);
  assert.equal(first.followUpReason, FOLLOW_UP.RETRY);
  assert.equal(first.nextVisitDate, '2026-05-06');
  assert.equal(first.notAvailableCount, 1);
  assert.match(first.toastMessage || '', /Next visit:/);

  naCount = 2; // 3rd attempt → BM review
  const escalated = await planFollowUpForOutcome(pool, {
    branchId: null,
    customerId: 9,
    activityType: 'Customer Not Available',
    today: '2026-05-05',
  });
  assert.equal(escalated.followUpReason, FOLLOW_UP.BM_REVIEW);
  assert.equal(escalated.nextVisitDate, null);
  assert.equal(escalated.notAvailableCount, 3);
  assert.equal(escalated.toastMessage, 'Sent to Branch Manager for decision');
});

test('planFollowUpForOutcome refused / dispute routes correctly', async () => {
  const pool = { query: async () => ({ rows: [] }) };
  const refused = await planFollowUpForOutcome(pool, {
    branchId: null,
    customerId: 2,
    activityType: 'Customer Refused',
    refusalReasonId: 'cannot_pay',
    today: '2026-05-05',
  });
  assert.equal(refused.followUpReason, FOLLOW_UP.BM_REVIEW);
  assert.equal(refused.nextVisitDate, null);
  assert.equal(refused.toastMessage, 'Sent to Branch Manager for decision');

  const dispute = await planFollowUpForOutcome(pool, {
    branchId: null,
    customerId: 2,
    activityType: 'Customer Refused',
    refusalReasonId: 'disputes_amount',
    today: '2026-05-05',
  });
  assert.equal(dispute.followUpReason, FOLLOW_UP.DISPUTE_HOLD);
});

test('loadSawExcludedCustomerIds keeps future PTP/retry and open BM holds out of SAW', async () => {
  const pool = {
    query: async (_sql, params) => {
      const asOf = params[1];
      assert.equal(asOf, '2026-05-05');
      return {
        rows: [
          { customer_id: 10 }, // future PTP
          { customer_id: 11 }, // bm_review
        ],
      };
    },
  };
  const excluded = await loadSawExcludedCustomerIds(pool, [10, 11, 12], '2026-05-05');
  assert.equal(excluded.has(10), true);
  assert.equal(excluded.has(11), true);
  assert.equal(excluded.has(12), false);
});

test('loadSawExcludedCustomerIds uses only latest open follow-up (ignores stale null-date PTP)', async () => {
  const pool = {
    query: async (sql) => {
      assert.match(String(sql), /DISTINCT ON \(customer_id\)/);
      // Latest Faith PTP is due today → not excluded by query result
      return { rows: [{ customer_id: 26 }] }; // only Rico retry still future/null
    },
  };
  const excluded = await loadSawExcludedCustomerIds(pool, [41, 26], '2026-12-09');
  assert.equal(excluded.has(41), false);
  assert.equal(excluded.has(26), true);
});

test('FOLLOW_UP status constants cover kept / broken / resolved', () => {
  assert.equal(FOLLOW_UP_STATUS.KEPT, 'kept');
  assert.equal(FOLLOW_UP_STATUS.BROKEN, 'broken');
  assert.equal(FOLLOW_UP_STATUS.RESOLVED, 'resolved');
});

test('assertCollectorPublishedVisit rejects Completed stops', async () => {
  const { assertCollectorPublishedVisit } = await import('../lib/collectionPayment.js');
  const pool = {
    query: async (sql) => {
      if (String(sql).includes('Asia/Manila')) {
        return { rows: [{ today: '2026-05-05' }] };
      }
      return {
        rows: [{
          visit_id: 55,
          customer_id: 7,
          scheduled_date: '2026-05-05',
          status: 'Completed',
          visit_type: 'Collection',
          sales_invoice_id: null,
          visit_outcome: 'Promise to Pay',
        }],
      };
    },
  };
  const gate = await assertCollectorPublishedVisit(pool, { id: 1 }, 7, 55);
  assert.equal(gate.ok, false);
  assert.equal(gate.status, 409);
  assert.match(gate.message || '', /already closed/);
});
