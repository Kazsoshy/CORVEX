import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

register(
  `data:text/javascript,${encodeURIComponent(`
    export async function resolve(specifier, context, next) {
      try { return await next(specifier, context); } catch (error) {
        if (specifier.startsWith('.')) {
          for (const suffix of ['.js', '.jsx', '/index.js']) {
            try { return await next(specifier + suffix, context); } catch { /* try next */ }
          }
        }
        throw error;
      }
    }
  `)}`,
  import.meta.url,
);

const {
  NETWORK_RISK_LEGEND,
  buildOrgNetworkMapView,
  defaultNetworkModeForPage,
  sortNetworkTableRows,
} = await import('../../src/utils/orgNetworkMap.js');

const samplePayload = {
  branches: [
    { id: 1, name: 'Davao City Branch', lat: 7.19, lng: 125.45, managerName: 'Ana Reyes' },
    { id: 2, name: 'General Santos Branch', lat: 6.11, lng: 125.17, managerName: 'Ben Cruz' },
  ],
  territories: [
    {
      id: 10,
      name: 'Agdao',
      branchId: 1,
      branchName: 'Davao City Branch',
      status: 'Active',
      hasMapLocation: true,
      lat: 7.2,
      lng: 125.46,
      radiusMeters: 600,
    },
  ],
  accounts: [
    {
      id: 'c1',
      branchId: 1,
      branchName: 'Davao City Branch',
      territoryId: 10,
      territoryName: 'Agdao',
      balance: 1000,
      paymentStatus: 'Overdue',
      hasOverdueInvoice: true,
      lat: 7.201,
      lng: 125.461,
    },
    {
      id: 'c2',
      branchId: 1,
      branchName: 'Davao City Branch',
      territoryId: 10,
      territoryName: 'Agdao',
      balance: 500,
      paymentStatus: 'Current',
      hasOverdueInvoice: false,
      lat: 7.202,
      lng: 125.462,
    },
  ],
};

test('default network mode uses risk only for delinquency page type', () => {
  assert.equal(defaultNetworkModeForPage('leafletDelinquency'), 'risk');
  assert.equal(defaultNetworkModeForPage('leafletMap'), 'coverage');
});

test('network map builds branch hubs and no customer pin ids', () => {
  const view = buildOrgNetworkMapView({
    payload: samplePayload,
    mode: 'coverage',
    branchId: 'all',
  });
  assert.ok(view.markers.some((m) => String(m.id).startsWith('net-hub-')));
  assert.ok(view.circles.length || view.polygons.length);
  assert.equal(view.markers.some((m) => String(m.id).startsWith('acct-')), false);
  assert.equal(view.branchSummary[0].territoryCount, 1);
  assert.ok(view.branchSummary[0].overdueExposure >= 1000);
});

test('breakdown rows sort by PAR', () => {
  const rows = [
    { parPct: 5, branchName: 'A' },
    { parPct: 20, branchName: 'B' },
  ];
  const sorted = sortNetworkTableRows(rows, 'parPct', 'desc');
  assert.equal(sorted[0].parPct, 20);
});

test('risk legend covers four non-overlapping PAR tiers', () => {
  assert.equal(NETWORK_RISK_LEGEND.length, 4);
  assert.match(NETWORK_RISK_LEGEND[0].label, /0% PAR/);
  assert.match(NETWORK_RISK_LEGEND[1].label, /0\.1%/);
  assert.match(NETWORK_RISK_LEGEND[2].label, /10%/);
  assert.match(NETWORK_RISK_LEGEND[3].label, /20%\+/);
});
