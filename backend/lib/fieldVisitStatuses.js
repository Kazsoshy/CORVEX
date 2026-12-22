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
