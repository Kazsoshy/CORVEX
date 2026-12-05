BEGIN;

ALTER TABLE collection_payment
  ADD COLUMN IF NOT EXISTS early_settlement_discount DECIMAL(12,2),
  ADD COLUMN IF NOT EXISTS early_settlement_invoice_id INTEGER REFERENCES sales_invoices(sales_invoices_id);

COMMIT;
