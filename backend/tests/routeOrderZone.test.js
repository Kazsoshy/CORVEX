import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { optimizeZoneAwareRoute } from '../lib/routeOrder.js';

describe('optimizeZoneAwareRoute', () => {
  const depot = { lat: 7.07, lon: 125.61 };

  it('groups stops by zone and keeps SAW rank independent of visit order', () => {
    const stops = [
      { customer_id: 1, territory_id: 1, territory_name: 'Angalan', lat: 7.10, lon: 125.50, rank: 3, score: 0.5 },
      { customer_id: 2, territory_id: 1, territory_name: 'Angalan', lat: 7.11, lon: 125.51, rank: 1, score: 0.9 },
      { customer_id: 3, territory_id: 2, territory_name: 'Toril', lat: 7.02, lon: 125.48, rank: 2, score: 0.7 },
      { customer_id: 4, territory_id: 2, territory_name: 'Toril', lat: 7.03, lon: 125.49, rank: 4, score: 0.4 },
    ];
    const ordered = optimizeZoneAwareRoute({ depot, stops });
    assert.equal(ordered.length, 4);
    // Visit order numbers are sequential 1..n
    assert.deepEqual(ordered.map((s) => s.routeIndex), [1, 2, 3, 4]);
    // SAW ranks preserved on stops
    const byId = new Map(ordered.map((s) => [s.customer_id, s]));
    assert.equal(byId.get(2).rank, 1);
    assert.equal(byId.get(2).sawRank, 1);
    // All stops from a zone appear as a contiguous block
    const zoneSeq = ordered.map((s) => Number(s.territory_id));
    const firstChange = zoneSeq.findIndex((z, i) => i > 0 && z !== zoneSeq[0]);
    assert.ok(firstChange > 0);
    const secondZone = zoneSeq[firstChange];
    assert.ok(zoneSeq.slice(firstChange).every((z) => z === secondZone));
  });

  it('appends stops without coordinates after located stops', () => {
    const stops = [
      { customer_id: 1, territory_id: 1, lat: 7.10, lon: 125.50, rank: 2 },
      { customer_id: 2, territory_id: 1, rank: 1 }, // no coords
      { customer_id: 3, territory_id: 2, lat: 7.02, lon: 125.48, rank: 3 },
    ];
    const ordered = optimizeZoneAwareRoute({ depot, stops });
    assert.equal(ordered.length, 3);
    assert.equal(ordered[ordered.length - 1].customer_id, 2);
    assert.equal(ordered[ordered.length - 1].legDistanceKm, null);
  });

  it('falls back to priority-aware path for a single zone', () => {
    const stops = [
      { customer_id: 1, territory_id: 1, lat: 7.10, lon: 125.50, rank: 2 },
      { customer_id: 2, territory_id: 1, lat: 7.11, lon: 125.51, rank: 1 },
    ];
    const ordered = optimizeZoneAwareRoute({ depot, stops });
    assert.equal(ordered.length, 2);
    assert.ok(ordered.every((s) => s.routeIndex >= 1));
  });
});
