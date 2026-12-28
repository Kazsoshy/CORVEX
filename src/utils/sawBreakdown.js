import { formatCurrency } from './formatters.js';

export function finite(value) {
  if (value == null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function round2(n) {
  return Math.round(Number(n) * 100) / 100;
}

function round3(n) {
  return Math.round(Number(n) * 1000) / 1000;
}

export function hasStoredFactors(row) {
  return [
    'outstanding_balance',
    'days_overdue',
    'distance_km',
    'balance_norm',
    'days_norm',
    'distance_norm',
    'weight_balance',
    'weight_days',
    'weight_distance',
  ].every((key) => finite(row?.[key]) != null);
}

export function recomputedScore(row) {
  if (!hasStoredFactors(row)) return null;
  return round3(
    Number(row.weight_balance) * Number(row.balance_norm)
    + Number(row.weight_days) * Number(row.days_norm)
    + Number(row.weight_distance) * Number(row.distance_norm)
  );
}

export function scoreMatchesStoredFactors(row) {
  const next = recomputedScore(row);
  const stored = finite(row?.score);
  if (next == null || stored == null) return null;
  return Math.abs(next - stored) < 0.0005;
}

function expectedNorms(row) {
  const maxBalance = finite(row?.cohort_max_balance);
  const maxDays = finite(row?.cohort_max_days);
  const minDistance = finite(row?.cohort_min_distance);
  const balance = finite(row?.outstanding_balance);
  const days = finite(row?.days_overdue);
  const distance = finite(row?.distance_km);
  if ([maxBalance, maxDays, minDistance, balance, days, distance].some((n) => n == null)) return null;
  return {
    balance_norm: maxBalance > 0 ? round2(balance / maxBalance) : 0,
    days_norm: maxDays > 0 ? round2(days / maxDays) : 0,
    distance_norm: distance > 0 && minDistance > 0 ? round2(minDistance / distance) : 0,
  };
}

export function normsMatchCohort(row) {
  const expected = expectedNorms(row);
  if (!expected || !hasStoredFactors(row)) return null;
  return ['balance_norm', 'days_norm', 'distance_norm'].every(
    (key) => Math.abs(expected[key] - Number(row[key])) < 0.001
  );
}

export function formatSavedMoney(value) {
  const n = finite(value);
  if (n == null) return '—';
  return formatCurrency(n);
}

function weightedPts(weight, norm) {
  if (!Number.isFinite(Number(weight)) || !Number.isFinite(Number(norm))) return null;
  return Math.round(Number(weight) * Number(norm) * 1000) / 1000;
}

export function buildRankExplanation(row) {
  if (!hasStoredFactors(row)) {
    return 'Saved factor values are incomplete for this row. Recompute org SAW to refresh the breakdown.';
  }
  const parts = [
    {
      key: 'balance',
      label: 'Balance',
      why: 'Higher unpaid balance raises priority',
      raw: formatSavedMoney(row.outstanding_balance),
      norm: Number(row.balance_norm),
      weight: Number(row.weight_balance),
      pts: weightedPts(row.weight_balance, row.balance_norm),
    },
    {
      key: 'days',
      label: 'Days overdue',
      why: 'More days past due raises priority',
      raw: finite(row.days_overdue) == null ? '—' : `${Math.round(Number(row.days_overdue))} day${Math.round(Number(row.days_overdue)) === 1 ? '' : 's'}`,
      norm: Number(row.days_norm),
      weight: Number(row.weight_days),
      pts: weightedPts(row.weight_days, row.days_norm),
    },
    {
      key: 'distance',
      label: 'Distance',
      why: 'Closer to the branch raises priority',
      raw: finite(row.distance_km) == null ? '—' : `${Number(row.distance_km).toFixed(2)} km`,
      norm: Number(row.distance_norm),
      weight: Number(row.weight_distance),
      pts: weightedPts(row.weight_distance, row.distance_norm),
    },
  ];
  const strongest = [...parts]
    .filter((p) => p.pts != null)
    .sort((a, b) => b.pts - a.pts)[0];
  const score = finite(row.score);
  const ranking = row.ranking ?? row.rank;
  const rank = ranking != null ? `#${ranking}` : '—';
  const lead = strongest
    ? `Rank ${rank} mainly from ${strongest.label.toLowerCase()} (${strongest.pts.toFixed(3)} of ${(score || 0).toFixed(3)}).`
    : `Rank ${rank} from the 40/30/30 preference score.`;
  return { lead, parts, score, matches: scoreMatchesStoredFactors(row) };
}
