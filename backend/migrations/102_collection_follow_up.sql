-- Collection follow-up fields (PTP / Not Available / BM review).
-- Additive only. Unique 102_ prefix.

ALTER TABLE field_activity_reports
  ADD COLUMN IF NOT EXISTS promise_date DATE,
  ADD COLUMN IF NOT EXISTS promised_amount NUMERIC(12, 2),
  ADD COLUMN IF NOT EXISTS next_visit_date DATE,
  ADD COLUMN IF NOT EXISTS follow_up_reason VARCHAR(30),
  ADD COLUMN IF NOT EXISTS not_available_count INTEGER,
  ADD COLUMN IF NOT EXISTS follow_up_status VARCHAR(20) NOT NULL DEFAULT 'open',
  ADD COLUMN IF NOT EXISTS sales_invoice_id INTEGER;

COMMENT ON COLUMN field_activity_reports.promise_date IS 'PTP promised pay date (first-class; not only remarks).';
COMMENT ON COLUMN field_activity_reports.promised_amount IS 'PTP promised amount.';
COMMENT ON COLUMN field_activity_reports.next_visit_date IS 'Earliest date this customer may return to SAW/dispatch.';
COMMENT ON COLUMN field_activity_reports.follow_up_reason IS 'ptp | retry | bm_review | dispute_hold';
COMMENT ON COLUMN field_activity_reports.not_available_count IS 'Running NA count for customer at time of this outcome.';
COMMENT ON COLUMN field_activity_reports.follow_up_status IS 'open | kept | broken | resolved';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'field_activity_reports_follow_up_reason_check'
  ) THEN
    ALTER TABLE field_activity_reports
      ADD CONSTRAINT field_activity_reports_follow_up_reason_check
      CHECK (
        follow_up_reason IS NULL
        OR follow_up_reason IN ('ptp', 'retry', 'bm_review', 'dispute_hold')
      );
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'field_activity_reports_follow_up_status_check'
  ) THEN
    ALTER TABLE field_activity_reports
      ADD CONSTRAINT field_activity_reports_follow_up_status_check
      CHECK (follow_up_status IN ('open', 'kept', 'broken', 'resolved'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_far_follow_up_open
  ON field_activity_reports (customer_id, follow_up_status, next_visit_date)
  WHERE follow_up_status = 'open' AND next_visit_date IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_far_follow_up_bm
  ON field_activity_reports (follow_up_reason, follow_up_status, created_at DESC)
  WHERE follow_up_reason IN ('bm_review', 'dispute_hold') AND follow_up_status = 'open';

-- Per-customer / invoice Not Available counter for collection follow-up.
CREATE TABLE IF NOT EXISTS collection_follow_up_counters (
  customer_id INTEGER NOT NULL REFERENCES customers(customer_id) ON DELETE CASCADE,
  sales_invoice_id INTEGER REFERENCES sales_invoices(sales_invoices_id) ON DELETE SET NULL,
  not_available_count INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (customer_id)
);

ALTER TABLE collection_follow_up_counters
  ADD COLUMN IF NOT EXISTS sales_invoice_id INTEGER REFERENCES sales_invoices(sales_invoices_id) ON DELETE SET NULL;

-- Branch defaults for follow-up timing (configurable; code falls back to these values).
ALTER TABLE branches
  ADD COLUMN IF NOT EXISTS collection_retry_days INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS collection_max_not_available INTEGER NOT NULL DEFAULT 3,
  ADD COLUMN IF NOT EXISTS collection_ptp_grace_days INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS collection_ptp_max_days_ahead INTEGER NOT NULL DEFAULT 7;

COMMENT ON COLUMN branches.collection_retry_days IS 'Business days before Not Available returns to SAW (default 1).';
COMMENT ON COLUMN branches.collection_max_not_available IS 'NA attempts before bm_review (default 3).';
COMMENT ON COLUMN branches.collection_ptp_grace_days IS 'Days after promise_date before broken promise (default 1).';
COMMENT ON COLUMN branches.collection_ptp_max_days_ahead IS 'Max days ahead allowed for PTP date (default 7).';

-- Best-effort backfill PTP date/amount from remarks text.
UPDATE field_activity_reports
SET promise_date = COALESCE(
  promise_date,
  CASE
    WHEN remarks ~* 'Promised pay date:\s*(\d{4}-\d{2}-\d{2})'
    THEN (regexp_match(remarks, 'Promised pay date:\s*(\d{4}-\d{2}-\d{2})', 'i'))[1]::date
    ELSE NULL
  END
),
promised_amount = COALESCE(
  promised_amount,
  CASE
    WHEN remarks ~* 'Promised amount \(monthly\):\s*([0-9]+(?:\.[0-9]+)?)'
    THEN (regexp_match(remarks, 'Promised amount \(monthly\):\s*([0-9]+(?:\.[0-9]+)?)', 'i'))[1]::numeric
    ELSE NULL
  END
),
follow_up_reason = COALESCE(
  follow_up_reason,
  CASE
    WHEN activity_type = 'Promise to Pay' THEN 'ptp'
    WHEN activity_type = 'Customer Not Available' THEN 'retry'
    WHEN activity_type = 'Customer Refused' AND remarks ~* 'Disputes amount' THEN 'dispute_hold'
    WHEN activity_type IN ('Customer Refused', 'No Payment') THEN 'bm_review'
    ELSE NULL
  END
),
next_visit_date = COALESCE(
  next_visit_date,
  CASE
    WHEN activity_type = 'Promise to Pay'
      AND remarks ~* 'Promised pay date:\s*(\d{4}-\d{2}-\d{2})'
    THEN (regexp_match(remarks, 'Promised pay date:\s*(\d{4}-\d{2}-\d{2})', 'i'))[1]::date
    ELSE NULL
  END
)
WHERE activity_type IN ('Promise to Pay', 'Customer Not Available', 'Customer Refused', 'No Payment')
  AND (
    promise_date IS NULL
    OR promised_amount IS NULL
    OR follow_up_reason IS NULL
    OR next_visit_date IS NULL
  );
