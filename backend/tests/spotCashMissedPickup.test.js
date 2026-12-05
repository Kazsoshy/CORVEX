import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyMissedSpotCashPickup,
  requireLateNote,
  __test,
} from '../lib/spotCashMissedPickup.js';
import { ApplyError } from '../lib/syncErrors.js';

test('classifyMissedSpotCashPickup: same-day unassigned is not flagged', () => {
  const row = {
    spot_cash_settlement: 'awaiting_pickup',
    status: 'Confirmed',
    invoices_date: '2026-12-05',
    spot_cash_pickup_visit_id: null,
  };
  assert.equal(classifyMissedSpotCashPickup(row, '2026-12-05'), null);
});

test('classifyMissedSpotCashPickup: past unassigned → unassigned ops flag', () => {
  const row = {
    spot_cash_settlement: 'awaiting_pickup',
    status: 'Confirmed',
    invoices_date: '2026-12-04',
    spot_cash_pickup_visit_id: null,
  };
  assert.deepEqual(classifyMissedSpotCashPickup(row, '2026-12-05'), {
    kind: 'unassigned',
    delay_fault: 'ops',
  });
});

test('classifyMissedSpotCashPickup: past assigned Pending → assigned_not_closed', () => {
  const row = {
    spot_cash_settlement: 'awaiting_pickup',
    status: 'Confirmed',
    invoices_date: '2026-12-03',
    spot_cash_pickup_visit_id: 10,
    visit_id: 10,
    visit_status: 'Pending',
    visit_scheduled_date: '2026-12-04',
  };
  assert.deepEqual(classifyMissedSpotCashPickup(row, '2026-12-05'), {
    kind: 'assigned_not_closed',
    delay_fault: 'ops',
  });
});

test('classifyMissedSpotCashPickup: completed visit is not flagged', () => {
  const row = {
    spot_cash_settlement: 'awaiting_pickup',
    status: 'Confirmed',
    invoices_date: '2026-12-04',
    spot_cash_pickup_visit_id: 10,
    visit_status: 'Completed',
    visit_scheduled_date: '2026-12-04',
  };
  assert.equal(classifyMissedSpotCashPickup(row, '2026-12-05'), null);
});

test('classifyMissedSpotCashPickup: already flagged is idempotent (null)', () => {
  const row = {
    spot_cash_settlement: 'awaiting_pickup',
    status: 'Confirmed',
    invoices_date: '2026-12-01',
    spot_cash_missed_kind: 'unassigned',
  };
  assert.equal(classifyMissedSpotCashPickup(row, '2026-12-05'), null);
});

test('classifyMissedSpotCashPickup: never treats collected as missed', () => {
  const row = {
    spot_cash_settlement: 'collected',
    status: 'Confirmed',
    invoices_date: '2026-12-01',
  };
  assert.equal(classifyMissedSpotCashPickup(row, '2026-12-05'), null);
});

test('requireLateNote rejects missing note and invalid reason', () => {
  assert.throws(() => requireLateNote({ note: '', lateReason: 'other' }), ApplyError);
  assert.throws(() => requireLateNote({ note: 'ok', lateReason: 'nope' }), ApplyError);
  const ok = requireLateNote({ note: ' Staff delay ', lateReason: 'route_overload' });
  assert.equal(ok.note, 'Staff delay');
  assert.equal(ok.lateReason, 'route_overload');
});

test('addManilaDays advances calendar date', () => {
  assert.equal(__test.addManilaDays('2026-12-05', 2), '2026-12-07');
});
