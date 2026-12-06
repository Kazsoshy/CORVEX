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
} from '../lib/collectionFollowUp.js';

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
  // priority is last bound param before implicit — insertUserNotification binds priority as $8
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

test('notifyCollectorOfFollowUpDecision notifies recording collector', async () => {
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

  const result = await notifyCollectorOfFollowUpDecision(pool, {
    collectorUserId: 44,
    reportId: 55,
    customerName: 'Kevin Navarro',
    action: 'retry_date',
    retryDate: '2026-12-10',
    note: 'Try again next week',
  });

  assert.equal(result.notified, 1);
  assert.equal(inserts[0][0], 44);
  assert.match(String(inserts[0][2]), /retry date/);
  assert.match(String(inserts[0][2]), /Try again next week/);
});

test('acknowledgeBmFollowUp sets acknowledged_by/at once', async () => {
  let updated = false;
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
      return { rows: [] };
    },
  };

  const first = await acknowledgeBmFollowUp(client, { reportId: 55, actorUserId: 3 });
  assert.equal(first.alreadyAcknowledged, false);
  assert.equal(updated, true);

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
  const unacked = {
    query: async (sql) => {
      if (String(sql).includes('FOR UPDATE')) {
        return {
          rows: [{
            report_id: 55,
            customer_id: 9,
            follow_up_reason: FOLLOW_UP.BM_REVIEW,
            follow_up_status: FOLLOW_UP_STATUS.OPEN,
            acknowledged_at: null,
            collector_id: 44,
          }],
        };
      }
      return { rows: [] };
    },
  };

  await assert.rejects(
    () => resolveBmFollowUp(unacked, {
      reportId: 55,
      actorUserId: 3,
      action: 'hold',
      note: 'Hold for review',
    }),
    (err) => err.status === 400 && /Acknowledge/i.test(err.message)
  );

  await assert.rejects(
    () => resolveBmFollowUp({
      query: async (sql) => {
        if (String(sql).includes('FOR UPDATE')) {
          return {
            rows: [{
              report_id: 55,
              customer_id: 9,
              follow_up_reason: FOLLOW_UP.BM_REVIEW,
              follow_up_status: FOLLOW_UP_STATUS.OPEN,
              acknowledged_at: '2026-12-05T10:00:00Z',
              collector_id: 44,
            }],
          };
        }
        return { rows: [] };
      },
    }, {
      reportId: 55,
      actorUserId: 3,
      action: 'hold',
      note: '   ',
    }),
    (err) => err.status === 400 && /note/i.test(err.message)
  );
});

test('resolveBmFollowUp retry_date succeeds after acknowledgement', async () => {
  const updates = [];
  const client = {
    query: async (sql, params) => {
      if (String(sql).includes('FOR UPDATE')) {
        return {
          rows: [{
            report_id: 55,
            customer_id: 9,
            follow_up_reason: FOLLOW_UP.BM_REVIEW,
            follow_up_status: FOLLOW_UP_STATUS.OPEN,
            acknowledged_at: '2026-12-05T10:00:00Z',
            collector_id: 44,
          }],
        };
      }
      if (String(sql).includes('UPDATE field_activity_reports')) {
        updates.push({ sql, params });
        return { rows: [] };
      }
      return { rows: [] };
    },
  };

  const result = await resolveBmFollowUp(client, {
    reportId: 55,
    actorUserId: 3,
    action: 'retry_date',
    retryDate: '2026-12-12',
    note: 'Customer asked for next week',
  });

  assert.equal(result.nextVisitDate, '2026-12-12');
  assert.equal(result.collectorId, 44);
  assert.equal(updates.length, 1);
});

test('incident attention counter SQL semantics: open bm_review/dispute_hold only', () => {
  // Mirrors branchManager FAR summary filter (not High/Critical severity).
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
  const { listBmNeedsDecision } = await import('../lib/collectionFollowUp.js');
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
});
