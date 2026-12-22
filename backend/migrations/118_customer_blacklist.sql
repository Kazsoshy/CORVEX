-- REQ-PAY-08: Branch Manager blacklist flag blocks new credit arrangements
-- until a manager clears it (manager approval = clear / re-admit).

ALTER TABLE customer_credit_info
  ADD COLUMN IF NOT EXISTS is_blacklisted BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE customer_credit_info
  ADD COLUMN IF NOT EXISTS blacklisted_at TIMESTAMPTZ;

ALTER TABLE customer_credit_info
  ADD COLUMN IF NOT EXISTS blacklisted_by INTEGER REFERENCES users(id) ON DELETE SET NULL;

ALTER TABLE customer_credit_info
  ADD COLUMN IF NOT EXISTS blacklist_reason TEXT;

CREATE INDEX IF NOT EXISTS idx_customer_credit_info_blacklisted
  ON customer_credit_info (is_blacklisted)
  WHERE is_blacklisted = TRUE;
