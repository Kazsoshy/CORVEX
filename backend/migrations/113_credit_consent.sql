-- Phase 2: versioned credit / cross-branch data consent on customers + credit investigations.
BEGIN;

ALTER TABLE customers
  ADD COLUMN IF NOT EXISTS credit_consent_acknowledged_at TIMESTAMPTZ;

ALTER TABLE customers
  ADD COLUMN IF NOT EXISTS credit_consent_version VARCHAR(40);

ALTER TABLE credit_investigations
  ADD COLUMN IF NOT EXISTS credit_consent_acknowledged_at TIMESTAMPTZ;

ALTER TABLE credit_investigations
  ADD COLUMN IF NOT EXISTS credit_consent_version VARCHAR(40);

COMMIT;
