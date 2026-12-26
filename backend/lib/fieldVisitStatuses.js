/** Shared field_visits.status vocabulary (collectors + sales agents). */

export const FIELD_VISIT_STATUSES = Object.freeze([
  'Pending',
  'Pending Visit',
  'Scheduled',
  'In Progress',
  'Visited',
  'Follow-up Required',
  'Unsuccessful Visit',
  'Completed',
  'Cancelled',
]);

export const FIELD_VISIT_STATUS_SET = new Set(FIELD_VISIT_STATUSES);

/** Open stops that belong on an active day route. */
export const ACTIVE_FIELD_VISIT_STATUSES = Object.freeze([
  'Pending',
  'Pending Visit',
  'Scheduled',
  'In Progress',
  'Follow-up Required',
]);

export const ACTIVE_FIELD_VISIT_STATUS_SET = new Set(ACTIVE_FIELD_VISIT_STATUSES);

/** Terminal / closed field outcomes — exclude from default route tours. */
export const CLOSED_FIELD_VISIT_STATUSES = Object.freeze([
  'Visited',
  'Unsuccessful Visit',
  'Completed',
  'Cancelled',
]);

export const CLOSED_FIELD_VISIT_STATUS_SET = new Set(CLOSED_FIELD_VISIT_STATUSES);

export function isActiveFieldVisitStatus(status) {
  return ACTIVE_FIELD_VISIT_STATUS_SET.has(String(status || '').trim());
}

export function isClosedFieldVisitStatus(status) {
  return CLOSED_FIELD_VISIT_STATUS_SET.has(String(status || '').trim());
}

export function normalizeFieldVisitStatus(status) {
  const value = String(status || '').trim();
  return FIELD_VISIT_STATUS_SET.has(value) ? value : null;
}

/**
 * Sales Field Visits route preview:
 * Active / missing → open stops only
 * All → every status for that day
 * exact vocabulary value → that status
 */
export function resolveSalesRouteStatusFilter(rawStatus) {
  const value = String(rawStatus || '').trim();
  if (!value || value === 'Active') {
    return { kind: 'active', statuses: [...ACTIVE_FIELD_VISIT_STATUSES] };
  }
  if (value === 'All') {
    return { kind: 'all' };
  }
  const normalized = normalizeFieldVisitStatus(value);
  if (normalized) return { kind: 'exact', status: normalized };
  return { kind: 'active', statuses: [...ACTIVE_FIELD_VISIT_STATUSES] };
}
