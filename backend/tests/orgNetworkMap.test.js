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
  formatParLabel,
  parFillColor,
  sortNetworkTableRows,
  uniqueHubLabels,
  PAR_NO_DATA_COLOR,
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
  assert.equal(view.tableRows.some((row) => /High Risk/i.test(String(row.parLabel || row.status || ''))), false);
});

test('breakdown rows sort by PAR', () => {
  const rows = [
    { parPct: 5, branchName: 'A', hasPortfolio: true, portfolioBalance: 100 },
    { parPct: 20, branchName: 'B', hasPortfolio: true, portfolioBalance: 100 },
  ];
  const sorted = sortNetworkTableRows(rows, 'parPct', 'desc');
  assert.equal(sorted[0].parPct, 20);
});

test('named risk bands are removed; continuous PAR helpers work', () => {
  assert.equal(NETWORK_RISK_LEGEND.length, 0);
  assert.equal(formatParLabel(0, 0), 'No data');
  assert.equal(formatParLabel(12.5, 1000), '12.5%');
  assert.equal(parFillColor(0, 0, 20, false), PAR_NO_DATA_COLOR);
  assert.match(parFillColor(20, 0, 20, true), /^#/);
});

test('hub labels are unique short codes', () => {
  const labels = uniqueHubLabels([
    { id: 1, name: 'Davao City Branch' },
    { id: 2, name: 'Davao Oriental Branch' },
    { id: 3, name: 'General Santos Branch' },
  ]);
  const codes = labels.map((row) => row.label);
  assert.equal(new Set(codes).size, codes.length);
  assert.ok(codes.every((code) => code.length >= 2));
});

test('aggregate-only territory payload builds map without account pins', () => {
  const aggregatePayload = {
    branches: [
      {
        id: 1,
        name: 'Davao City Branch',
        lat: 7.19,
        lng: 125.45,
        managerName: 'Ana',
        activeAccounts: 2,
        portfolioBalance: 1500,
        overdueExposure: 1000,
      },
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
        activeAccounts: 2,
        portfolioBalance: 1500,
        overdueExposure: 1000,
        parPct: 66.7,
      },
    ],
    accounts: [],
  };
  const view = buildOrgNetworkMapView({
    payload: aggregatePayload,
    mode: 'risk',
    branchId: 'all',
  });
  assert.ok(view.markers.some((m) => String(m.id).startsWith('net-hub-')));
  assert.ok(view.circles.length);
  assert.equal(view.tableRows[0].parLabel, '66.7%');
  assert.equal(JSON.stringify(view).includes('High Risk'), false);
});
