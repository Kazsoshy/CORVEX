import assert from 'node:assert/strict';
import test from 'node:test';
import {
  resolveRouteMapPinKind,
  routeMapPinColor,
  routeMapCompletionSummary,
  ROUTE_MAP_PIN,
} from '../../src/utils/routeMapPins.js';

test('route map pin kinds follow visit status and outcome', () => {
  assert.equal(resolveRouteMapPinKind({ status: 'Pending' }), 'pending');
  assert.equal(resolveRouteMapPinKind({ status: 'Completed', visitOutcome: 'Collected' }), 'collected');
  assert.equal(resolveRouteMapPinKind({ status: 'Completed', visitOutcome: 'Partial' }), 'partial');
  assert.equal(resolveRouteMapPinKind({ status: 'Completed', visitOutcome: 'Early Settlement' }), 'earlySettlement');
  assert.equal(resolveRouteMapPinKind({ status: 'Completed', visitOutcome: 'Promise to Pay' }), 'promiseToPay');
  assert.equal(resolveRouteMapPinKind({ status: 'Completed', visitOutcome: 'No Payment' }), 'noCash');
  assert.equal(
    resolveRouteMapPinKind({
      status: 'Completed',
      visitOutcome: 'No Payment',
      visitRemarks: 'Promised pay date: 2026-12-10',
    }),
    'promiseToPay'
  );
});

test('collected pins are green and distinct from pending navy', () => {
  assert.equal(routeMapPinColor('collected'), ROUTE_MAP_PIN.collected);
  assert.equal(routeMapPinColor('pending'), ROUTE_MAP_PIN.pending);
  assert.notEqual(routeMapPinColor('collected'), routeMapPinColor('pending'));
  assert.equal(routeMapPinColor('partial'), ROUTE_MAP_PIN.partial);
  assert.equal(routeMapPinColor('promiseToPay'), ROUTE_MAP_PIN.promiseToPay);
});

test('completion summary clarifies paid full vs partial under Completed', () => {
  assert.equal(routeMapCompletionSummary({ status: 'Pending' }), null);
  assert.equal(
    routeMapCompletionSummary({
      status: 'Completed',
      visitOutcome: 'Collected',
      payType: 'installment',
      outstandingBalance: 5000,
    }),
    'Paid in full'
  );
  assert.equal(
    routeMapCompletionSummary({
      status: 'Completed',
      visitOutcome: 'Collected',
      payType: 'installment',
      outstandingBalance: 0,
    }),
    'Settled in full'
  );
  assert.equal(
    routeMapCompletionSummary({
      status: 'Completed',
      visitOutcome: 'Collected',
      isSpotCash: true,
    }),
    'Settled in full'
  );
  assert.equal(
    routeMapCompletionSummary({
      status: 'Completed',
      visitOutcome: 'Partial',
      payType: 'installment',
    }),
    'Paid partial'
  );
  assert.equal(
    routeMapCompletionSummary({
      status: 'Completed',
      visitOutcome: 'Early Settlement',
      payType: 'installment',
    }),
    'Settled in full (early discount)'
  );
  assert.equal(
    routeMapCompletionSummary({ status: 'Completed', visitOutcome: 'Promise to Pay' }),
    'Promise to pay'
  );
});
