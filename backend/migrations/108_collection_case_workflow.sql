-- Collection case workflow (Needs decision / Hold / Return visit / Close).
-- Additive only. Unique 108_ prefix. No destructive SQL.

ALTER TABLE field_activity_reports
  ADD COLUMN IF NOT EXISTS assignee_collector_id INTEGER,
  ADD COLUMN IF NOT EXISTS excluded_collector_id INTEGER,
  ADD COLUMN IF NOT EXISTS review_by DATE,
  ADD COLUMN IF NOT EXISTS balance_checked BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS closing_reason VARCHAR(60);

COMMENT ON COLUMN field_activity_reports.assignee_collector_id IS 'Collector who may see this case on Recommended (Return visit / Send another).';
COMMENT ON COLUMN field_activity_reports.excluded_collector_id IS 'Collector excluded from this account until case closes (hostile / send-another).';
COMMENT ON COLUMN field_activity_reports.review_by IS 'BM review-by date for on-hold cases (not a SAW return date).';
COMMENT ON COLUMN field_activity_reports.balance_checked IS 'Dispute cases require true before Return / Send / Close.';
COMMENT ON COLUMN field_activity_reports.closing_reason IS 'Fixed closing reason when follow_up_status becomes resolved via Close.';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'field_activity_reports_assignee_collector_id_fkey'
  ) THEN
    ALTER TABLE field_activity_reports
      ADD CONSTRAINT field_activity_reports_assignee_collector_id_fkey
      FOREIGN KEY (assignee_collector_id) REFERENCES users(id) ON DELETE SET NULL;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'field_activity_reports_excluded_collector_id_fkey'
  ) THEN
    ALTER TABLE field_activity_reports
      ADD CONSTRAINT field_activity_reports_excluded_collector_id_fkey
      FOREIGN KEY (excluded_collector_id) REFERENCES users(id) ON DELETE SET NULL;
  END IF;
END $$;

-- Expand follow_up_reason to include return_visit (refusal return / send-another).
ALTER TABLE field_activity_reports
  DROP CONSTRAINT IF EXISTS field_activity_reports_follow_up_reason_check;

ALTER TABLE field_activity_reports
  ADD CONSTRAINT field_activity_reports_follow_up_reason_check
  CHECK (
    follow_up_reason IS NULL
    OR follow_up_reason IN ('ptp', 'retry', 'bm_review', 'dispute_hold', 'return_visit')
  );

CREATE INDEX IF NOT EXISTS idx_far_follow_up_return_visit
  ON field_activity_reports (assignee_collector_id, next_visit_date, follow_up_status)
  WHERE follow_up_reason = 'return_visit'
    AND follow_up_status = 'open'
    AND COALESCE(is_superseded, false) = false;

CREATE INDEX IF NOT EXISTS idx_far_follow_up_excluded_collector
  ON field_activity_reports (excluded_collector_id)
  WHERE excluded_collector_id IS NOT NULL
    AND follow_up_status = 'open'
    AND COALESCE(is_superseded, false) = false;

ALTER TABLE branches
  ADD COLUMN IF NOT EXISTS collection_bm_response_days INTEGER NOT NULL DEFAULT 2;

COMMENT ON COLUMN branches.collection_bm_response_days IS
  'Business days before undecided / on-hold collection cases escalate to OM (default 2).';
