/**
 * SAW (Simple Additive Weighting) — collection visit priority.
 * Matches sawmodel.ipynb: balance 0.40, days overdue 0.30, distance 0.30.
 */

import { hasUsableCustomerCoords } from './customerLocation.js';

const WEIGHT_BALANCE = 0.4;
const WEIGHT_DAYS = 0.3;
const WEIGHT_DISTANCE = 0.3;
const EARTH_RADIUS_KM = 6371;

export const SAW_WEIGHTS = {
  balance: WEIGHT_BALANCE,
  daysOverdue: WEIGHT_DAYS,
  distance: WEIGHT_DISTANCE,
};

function round2(n) {
  return Math.round(Number(n) * 100) / 100;
}

function round3(n) {
  return Math.round(Number(n) * 1000) / 1000;
}

/** Haversine distance in km (branch → customer). */
export function haversineKm(lat1, lon1, lat2, lon2) {
  const p1 = (Number(lat1) * Math.PI) / 180;
  const p2 = (Number(lat2) * Math.PI) / 180;
  const dlat = p2 - p1;
  const dlon = ((Number(lon2) - Number(lon1)) * Math.PI) / 180;
  const a = Math.sin(dlat / 2) ** 2
    + Math.cos(p1) * Math.cos(p2) * Math.sin(dlon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(a));
}

export function manilaDateString(date = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(date);
}

/** Normalize PG date / Date / ISO string to YYYY-MM-DD (Manila calendar day). */
export function toDateOnlyString(value) {
  if (value == null || value === '') return null;
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(value);
  }
  const raw = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(raw)) return raw.slice(0, 10);
  const parsed = new Date(raw);
  if (!Number.isNaN(parsed.getTime())) {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(parsed);
  }
  return null;
}

export function daysOverdueFromDueDate(asOfDateStr, dueDate) {
  const asOf = toDateOnlyString(asOfDateStr);
  const due = toDateOnlyString(dueDate);
  if (!asOf || !due) return 0;
  const asOfMs = new Date(`${asOf}T12:00:00`).getTime();
  const dueMs = new Date(`${due}T12:00:00`).getTime();
  const diff = Math.floor((asOfMs - dueMs) / 86400000);
  return Math.max(0, diff);
}

/** One row per customer — earliest due_date (notebook groupby). */
export function dedupeEarliestDue(rows) {
  const sorted = [...rows].sort(
    (a, b) => new Date(a.due_date) - new Date(b.due_date) || Number(a.customer_id) - Number(b.customer_id)
  );
  const seen = new Map();
  for (const row of sorted) {
    const id = Number(row.customer_id);
    if (!seen.has(id)) seen.set(id, row);
  }
  return [...seen.values()];
}

/**
 * Active criterion weights for one cohort.
 * Manuscript: if a criterion is unused for the whole set (e.g. all days overdue = 0),
 * drop it and renormalize the remaining 40/30/30 shares so they still sum to 1.
 */
export function resolveActiveSawWeights({ maxBalance, maxDays, minDistance }) {
  const activeBalance = Number(maxBalance) > 0;
  const activeDays = Number(maxDays) > 0;
  const activeDistance = Number(minDistance) > 0;
  const raw = {
    balance: activeBalance ? WEIGHT_BALANCE : 0,
    daysOverdue: activeDays ? WEIGHT_DAYS : 0,
    distance: activeDistance ? WEIGHT_DISTANCE : 0,
  };
  const sum = raw.balance + raw.daysOverdue + raw.distance;
  if (sum <= 0) {
    return { balance: 0, daysOverdue: 0, distance: 0, renormalized: true };
  }
  if (activeBalance && activeDays && activeDistance) {
    return {
      balance: WEIGHT_BALANCE,
      daysOverdue: WEIGHT_DAYS,
      distance: WEIGHT_DISTANCE,
      renormalized: false,
    };
  }
  return {
    balance: raw.balance / sum,
    daysOverdue: raw.daysOverdue / sum,
    distance: raw.distance / sum,
    renormalized: true,
  };
}

/**
 * Org-wide (or portfolio) cohort scoring.
 * Normalization maxima/minima come from the supplied row set — callers must pass the
 * same cohort scope they intend to persist (CORVEX SAW Results uses org-wide).
 *
 * @param {Array<{ customer_id, outstanding_balance, days_overdue, distance_km }>} rows
 */
export function computeSawScores(rows) {
  if (!rows.length) return [];

  const maxBalance = Math.max(...rows.map((r) => Number(r.outstanding_balance) || 0), 0);
  const maxDays = Math.max(...rows.map((r) => Number(r.days_overdue) || 0), 0);
  const distances = rows
    .map((r) => Number(r.distance_km))
    .filter((d) => Number.isFinite(d) && d > 0);
  const minDist = distances.length ? Math.min(...distances) : 0;
  const weights = resolveActiveSawWeights({
    maxBalance,
    maxDays,
    minDistance: minDist,
  });

  const scored = rows.map((row) => {
    const balance = Number(row.outstanding_balance);
    const days = Number(row.days_overdue);
    const dist = Number(row.distance_km);
    const balance_norm = maxBalance > 0 && Number.isFinite(balance)
      ? round2(Math.max(0, balance) / maxBalance)
      : 0;
    const days_norm = maxDays > 0 && Number.isFinite(days)
      ? round2(Math.max(0, days) / maxDays)
      : 0;
    // Cost criterion: closer (smaller km) → higher priority. Zero/invalid distance → 0.
    const distance_norm = dist > 0 && minDist > 0
      ? round2(minDist / dist)
      : 0;
    const score = round3(
      weights.balance * balance_norm
      + weights.daysOverdue * days_norm
      + weights.distance * distance_norm
    );
    return {
      ...row,
      balance_norm,
      days_norm,
      distance_norm,
      cohort_max_balance: maxBalance,
      cohort_max_days: maxDays,
      cohort_min_distance: minDist,
      weight_balance: weights.balance,
      weight_days: weights.daysOverdue,
      weight_distance: weights.distance,
      score,
    };
  });

  scored.sort(
    (a, b) => b.score - a.score
      || Number(a.customer_id) - Number(b.customer_id)
  );
  return scored.map((row, index) => ({ ...row, rank: index + 1 }));
}

/**
 * Full notebook pipeline on eligible invoice-level rows.
 */
export function runSawPipeline(eligibleRows, { asOfDate } = {}) {
  const asOf = asOfDate || manilaDateString();
  const deduped = dedupeEarliestDue(eligibleRows);

  const withFeatures = deduped.map((row) => ({
    ...row,
    days_overdue: daysOverdueFromDueDate(asOf, row.due_date),
    distance_km: round3(
      haversineKm(row.branch_lat, row.branch_lon, row.cust_lat, row.cust_lon)
    ),
  }));

  // Final gate: due today + overdue, OR follow-up return (PTP/NA retry due today).
  const kept = withFeatures.filter((r) => r.distance_km > 0 && Number(r.days_overdue) >= 0
    && (Boolean(r.follow_up_return) || dueDateOnOrBefore(r.due_date, asOf)));
  const scored = computeSawScores(kept);
  const meta = new Map(kept.map((k) => [Number(k.customer_id), k]));

  return scored.map((s) => ({
    ...meta.get(Number(s.customer_id)),
    ...s,
    generated_at: asOf,
  }));
}

/**
 * Strictly before work date (overdue only). Kept for callers that need days_overdue > 0.
 */
export function dueDateStrictlyBefore(dueDate, asOfDate) {
  const due = toDateOnlyString(dueDate);
  const asOf = toDateOnlyString(asOfDate);
  if (!due || !asOf) return false;
  return due < asOf;
}

/**
 * SAW dispatch eligibility: due today or overdue (due_date <= work date).
 * Future dues (due after work date) are excluded. Scoring still uses 40/30/30 SAW.
 */
export function dueDateOnOrBefore(dueDate, asOfDate) {
  const due = toDateOnlyString(dueDate);
  const asOf = toDateOnlyString(asOfDate);
  if (!due || !asOf) return false;
  return due <= asOf;
}

function isSawEligibleRow(row, { requireCollectorId, asOfDate } = {}) {
  if (String(row.status) !== 'Active') return false;
  if (Number(row.outstanding_balance) <= 0) return false;
  if (requireCollectorId != null && Number(row.collector_id) !== Number(requireCollectorId)) {
    return false;
  }
  const inv = String(row.invoice_status || row.invoices_status || '');
  if (!['Unpaid', 'Partial'].includes(inv)) return false;
  if (!row.due_date) return false;
  // Open PTP/NA retry return date can pull a customer back even when the next
  // installment due_date is still in the future (balance remains unpaid).
  const followUpReturn = Boolean(row.follow_up_return);
  if (asOfDate && !followUpReturn && !dueDateOnOrBefore(row.due_date, asOfDate)) return false;
  // Exclude precomputed future dues if days_overdue was set oddly; due-today (0) is allowed.
  if (Number.isFinite(Number(row.days_overdue)) && Number(row.days_overdue) < 0) return false;
  if (!hasUsableCustomerCoords(row)) return false;
  if (row.branch_lat == null || row.branch_lon == null) return false;
  return true;
}

/** Filter raw rows like the notebook (before feature engineering). */
export function filterEligibleRows(rows, collectorId, { asOfDate } = {}) {
  return rows.filter((row) => isSawEligibleRow(row, { requireCollectorId: collectorId, asOfDate }));
}

/** Org-wide SAW eligibility (no collector portfolio constraint). */
export function filterOrgEligibleRows(rows, { asOfDate } = {}) {
  return rows.filter((row) => isSawEligibleRow(row, { asOfDate }));
}

/** Suggested amount to collect on this visit from open-invoice sale terms. */
export function amountDueNowFromInvoice(row = {}) {
  const outstanding = Math.max(0, Number(row.outstanding_balance) || 0);
  if (outstanding <= 0) return 0;
  const payType = String(row.pay_type || 'full').trim().toLowerCase();
  if (payType === 'installment' || payType === 'monthly') {
    const monthly = Number(row.monthly_amount);
    if (Number.isFinite(monthly) && monthly > 0) return Math.min(outstanding, monthly);
  }
  return outstanding;
}
