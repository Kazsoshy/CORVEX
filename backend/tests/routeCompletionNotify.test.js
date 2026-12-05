import assert from 'node:assert/strict';
import test from 'node:test';
import { buildRouteCompleteNotificationCopy } from '../lib/operationalNotifications.js';

test('route-complete copy covers collector and BM wording', () => {
  const copy = buildRouteCompleteNotificationCopy({
    scheduledDate: '2026-12-05',
    stopsTotal: 6,
    amountCollected: 1285.71,
    collectionsCount: 2,
    collectorName: 'Ana Collector',
  });
  assert.equal(copy.collectorTitle, "Today's route complete");
  assert.match(copy.collectorMessage, /6 assigned stops/);
  assert.match(copy.collectorMessage, /2 collections/);
  assert.match(copy.collectorMessage, /1,285\.71/);
  assert.equal(copy.bmTitle, 'Collector route complete');
  assert.match(copy.bmMessage, /Ana Collector/);
  assert.match(copy.bmMessage, /2026-12-05/);
});

test('route-complete copy singularizes one stop and one payment', () => {
  const copy = buildRouteCompleteNotificationCopy({
    scheduledDate: '2026-12-05',
    stopsTotal: 1,
    amountCollected: 100,
    collectionsCount: 1,
    collectorName: 'Rico',
  });
  assert.match(copy.collectorMessage, /1 assigned stop /);
  assert.match(copy.collectorMessage, /1 collection /);
  assert.doesNotMatch(copy.collectorMessage, /1 assigned stops/);
});
