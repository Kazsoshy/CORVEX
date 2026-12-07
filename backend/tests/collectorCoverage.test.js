import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { effectiveCollector, isCoveredByViewer } from '../lib/collectorCoverage.js';

describe('effectiveCollector', () => {
  const covers = [
    {
      primary_collector_id: 10,
      covering_collector_id: 6,
      start_date: '2026-12-04',
      end_date: '2026-12-04',
      zone_id: null,
    },
  ];

  it('returns covering collector inside active date range (whole book)', () => {
    const id = effectiveCollector({
      accountManagerId: 10,
      territoryId: 3,
      covers,
      viewingCollectorId: 6,
    });
    assert.equal(id, 6);
  });

  it('returns permanent owner when no cover matches', () => {
    const id = effectiveCollector({
      accountManagerId: 10,
      territoryId: 3,
      covers: [],
      viewingCollectorId: 6,
    });
    assert.equal(id, 10);
  });

  it('returns permanent owner when cover is for a different primary', () => {
    const id = effectiveCollector({
      accountManagerId: 99,
      territoryId: 3,
      covers,
      viewingCollectorId: 6,
    });
    assert.equal(id, 99);
  });

  it('honors zone-specific coverage', () => {
    const zoneCovers = [
      {
        primary_collector_id: 10,
        covering_collector_id: 6,
        zone_id: 5,
      },
    ];
    assert.equal(
      effectiveCollector({
        accountManagerId: 10,
        territoryId: 5,
        covers: zoneCovers,
        viewingCollectorId: 6,
      }),
      6
    );
    assert.equal(
      effectiveCollector({
        accountManagerId: 10,
        territoryId: 7,
        covers: zoneCovers,
        viewingCollectorId: 6,
      }),
      10
    );
  });

  it('isCoveredByViewer is true only when viewer is the covering collector', () => {
    assert.equal(
      isCoveredByViewer({
        accountManagerId: 10,
        territoryId: null,
        covers,
        viewingCollectorId: 6,
      }),
      true
    );
    assert.equal(
      isCoveredByViewer({
        accountManagerId: 10,
        territoryId: null,
        covers,
        viewingCollectorId: 10,
      }),
      false
    );
  });

  it('ignores cover when viewer is a third collector (overlapping cover for another covering agent)', () => {
    const id = effectiveCollector({
      accountManagerId: 10,
      territoryId: 3,
      covers,
      viewingCollectorId: 99,
    });
    // Viewer filter skips covers not belonging to viewer → permanent owner
    assert.equal(id, 10);
  });
});
