import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeDeliveryStatus,
  parseIsoDateOnly,
  DELIVERY_STATUSES,
} from '../lib/inventoryTransferDelivery.js';

test('parseIsoDateOnly accepts calendar dates only', () => {
  assert.equal(parseIsoDateOnly('2026-05-01'), '2026-05-01');
  assert.equal(parseIsoDateOnly('2026-05-01T12:00:00Z'), '2026-05-01');
  assert.equal(parseIsoDateOnly('2026-13-01'), null);
  assert.equal(parseIsoDateOnly(''), null);
});

test('DELIVERY_STATUSES includes delayed rejected cancelled', () => {
  for (const status of [
    'Pending', 'Approved', 'Scheduled', 'In Transit', 'Delivered',
    'Delayed', 'Rejected', 'Cancelled',
  ]) {
    assert.equal(DELIVERY_STATUSES.has(status), true);
  }
});

test('computeDeliveryStatus follows confirmation and stock workflow', () => {
  assert.equal(computeDeliveryStatus({ status: 'Received' }), 'Delivered');
  assert.equal(computeDeliveryStatus({ status: 'Shipped' }), 'In Transit');
  assert.equal(computeDeliveryStatus({ status: 'Rejected' }), 'Rejected');
  assert.equal(computeDeliveryStatus({
    status: 'Approved',
    delivery_status: 'Delayed',
    requested_delivery_date: '2026-05-10',
    vehicle_id: 1,
  }), 'Delayed');
  assert.equal(computeDeliveryStatus({
    status: 'Approved',
    delivery_status: 'Cancelled',
  }), 'Cancelled');
  assert.equal(computeDeliveryStatus({
    status: 'Approved',
    requested_delivery_date: '2026-05-10',
    vehicle_id: 1,
    source_schedule_confirmed_at: '2026-05-01',
  }), 'Approved');
  assert.equal(computeDeliveryStatus({
    status: 'Approved',
    confirmed_delivery_date: '2026-05-10',
    vehicle_id: 1,
    source_schedule_confirmed_at: '2026-05-01',
    destination_schedule_confirmed_at: '2026-05-02',
  }), 'Scheduled');
  assert.equal(computeDeliveryStatus({
    status: 'Approved',
    requested_delivery_date: '2026-05-10',
    vehicle_id: 1,
    transport_available: false,
    source_schedule_confirmed_at: '2026-05-01',
  }), 'Pending');
  assert.equal(computeDeliveryStatus({
    status: 'Approved',
    requested_delivery_date: '2026-05-10',
  }), 'Pending');
});
