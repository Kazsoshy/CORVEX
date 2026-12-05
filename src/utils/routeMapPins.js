import { brand, brandDark } from '../theme/palette.js';

/** Shared route-map pin colors (Collector + Branch Manager). */
export const ROUTE_MAP_PIN = {
  pending: brand,
  selected: brandDark,
  collected: '#10b981',
  earlySettlement: '#047857',
  partial: '#d97706',
  promiseToPay: '#2563eb',
  noCash: '#94a3b8',
  depot: '#0f766e',
};

/**
 * Resolve pin kind from visit status / outcome (and light legacy heuristics).
 * @returns {'pending'|'collected'|'earlySettlement'|'partial'|'promiseToPay'|'noCash'}
 */
export function resolveRouteMapPinKind({
  status,
  visitOutcome,
  visitRemarks,
  earlySettlement = false,
} = {}) {
  const done = String(status || '').trim().toLowerCase() === 'completed';
  if (!done) return 'pending';

  const outcome = String(visitOutcome || '').trim().toLowerCase();
  const remarks = String(visitRemarks || '');

  if (
    earlySettlement
    || outcome === 'early settlement'
    || outcome === 'settled in full'
    || /early settlement/i.test(remarks)
  ) {
    return 'earlySettlement';
  }

  if (
    outcome === 'promise to pay'
    || outcome.includes('promise')
    || /promised pay date/i.test(remarks)
  ) {
    return 'promiseToPay';
  }

  if (outcome === 'partial' || outcome.includes('partial')) {
    return 'partial';
  }

  if (
    outcome === 'collected'
    || outcome === 'paid'
  ) {
    return 'collected';
  }

  if (
    outcome === 'no payment'
    || outcome === 'customer unavailable'
    || outcome === 'customer not available'
    || outcome === 'rescheduled'
    || outcome === 'other'
    || outcome.includes('refus')
  ) {
    return 'noCash';
  }

  // Completed without a clear cash outcome — treat as closed no-cash.
  if (outcome) return 'noCash';
  return 'collected';
}

export function routeMapPinColor(kind, { selected = false } = {}) {
  if (selected) return ROUTE_MAP_PIN.selected;
  return ROUTE_MAP_PIN[kind] || ROUTE_MAP_PIN.pending;
}

/**
 * Plain-language line under Visit Status, e.g. "Completed · Paid partial".
 * Returns null when the stop is still pending.
 */
export function routeMapCompletionSummary(stopOrFields = {}) {
  const kind = resolveRouteMapPinKind(stopOrFields);
  if (kind === 'pending') return null;
  if (kind === 'collected') return 'Completed · Paid in full';
  if (kind === 'earlySettlement') return 'Completed · Settled in full (early discount)';
  if (kind === 'partial') return 'Completed · Paid partial';
  if (kind === 'promiseToPay') return 'Completed · Promise to pay';
  if (kind === 'noCash') {
    const outcome = String(stopOrFields.visitOutcome || '').trim().toLowerCase();
    if (outcome.includes('unavailable') || outcome.includes('not available')) {
      return 'Completed · Customer not available';
    }
    if (outcome.includes('refus')) return 'Completed · Refused';
    if (outcome === 'rescheduled') return 'Completed · Rescheduled';
    return 'Completed · No payment';
  }
  return 'Completed';
}

/** Legend rows shown under Collector / BM route maps. */
export const ROUTE_MAP_LEGEND_ITEMS = [
  { key: 'pending', color: ROUTE_MAP_PIN.pending, label: 'Not completed' },
  { key: 'collected', color: ROUTE_MAP_PIN.collected, label: 'Collected · Paid in full' },
  { key: 'earlySettlement', color: ROUTE_MAP_PIN.earlySettlement, label: 'Settled in full (early discount)' },
  { key: 'partial', color: ROUTE_MAP_PIN.partial, label: 'Paid partial' },
  { key: 'promiseToPay', color: ROUTE_MAP_PIN.promiseToPay, label: 'Promise to pay' },
  { key: 'noCash', color: ROUTE_MAP_PIN.noCash, label: 'No payment / unavailable / refused' },
];
