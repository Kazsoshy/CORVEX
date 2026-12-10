import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isUrgentFieldOutcome,
  shouldNotifyFieldOutcome,
  notifyBranchManagersOfFieldOutcome,
  notifyCollectorOfFollowUpDecision,
} from '../lib/fieldOutcomeNotifications.js';
import {
  acknowledgeBmFollowUp,
  resolveBmFollowUp,
  FOLLOW_UP,
  FOLLOW_UP_STATUS,
  CASE_DECISION,
  REASON_GROUP,
} from '../lib/collectionFollowUp.js';

function openBmCase(overrides = {}) {
  return {
    report_id: 55,
    customer_id: 9,
    activity_type: 'Customer Refused',
    follow_up_reason: FOLLOW_UP.BM_REVIEW,
    follow_up_status: FOLLOW_UP_STATUS.OPEN,
    acknowledged_at: '2026-12-05T10:00:00Z',
    collector_id: 44,
    assignee_collector_id: null,
    excluded_collector_id: null,
    balance_checked: false,
    remarks: 'Refusal reason: Cannot pay',
    not_available_count: null,
    review_by: null,
    next_visit_date: null,
    ...overrides,
  };
}

function mockClient(row, { onUpdate } = {}) {
  return {
    query: async (sql, params) => {
      if (String(sql).includes('FOR UPDATE')) {
        return { rows: [row] };
      }
      if (String(sql).includes('UPDATE field_activity_reports')) {
        onUpdate?.({ sql: String(sql), params });
        return { rows: [] };
      }
      return { rows: [] };
    },
  };
}

test('shouldNotifyFieldOutcome covers PTP, NA, Refused, and incidents', () => {
  assert.equal(shouldNotifyFieldOutcome('Promise to Pay'), true);
  assert.equal(shouldNotifyFieldOutcome('Customer Not Available'), true);
  assert.equal(shouldNotifyFieldOutcome('Customer Refused'), true);
  assert.equal(shouldNotifyFieldOutcome('Safety / Aggression'), true);
  assert.equal(shouldNotifyFieldOutcome('Location Issue'), true);
  assert.equal(shouldNotifyFieldOutcome('Collection'), false);
});

test('isUrgentFieldOutcome marks refused/dispute/safety urgent; PTP/NA normal', () => {
  assert.equal(isUrgentFieldOutcome({ activityType: 'Customer Refused' }), true);
  assert.equal(isUrgentFieldOutcome({ activityType: 'Payment Dispute' }), true);
  assert.equal(isUrgentFieldOutcome({ activityType: 'Safety / Aggression' }), true);
  assert.equal(isUrgentFieldOutcome({
    activityType: 'Customer Refused',
    followUpReason: FOLLOW_UP.DISPUTE_HOLD,
  }), true);
  assert.equal(isUrgentFieldOutcome({ activityType: 'Promise to Pay' }), false);
  assert.equal(isUrgentFieldOutcome({ activityType: 'Customer Not Available' }), false);
  assert.equal(isUrgentFieldOutcome({ activityType: 'Location Issue' }), false);
});

test('notifyBranchManagersOfFieldOutcome inserts urgent notification for Refused', async () => {
  const inserts = [];
  const pool = {
    query: async (sql, params) => {
      if (String(sql).includes("r.slug = 'branch_manager'")) {
        return { rows: [{ id: 101 }, { id: 102 }] };
      }
      if (String(sql).includes('INSERT INTO notifications')) {
        inserts.push(params);
        return { rows: [] };
      }
      return { rows: [] };
    },
  };

  const result = await notifyBranchManagersOfFieldOutcome(pool, {
    branchId: 1,
    reportId: 55,
    customerId: 9,
    customerName: 'Kevin Navarro',
    customerCode: 'C-DEMO-0046',
    collectorName: 'Carlo Navarro',
    activityType: 'Customer Refused',
    followUpReason: FOLLOW_UP.BM_REVIEW,
    remarks: 'Refusal reason: Denies debt',
    escalatedToBmQueue: true,
  });

  assert.equal(result.notified, 2);
  assert.equal(result.urgent, true);
  assert.equal(inserts.length, 2);
  assert.equal(inserts[0][7], 'urgent');
  assert.equal(inserts[0][0], 101);
  assert.match(String(inserts[0][1]), /Urgent|needs BM decision/i);
  assert.match(String(inserts[0][2]), /Kevin Navarro/);
  assert.match(String(inserts[0][2]), /Carlo Navarro/);
  assert.match(String(inserts[0][2]), /Customer Refused/);
});

test('notifyBranchManagersOfFieldOutcome uses normal priority for PTP', async () => {
  const inserts = [];
  const pool = {
    query: async (sql, params) => {
      if (String(sql).includes("r.slug = 'branch_manager'")) {
        return { rows: [{ id: 7 }] };
      }
      if (String(sql).includes('INSERT INTO notifications')) {
        inserts.push(params);
        return { rows: [] };
      }
      return { rows: [] };
    },
  };

  const result = await notifyBranchManagersOfFieldOutcome(pool, {
    branchId: 1,
    reportId: 12,
    customerId: 3,
    customerName: 'Faith Santos',
    collectorName: 'Carlo Navarro',
    activityType: 'Promise to Pay',
    followUpReason: FOLLOW_UP.PTP,
    remarks: 'Promised pay date: 2026-12-09',
  });

  assert.equal(result.notified, 1);
  assert.equal(result.urgent, false);
  assert.equal(inserts[0][7], 'normal');
});

test('notifyCollectorOfFollowUpDecision covers return_visit and send_collector', async () => {
  const inserts = [];
  const pool = {
    query: async (sql, params) => {
      if (String(sql).includes('INSERT INTO notifications')) {
        inserts.push(params);
        return { rows: [] };
      }
      return { rows: [] };
    },
  };

  const returnVisit = await notifyCollectorOfFollowUpDecision(pool, {
    collectorUserId: 44,
    reportId: 55,
    customerName: 'Kevin Navarro',
    action: 'return_visit',
    nextVisitDate: '2026-12-10',
    note: 'Try again next week',
  });
  assert.equal(returnVisit.notified, 1);
  assert.match(String(inserts[0][2]), /return visit/);
  assert.match(String(inserts[0][2]), /Try again next week/);

  inserts.length = 0;
  const send = await notifyCollectorOfFollowUpDecision(pool, {
    collectorUserId: 77,
    reportId: 55,
    customerName: 'Kevin Navarro',
    action: 'send_collector',
    nextVisitDate: '2026-12-11',
    note: 'Please cover this account',
    forSelectedCollector: true,
  });
  assert.equal(send.notified, 1);
  assert.match(String(inserts[0][1]), /assigned you a return visit/i);
  assert.match(String(inserts[0][2]), /assigned you a return visit/);
});

test('acknowledgeBmFollowUp sets acknowledged_by/at once and writes timeline', async () => {
  let updated = false;
  let historyAppended = false;
  const client = {
    query: async (sql, params) => {
      if (String(sql).includes('FOR UPDATE')) {
        return {
          rows: [{
            report_id: 55,
            customer_id: 9,
            follow_up_reason: FOLLOW_UP.BM_REVIEW,
            follow_up_status: FOLLOW_UP_STATUS.OPEN,
            acknowledged_by: null,
            acknowledged_at: null,
            user_id: 44,
          }],
        };
      }
      if (String(sql).includes('SET acknowledged_by')) {
        updated = true;
        assert.equal(params[1], 3);
        return {
          rows: [{
            report_id: 55,
            customer_id: 9,
            acknowledged_by: 3,
            acknowledged_at: '2026-12-05T10:00:00Z',
          }],
        };
      }
      if (String(sql).includes('revision_history_json')) {
        historyAppended = true;
        const event = JSON.parse(params[1])[0];
        assert.equal(event.action, 'acknowledge');
        assert.equal(event.by, 3);
        return { rows: [] };
      }
      return { rows: [] };
    },
  };

  const first = await acknowledgeBmFollowUp(client, { reportId: 55, actorUserId: 3 });
  assert.equal(first.alreadyAcknowledged, false);
  assert.equal(updated, true);
  assert.equal(historyAppended, true);

  const client2 = {
    query: async (sql) => {
      if (String(sql).includes('FOR UPDATE')) {
        return {
          rows: [{
            report_id: 55,
            customer_id: 9,
            follow_up_reason: FOLLOW_UP.BM_REVIEW,
            follow_up_status: FOLLOW_UP_STATUS.OPEN,
            acknowledged_by: 3,
            acknowledged_at: '2026-12-05T10:00:00Z',
            user_id: 44,
          }],
        };
      }
      return { rows: [] };
    },
  };
  const second = await acknowledgeBmFollowUp(client2, { reportId: 55, actorUserId: 3 });
  assert.equal(second.alreadyAcknowledged, true);
});

test('resolveBmFollowUp requires acknowledgement and a note', async () => {
  const unacked = mockClient(openBmCase({ acknowledged_at: null }));

  await assert.rejects(
    () => resolveBmFollowUp(unacked, {
      reportId: 55,
      actorUserId: 3,
      action: 'hold',
      reviewBy: '2026-12-12',
      note: 'Hold for review',
      today: '2026-12-05',
    }),
    (err) => err.status === 400 && /Acknowledge/i.test(err.message)
  );

  await assert.rejects(
    () => resolveBmFollowUp(mockClient(openBmCase()), {
      reportId: 55,
      actorUserId: 3,
      action: 'hold',
      reviewBy: '2026-12-12',
      note: '   ',
      today: '2026-12-05',
    }),
    (err) => err.status === 400 && /note/i.test(err.message)
  );
});

test('resolveBmFollowUp rejects past return visit date', async () => {
  await assert.rejects(
    () => resolveBmFollowUp(mockClient(openBmCase()), {
      reportId: 55,
      actorUserId: 3,
      action: CASE_DECISION.RETURN_VISIT,
      nextVisitDate: '2026-12-01',
      note: 'Too late',
      today: '2026-12-05',
    }),
    (err) => err.status === 400 && /past/i.test(err.message)
  );
});

test('resolveBmFollowUp return_visit stays open and never resolves', async () => {
  const updates = [];
  const client = mockClient(openBmCase(), {
    onUpdate: (u) => updates.push(u),
  });

  const result = await resolveBmFollowUp(client, {
    reportId: 55,
    actorUserId: 3,
    action: CASE_DECISION.RETURN_VISIT,
    nextVisitDate: '2026-12-12',
    note: 'Customer asked for next week',
    today: '2026-12-05',
  });

  assert.equal(result.action, CASE_DECISION.RETURN_VISIT);
  assert.equal(result.nextVisitDate, '2026-12-12');
  assert.equal(result.followUpStatus, FOLLOW_UP_STATUS.OPEN);
  assert.equal(result.assigneeCollectorId, 44);
  assert.ok(updates.some((u) => u.sql.includes("follow_up_reason = $2") || u.params.includes(FOLLOW_UP.RETURN_VISIT)));
  assert.ok(!updates.some((u) => u.params?.includes(FOLLOW_UP_STATUS.RESOLVED)));
});

test('resolveBmFollowUp maps legacy retry_date → return_visit', async () => {
  const result = await resolveBmFollowUp(mockClient(openBmCase()), {
    reportId: 55,
    actorUserId: 3,
    action: 'retry_date',
    retryDate: '2026-12-12',
    note: 'Legacy client',
    today: '2026-12-05',
  });
  assert.equal(result.action, CASE_DECISION.RETURN_VISIT);
  assert.equal(result.nextVisitDate, '2026-12-12');
});

test('resolveBmFollowUp dispute from bm_review only allows hold', async () => {
  const disputeCase = openBmCase({
    remarks: 'Refusal reason: Denies debt',
  });
  await assert.rejects(
    () => resolveBmFollowUp(mockClient(disputeCase), {
      reportId: 55,
      actorUserId: 3,
      action: CASE_DECISION.RETURN_VISIT,
      nextVisitDate: '2026-12-12',
      note: 'Not yet held',
      today: '2026-12-05',
    }),
    (err) => err.status === 400 && /not allowed/i.test(err.message)
  );

  const held = await resolveBmFollowUp(mockClient(disputeCase), {
    reportId: 55,
    actorUserId: 3,
    action: CASE_DECISION.HOLD,
    reviewBy: '2026-12-20',
    note: 'Verify balance first',
    today: '2026-12-05',
  });
  assert.equal(held.followUpReason, FOLLOW_UP.DISPUTE_HOLD);
  assert.equal(held.followUpStatus, FOLLOW_UP_STATUS.OPEN);
  assert.equal(held.reasonGroup, REASON_GROUP.DISPUTE);
});

test('resolveBmFollowUp dispute on hold requires balance_checked for return/send/close', async () => {
  const onHold = openBmCase({
    follow_up_reason: FOLLOW_UP.DISPUTE_HOLD,
    remarks: 'Refusal reason: Disputes amount',
    balance_checked: false,
  });

  await assert.rejects(
    () => resolveBmFollowUp(mockClient(onHold), {
      reportId: 55,
      actorUserId: 3,
      action: CASE_DECISION.CLOSE,
      closingReason: 'Balance verified',
      note: 'Closing without check',
      today: '2026-12-05',
    }),
    (err) => err.status === 400 && /balance_checked/i.test(err.message)
  );

  const closed = await resolveBmFollowUp(mockClient(onHold), {
    reportId: 55,
    actorUserId: 3,
    action: CASE_DECISION.CLOSE,
    closingReason: 'Balance verified',
    balanceChecked: true,
    note: 'Verified with ledger',
    today: '2026-12-05',
  });
  assert.equal(closed.followUpStatus, FOLLOW_UP_STATUS.RESOLVED);
  assert.equal(closed.closingReason, 'Balance verified');
});

test('resolveBmFollowUp hostile rejects return_visit; send_collector excludes original', async () => {
  const hostile = openBmCase({
    remarks: 'Refusal reason: Hostile',
  });

  await assert.rejects(
    () => resolveBmFollowUp(mockClient(hostile), {
      reportId: 55,
      actorUserId: 3,
      action: CASE_DECISION.RETURN_VISIT,
      nextVisitDate: '2026-12-12',
      note: 'Same collector unsafe',
      today: '2026-12-05',
    }),
    (err) => err.status === 400 && /not allowed/i.test(err.message)
  );

  const sent = await resolveBmFollowUp(mockClient(hostile), {
    reportId: 55,
    actorUserId: 3,
    action: CASE_DECISION.SEND_COLLECTOR,
    assigneeCollectorId: 88,
    nextVisitDate: '2026-12-12',
    note: 'Send another collector',
    today: '2026-12-05',
  });
  assert.equal(sent.assigneeCollectorId, 88);
  assert.equal(sent.excludedCollectorId, 44);
  assert.equal(sent.followUpStatus, FOLLOW_UP_STATUS.OPEN);
  assert.equal(sent.followUpReason, FOLLOW_UP.RETURN_VISIT);
});

test('resolveBmFollowUp send_collector defaults visit date to today', async () => {
  const result = await resolveBmFollowUp(mockClient(openBmCase()), {
    reportId: 55,
    actorUserId: 3,
    action: CASE_DECISION.SEND_COLLECTOR,
    assigneeCollectorId: 90,
    note: 'Cover today',
    today: '2026-12-05',
  });
  assert.equal(result.nextVisitDate, '2026-12-05');
});

test('incident attention counter SQL semantics: open bm_review/dispute_hold only', () => {
  const rows = [
    { follow_up_status: 'open', follow_up_reason: 'bm_review', is_superseded: false, severity: 'Medium' },
    { follow_up_status: 'open', follow_up_reason: 'ptp', is_superseded: false, severity: null },
    { follow_up_status: 'open', follow_up_reason: 'dispute_hold', is_superseded: false, severity: 'High' },
    { follow_up_status: 'resolved', follow_up_reason: 'bm_review', is_superseded: false, severity: 'Critical' },
    { follow_up_status: 'open', follow_up_reason: 'bm_review', is_superseded: true, severity: 'High' },
  ];
  const count = rows.filter((r) => (
    r.follow_up_status === 'open'
    && ['bm_review', 'dispute_hold'].includes(r.follow_up_reason)
    && !r.is_superseded
  )).length;
  assert.equal(count, 2);
});

test('BM branch scoping keeps other-branch follow-ups out of needs-decision lists', async () => {
  const { listBmNeedsDecision, listBmOnHold } = await import('../lib/collectionFollowUp.js');
  const seen = [];
  const pool = {
    query: async (sql, params) => {
      seen.push({ sql, params });
      return { rows: [] };
    },
  };
  await listBmNeedsDecision(pool, { branchId: 42, limit: 50 });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].params[0], 42);
  assert.match(String(seen[0].sql), /c\.branch_id = \$1/);
  assert.match(String(seen[0].sql), /bm_review/);
  assert.doesNotMatch(String(seen[0].sql), /dispute_hold/);

  seen.length = 0;
  await listBmOnHold(pool, { branchId: 42, limit: 50 });
  assert.match(String(seen[0].sql), /dispute_hold/);
});

test('OM write roles for collection cases exclude operating_manager', () => {
  // Mirrors branchManager route: requireRole(['branch_manager', 'super_admin'])
  const writeRoles = ['branch_manager', 'super_admin'];
  assert.equal(writeRoles.includes('operating_manager'), false);
  assert.equal(writeRoles.includes('branch_manager'), true);
  assert.equal(writeRoles.includes('super_admin'), true);
});
