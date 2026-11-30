-- 093_customer_payment_due_day.sql
-- BM-set monthly payment due day (1–28) for installment customers.
-- Stored on customer_credit_info; audited on credit_investigations approval.

ALTER TABLE customer_credit_info
  ADD COLUMN IF NOT EXISTS payment_due_day SMALLINT;

ALTER TABLE credit_investigations
  ADD COLUMN IF NOT EXISTS approved_payment_due_day SMALLINT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'customer_credit_info_payment_due_day_check'
  ) THEN
    ALTER TABLE customer_credit_info
      ADD CONSTRAINT customer_credit_info_payment_due_day_check
      CHECK (payment_due_day IS NULL OR (payment_due_day BETWEEN 1 AND 28));
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'credit_investigations_approved_payment_due_day_check'
  ) THEN
    ALTER TABLE credit_investigations
      ADD CONSTRAINT credit_investigations_approved_payment_due_day_check
      CHECK (
        approved_payment_due_day IS NULL
        OR (approved_payment_due_day BETWEEN 1 AND 28)
      );
  END IF;
END $$;
