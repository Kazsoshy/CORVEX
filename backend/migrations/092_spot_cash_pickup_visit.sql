-- 092_spot_cash_pickup_visit.sql
-- Link each Spot Cash Cash pickup to an explicit Collection visit / invoice.
-- Regular SAW Collection stays one-per-customer-day (sales_invoice_id IS NULL).
-- Invoice-specific Spot Cash stops may exist the same day without collapsing
-- multiple awaiting pickups onto one unrelated Completed visit.

ALTER TABLE field_visits
  ADD COLUMN IF NOT EXISTS sales_invoice_id INTEGER;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'field_visits_sales_invoice_id_fkey'
  ) THEN
    ALTER TABLE field_visits
      ADD CONSTRAINT field_visits_sales_invoice_id_fkey
      FOREIGN KEY (sales_invoice_id)
      REFERENCES sales_invoices(sales_invoices_id)
      ON DELETE SET NULL;
  END IF;
END $$;

ALTER TABLE sales_invoices
  ADD COLUMN IF NOT EXISTS spot_cash_pickup_visit_id INTEGER;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'sales_invoices_spot_cash_pickup_visit_id_fkey'
  ) THEN
    ALTER TABLE sales_invoices
      ADD CONSTRAINT sales_invoices_spot_cash_pickup_visit_id_fkey
      FOREIGN KEY (spot_cash_pickup_visit_id)
      REFERENCES field_visits(visit_id)
      ON DELETE SET NULL;
  END IF;
END $$;

-- Replace broad unique day index with partial: general Collection only.
DROP INDEX IF EXISTS uq_field_visits_collection_customer_day;

CREATE UNIQUE INDEX IF NOT EXISTS uq_field_visits_collection_customer_day
  ON field_visits (customer_id, scheduled_date)
  WHERE visit_type = 'Collection' AND sales_invoice_id IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_field_visits_collection_spot_cash_invoice
  ON field_visits (sales_invoice_id)
  WHERE visit_type = 'Collection' AND sales_invoice_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_sales_invoices_spot_cash_pickup_visit
  ON sales_invoices (spot_cash_pickup_visit_id)
  WHERE spot_cash_pickup_visit_id IS NOT NULL;
