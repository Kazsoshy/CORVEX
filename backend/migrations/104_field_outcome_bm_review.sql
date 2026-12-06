-- Field outcome BM review: notification priority + follow-up acknowledgement.
-- Additive only. No destructive SQL.

ALTER TABLE notifications
  ADD COLUMN IF NOT EXISTS priority VARCHAR(20) NOT NULL DEFAULT 'normal';

ALTER TABLE field_activity_reports
  ADD COLUMN IF NOT EXISTS acknowledged_by INTEGER;

ALTER TABLE field_activity_reports
  ADD COLUMN IF NOT EXISTS acknowledged_at TIMESTAMPTZ;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'field_activity_reports_acknowledged_by_fkey'
  ) THEN
    ALTER TABLE field_activity_reports
      ADD CONSTRAINT field_activity_reports_acknowledged_by_fkey
      FOREIGN KEY (acknowledged_by) REFERENCES users(id) ON DELETE SET NULL;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_notifications_user_priority_unread
  ON notifications (user_id, priority)
  WHERE status = 'Unread';

CREATE INDEX IF NOT EXISTS idx_far_follow_up_ack_open
  ON field_activity_reports (follow_up_status, follow_up_reason, acknowledged_at)
  WHERE follow_up_status = 'open'
    AND follow_up_reason IN ('bm_review', 'dispute_hold')
    AND COALESCE(is_superseded, false) = false;
