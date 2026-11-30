-- 095_far_followup_edit_used.sql
-- One-shot edit lock after Needs Follow-up / BM reopen: SA may edit once, then wait for BM.

ALTER TABLE field_activity_reports
  ADD COLUMN IF NOT EXISTS followup_edit_used BOOLEAN NOT NULL DEFAULT FALSE;
