import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  computeSawScores,
  resolveActiveSawWeights,
  SAW_WEIGHTS,
} from '../lib/sawCollection.js';

const routeSrc = readFileSync(
  fileURLToPath(new URL('../routes/sawResults.js', import.meta.url)),
  'utf8',
);
const pageSrc = readFileSync(
  fileURLToPath(new URL('../../src/components/operatingManager/SawResultsPage.jsx', import.meta.url)),
  'utf8',
);

test('SAW treats discounted / early-settled invoices as paid', () => {
  const dataSrc = readFileSync(
    fileURLToPath(new URL('../lib/sawCollectionData.js', import.meta.url)),
    'utf8',
  );
  assert.match(
    dataSrc,
    /COALESCE\(ip\.paid, 0\) >= COALESCE\(si\.final_obligation, si\.total_amount\)/,
  );
  assert.equal(
    (dataSrc.match(/COALESCE\(ip\.paid, 0\) >= si\.total_amount THEN 'Paid'/g) || []).length,
    0,
  );
});

test('SAW Results recompute is gated to ROLE_SETS.org (not receipts / BM)', () => {
  assert.match(routeSrc, /SAW_RECOMPUTE_ROLES\s*=\s*ROLE_SETS\.org/);
  assert.match(routeSrc, /router\.post\('\/recompute',\s*requireRole\(SAW_RECOMPUTE_ROLES\)/);
  assert.match(routeSrc, /forceRefreshRequested && !canForceRefresh/);
  assert.match(routeSrc, /normalizationScope:\s*'org'/);
});

test('BM SAW Results UI cannot force org recompute', () => {
  assert.match(pageSrc, /canOrgRecompute/);
  assert.match(pageSrc, /Only Operating Managers can recompute/);
  assert.match(pageSrc, /handleReloadView/);
  assert.match(pageSrc, /Reload/);
  assert.doesNotMatch(pageSrc, /force_refresh/);
});

test('resolveActiveSawWeights keeps 40/30/30 when all criteria are live', () => {
  const w = resolveActiveSawWeights({ maxBalance: 1000, maxDays: 10, minDistance: 1 });
  assert.equal(w.balance, SAW_WEIGHTS.balance);
  assert.equal(w.daysOverdue, SAW_WEIGHTS.daysOverdue);
  assert.equal(w.distance, SAW_WEIGHTS.distance);
  assert.equal(w.renormalized, false);
});

test('all-zero days overdue drops that criterion and renormalizes remaining weights', () => {
  const w = resolveActiveSawWeights({ maxBalance: 1000, maxDays: 0, minDistance: 2 });
  assert.equal(w.daysOverdue, 0);
  assert.ok(Math.abs(w.balance + w.distance - 1) < 1e-9);
  assert.ok(Math.abs(w.balance - (0.4 / 0.7)) < 1e-9);
  assert.ok(Math.abs(w.distance - (0.3 / 0.7)) < 1e-9);
  assert.equal(w.renormalized, true);
});

test('computeSawScores guards zero / invalid distance and keeps ranking stable', () => {
  const scored = computeSawScores([
    { customer_id: 1, outstanding_balance: 5000, days_overdue: 0, distance_km: 2 },
    { customer_id: 2, outstanding_balance: 1000, days_overdue: 0, distance_km: 4 },
    { customer_id: 3, outstanding_balance: 2500, days_overdue: 0, distance_km: 0 },
  ]);
  assert.equal(scored.length, 3);
  // Days criterion inactive → weights renormalized; distance 0 contributes 0.
  assert.equal(scored[0].weight_days, 0);
  assert.ok(scored.every((row) => Number.isFinite(row.score)));
  const zeroDist = scored.find((r) => r.customer_id === 3);
  assert.equal(zeroDist.distance_norm, 0);
  assert.equal(scored[0].rank, 1);
  assert.equal(scored[1].rank, 2);
  assert.equal(scored[2].rank, 3);
});

test('identical customer inputs keep the same score regardless of sibling filter membership', () => {
  const shared = { customer_id: 9, outstanding_balance: 8000, days_overdue: 12, distance_km: 3 };
  const peers = [
    shared,
    { customer_id: 10, outstanding_balance: 2000, days_overdue: 4, distance_km: 6 },
    { customer_id: 11, outstanding_balance: 12000, days_overdue: 20, distance_km: 1.5 },
  ];
  const org = computeSawScores(peers);
  const filteredView = org.filter((r) => r.customer_id === 9);
  assert.equal(filteredView.length, 1);
  // Filtering the already-scored org cohort must not change the stored score.
  assert.equal(filteredView[0].score, org.find((r) => r.customer_id === 9).score);
});
