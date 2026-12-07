-- Freeze why a Collection stop was published (pre-visit outstanding + visit reasons).
-- Completed Route must not rewrite these after payment / follow-up outcomes.

ALTER TABLE field_visits
  ADD COLUMN IF NOT EXISTS dispatch_snapshot_json JSONB NOT NULL DEFAULT '{}'::jsonb;

COMMENT ON COLUMN field_visits.dispatch_snapshot_json IS
  'Pre-visit dispatch snapshot: outstanding_balance, due_date, days_overdue, visit_reasons, follow_up_chip (set at Confirm & Publish).';
