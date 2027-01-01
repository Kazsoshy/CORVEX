-- Customer portal can refer a new or other person to a chosen sales agent.
-- Extends purchase_requests; does not create a parallel lead table.

ALTER TABLE purchase_requests
  ADD COLUMN IF NOT EXISTS request_type VARCHAR(20);

ALTER TABLE purchase_requests
  ADD COLUMN IF NOT EXISTS referred_full_name VARCHAR(160);

ALTER TABLE purchase_requests
  ADD COLUMN IF NOT EXISTS referred_phone VARCHAR(30);

ALTER TABLE purchase_requests
  ADD COLUMN IF NOT EXISTS referred_address TEXT;

ALTER TABLE purchase_requests
  ADD COLUMN IF NOT EXISTS referred_customer_id INTEGER REFERENCES customers(customer_id) ON DELETE SET NULL;

UPDATE purchase_requests
SET request_type = CASE
  WHEN notes ILIKE '[Assistance]%' THEN 'assistance'
  ELSE 'purchase'
END
WHERE request_type IS NULL;

ALTER TABLE purchase_requests
  ALTER COLUMN request_type SET DEFAULT 'purchase';

UPDATE purchase_requests
SET request_type = 'purchase'
WHERE request_type IS NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'purchase_requests_request_type_check'
  ) THEN
    ALTER TABLE purchase_requests
      ADD CONSTRAINT purchase_requests_request_type_check
      CHECK (request_type IN ('purchase', 'assistance', 'referral'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_purchase_requests_referred_customer
  ON purchase_requests (referred_customer_id)
  WHERE referred_customer_id IS NOT NULL;
