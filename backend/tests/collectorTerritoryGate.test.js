import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { assertPrimaryCollectorTerritory } from '../lib/collectorTerritoryStaffing.js';

function fakePool({ covers = false } = {}) {
  return {
    async query(sql) {
      if (String(sql).includes('territory_assignments')) {
        return { rows: covers ? [{ '?column?': 1 }] : [] };
      }
      return { rows: [] };
    },
  };
}

describe('assertPrimaryCollectorTerritory', () => {
  it('allows Primary when collector covers the territory', async () => {
    const result = await assertPrimaryCollectorTerritory(fakePool({ covers: true }), {
      collectorId: 10,
      territoryId: 5,
    });
    assert.equal(result.ok, true);
    assert.equal(result.exception, undefined);
  });

  it('blocks cross-zone without manager exception', async () => {
    const result = await assertPrimaryCollectorTerritory(fakePool({ covers: false }), {
      collectorId: 10,
      territoryId: 5,
      allowCrossZone: false,
      canApproveException: true,
    });
    assert.equal(result.ok, false);
    assert.equal(result.code, 'CROSS_ZONE_COLLECTOR');
  });

  it('allows cross-zone only when manager acknowledges exception', async () => {
    const result = await assertPrimaryCollectorTerritory(fakePool({ covers: false }), {
      collectorId: 10,
      territoryId: 5,
      allowCrossZone: true,
      canApproveException: true,
    });
    assert.equal(result.ok, true);
    assert.equal(result.exception, true);
  });

  it('rejects acknowledgment from non-approver roles', async () => {
    const result = await assertPrimaryCollectorTerritory(fakePool({ covers: false }), {
      collectorId: 10,
      territoryId: 5,
      allowCrossZone: true,
      canApproveException: false,
    });
    assert.equal(result.ok, false);
    assert.equal(result.code, 'CROSS_ZONE_COLLECTOR');
  });
});
