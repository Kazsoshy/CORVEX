-- Customer map-pin verification + inter-branch transport availability flag.
-- Non-destructive; extends existing customers / inventory_transfers.

ALTER TABLE customers
  ADD COLUMN IF NOT EXISTS location_verified BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE customers
  ADD COLUMN IF NOT EXISTS location_verified_at TIMESTAMP;

ALTER TABLE customers
  ADD COLUMN IF NOT EXISTS location_verified_by INTEGER REFERENCES users(id);

COMMENT ON COLUMN customers.location_verified IS
  'True when Branch Manager / Operating Manager confirmed the map pin matches the registered address.';

-- Existing pins were already used for routes; treat them as verified until moved.
UPDATE customers
SET location_verified = TRUE,
    location_verified_at = COALESCE(location_verified_at, CURRENT_TIMESTAMP)
WHERE location_verified = FALSE
  AND latitude IS NOT NULL
  AND longitude IS NOT NULL;

ALTER TABLE inventory_transfers
  ADD COLUMN IF NOT EXISTS transport_available BOOLEAN NOT NULL DEFAULT TRUE;

COMMENT ON COLUMN inventory_transfers.transport_available IS
  'False when the requesting branch has no delivery truck for the expected date; managers must arrange alternatives before shipping.';
