/** Mirrors backend/lib/fieldVisitStatuses.js for Sales Agent UI. */

export const FIELD_VISIT_STATUSES = [
  'Pending',
  'Pending Visit',
  'Scheduled',
  'In Progress',
  'Visited',
  'Follow-up Required',
  'Unsuccessful Visit',
  'Completed',
  'Cancelled',
];

export const ACTIVE_FIELD_VISIT_STATUSES = [
  'Pending',
  'Pending Visit',
  'Scheduled',
  'In Progress',
  'Follow-up Required',
];

export const CLOSED_FIELD_VISIT_STATUSES = [
  'Visited',
  'Unsuccessful Visit',
  'Completed',
  'Cancelled',
];

export function isActiveFieldVisitStatus(status) {
  return ACTIVE_FIELD_VISIT_STATUSES.includes(String(status || '').trim());
}

export function isClosedFieldVisitStatus(status) {
  return CLOSED_FIELD_VISIT_STATUSES.includes(String(status || '').trim());
}
