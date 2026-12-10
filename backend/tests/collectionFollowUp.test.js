import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addBusinessDays,
  validatePromiseDate,
  planFollowUpForOutcome,
  loadSawExcludedCustomerIds,
  parseRefusalReasonId,
  reasonGroupForCase,
  deriveCaseStatusChip,
  allowedDecisionsForReasonGroup,
  escalateOverdueCollectionCases,
  FOLLOW_UP,
  FOLLOW_UP_STATUS,
  CASE_DECISION,
  REASON_GROUP,
  CLOSING_REASONS,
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
  assert.equal(first.bumpNotAvailable, true);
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
  assert.equal(escalated.reasonGroup, REASON_GROUP.NOT_HOME_3X);
  assert.equal(escalated.toastMessage, 'Sent to Branch Manager for decision');
});

test('planFollowUpForOutcome refused / dispute always bm_review; hostile excludes recorder', async () => {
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
  assert.equal(refused.bumpNotAvailable, false);
  assert.equal(refused.excludeRecorder, false);
  assert.equal(refused.reasonGroup, REASON_GROUP.CANNOT_PAY);
  assert.equal(refused.toastMessage, 'Sent to Branch Manager for decision');

  const dispute = await planFollowUpForOutcome(pool, {
    branchId: null,
    customerId: 2,
    activityType: 'Customer Refused',
    refusalReasonId: 'disputes_amount',
    today: '2026-05-05',
  });
  assert.equal(dispute.followUpReason, FOLLOW_UP.BM_REVIEW);
  assert.equal(dispute.bumpNotAvailable, false);
  assert.equal(dispute.reasonGroup, REASON_GROUP.DISPUTE);

  const denies = await planFollowUpForOutcome(pool, {
    branchId: null,
    customerId: 2,
    activityType: 'Customer Refused',
    refusalReasonId: 'denies_debt',
    today: '2026-05-05',
  });
  assert.equal(denies.followUpReason, FOLLOW_UP.BM_REVIEW);
  assert.equal(denies.reasonGroup, REASON_GROUP.DISPUTE);

  const hostile = await planFollowUpForOutcome(pool, {
    branchId: null,
    customerId: 2,
    activityType: 'Customer Refused',
    refusalReasonId: 'hostile',
    today: '2026-05-05',
  });
  assert.equal(hostile.followUpReason, FOLLOW_UP.BM_REVIEW);
  assert.equal(hostile.excludeRecorder, true);
  assert.equal(hostile.bumpNotAvailable, false);
  assert.equal(hostile.reasonGroup, REASON_GROUP.HOSTILE);
});

test('parseRefusalReasonId and reasonGroupForCase map remarks', () => {
  assert.equal(parseRefusalReasonId('Refusal reason: Denies debt'), 'denies_debt');
  assert.equal(parseRefusalReasonId('Refusal reason: Disputes amount'), 'disputes_amount');
  assert.equal(parseRefusalReasonId('Refusal reason: Hostile'), 'hostile');
  assert.equal(
    reasonGroupForCase({ remarks: 'Refusal reason: Denies debt', activity_type: 'Customer Refused' }),
    REASON_GROUP.DISPUTE
  );
  assert.equal(
    reasonGroupForCase({ activity_type: 'Customer Not Available', not_available_count: 3 }),
    REASON_GROUP.NOT_HOME_3X
  );
});

test('deriveCaseStatusChip never shows Retry for return_visit', () => {
  assert.equal(
    deriveCaseStatusChip({ follow_up_reason: 'return_visit', follow_up_status: 'open' }),
    'Return visit'
  );
  assert.equal(
    deriveCaseStatusChip({
      follow_up_reason: 'return_visit',
      follow_up_status: 'open',
      user_id: 10,
      assignee_collector_id: 10,
    }),
    'Return visit'
  );
  assert.equal(
    deriveCaseStatusChip({
      follow_up_reason: 'return_visit',
      follow_up_status: 'open',
      user_id: 10,
      assignee_collector_id: 22,
      excluded_collector_id: 10,
    }),
    'Assigned by BM'
  );
  assert.equal(
    deriveCaseStatusChip({
      follow_up_reason: 'retry',
      follow_up_status: 'open',
      not_available_count: 2,
    }),
    'Retry (2 of 3)'
  );
});

test('allowedDecisionsForReasonGroup enforces dispute hold-first and hostile bans return_visit', () => {
  assert.deepEqual(
    allowedDecisionsForReasonGroup(REASON_GROUP.DISPUTE, FOLLOW_UP.BM_REVIEW),
    [CASE_DECISION.HOLD]
  );
  assert.deepEqual(
    allowedDecisionsForReasonGroup(REASON_GROUP.DISPUTE, FOLLOW_UP.DISPUTE_HOLD),
    [CASE_DECISION.RETURN_VISIT, CASE_DECISION.SEND_COLLECTOR, CASE_DECISION.CLOSE]
  );
  assert.ok(
    !allowedDecisionsForReasonGroup(REASON_GROUP.HOSTILE, FOLLOW_UP.BM_REVIEW)
      .includes(CASE_DECISION.RETURN_VISIT)
  );
  assert.ok(
    allowedDecisionsForReasonGroup(REASON_GROUP.CANNOT_PAY, FOLLOW_UP.BM_REVIEW)
      .includes(CASE_DECISION.CLOSE)
  );
  assert.ok(CLOSING_REASONS.includes('Balance error found and referred'));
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
      return { rows: [{ customer_id: 26 }] };
    },
  };
  const excluded = await loadSawExcludedCustomerIds(pool, [41, 26], '2026-12-09');
  assert.equal(excluded.has(41), false);
  assert.equal(excluded.has(26), true);
});

test('loadSawExcludedCustomerIds passes collectorId for assignee/excluded filters', async () => {
  const pool = {
    query: async (sql, params) => {
      assert.match(String(sql), /excluded_collector_id/);
      assert.match(String(sql), /assignee_collector_id/);
      assert.equal(params[3], 44);
      return { rows: [{ customer_id: 7 }] };
    },
  };
  const excluded = await loadSawExcludedCustomerIds(pool, [7, 8], '2026-05-05', { collectorId: 44 });
  assert.equal(excluded.has(7), true);
});

test('escalateOverdueCollectionCases uses business days from created/updated', async () => {
  // Fri 2026-05-01 + 2 business days = Tue 2026-05-05
  assert.equal(addBusinessDays('2026-05-01', 2), '2026-05-05');

  const richPool = {
    query: async (sql) => {
      if (String(sql).includes("follow_up_reason IN ('bm_review', 'dispute_hold')")) {
        return {
          rows: [
            {
              report_id: 101,
              follow_up_reason: 'bm_review',
              customer_id: 1,
              created_day: '2026-05-01',
              updated_day: '2026-05-01',
              branch_id: 3,
              customer_code: 'C-1',
              customer_name: 'Ada',
              bm_response_days: 2,
            },
            {
              report_id: 102,
              follow_up_reason: 'bm_review',
              customer_id: 2,
              created_day: '2026-05-05',
              updated_day: '2026-05-05',
              branch_id: 3,
              customer_code: 'C-2',
              customer_name: 'Bea',
              bm_response_days: 2,
            },
          ],
        };
      }
      if (String(sql).includes('FROM operational_alerts') || String(sql).includes('INSERT INTO operational_alerts')) {
        return { rows: [{ alert_id: 9, escalated_at: null }] };
      }
      if (String(sql).includes('SET escalated_at') || String(sql).includes('UPDATE operational_alerts')) {
        return { rows: [{ alert_id: 9 }] };
      }
      return { rows: [] };
    },
  };

  // asOf 2026-05-06 → only report 101 is overdue (due 2026-05-05 < 2026-05-06)
  const result = await escalateOverdueCollectionCases(richPool, { asOfDate: '2026-05-06' });
  assert.equal(result.escalatedCount, 1);
  assert.equal(result.escalated[0].reportId, 101);
  assert.equal(result.escalated[0].due, '2026-05-05');
});

test('FOLLOW_UP status constants cover kept / broken / resolved', () => {
  assert.equal(FOLLOW_UP_STATUS.KEPT, 'kept');
  assert.equal(FOLLOW_UP_STATUS.BROKEN, 'broken');
  assert.equal(FOLLOW_UP_STATUS.RESOLVED, 'resolved');
  assert.equal(FOLLOW_UP.RETURN_VISIT, 'return_visit');
  assert.equal(CASE_DECISION.SEND_COLLECTOR, 'send_collector');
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
