-- Long overdue monitoring on the existing per-customer follow-up row.
ALTER TABLE collection_follow_up_counters
  ADD COLUMN IF NOT EXISTS monitoring_status VARCHAR(20),
  ADD COLUMN IF NOT EXISTS overdue_reason VARCHAR(120),
  ADD COLUMN IF NOT EXISTS reason_recorded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS reason_recorded_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS monitoring_started_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS monitoring_closed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS monitoring_history JSONB NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE collection_follow_up_counters
  DROP CONSTRAINT IF EXISTS collection_follow_up_counters_monitoring_status_check;
ALTER TABLE collection_follow_up_counters
  ADD CONSTRAINT collection_follow_up_counters_monitoring_status_check
  CHECK (monitoring_status IS NULL OR monitoring_status IN ('open', 'closed'));

CREATE INDEX IF NOT EXISTS idx_follow_up_counters_monitoring_open
  ON collection_follow_up_counters (monitoring_status)
  WHERE monitoring_status = 'open';
