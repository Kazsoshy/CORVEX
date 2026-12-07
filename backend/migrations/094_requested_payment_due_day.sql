-- 094_requested_payment_due_day.sql
-- Customer/SA suggested monthly payment due day (1–28) on credit investigation.
-- BM still sets the approved day on Approve (may keep or change the suggestion).

ALTER TABLE credit_investigations
  ADD COLUMN IF NOT EXISTS requested_payment_due_day SMALLINT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'credit_investigations_requested_payment_due_day_check'
  ) THEN
    ALTER TABLE credit_investigations
      ADD CONSTRAINT credit_investigations_requested_payment_due_day_check
      CHECK (
        requested_payment_due_day IS NULL
        OR (requested_payment_due_day BETWEEN 1 AND 28)
      );
  END IF;
END $$;
