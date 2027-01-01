-- Inbound inter-branch inventory requests on existing inventory_transfers (FR-22…25 / REQ-INV-03).
-- Adds initiation_kind so a requesting branch can pull stock from a supplying branch.
-- Widens transfer status to include Cancelled. Non-destructive.

ALTER TABLE inventory_transfers
  ADD COLUMN IF NOT EXISTS initiation_kind VARCHAR(20) NOT NULL DEFAULT 'outbound';

DO $do$
DECLARE
  cname text;
BEGIN
  SELECT conname INTO cname
  FROM pg_constraint
  WHERE conrelid = 'inventory_transfers'::regclass
    AND contype = 'c'
    AND conname = 'inventory_transfers_initiation_kind_check';
  IF cname IS NULL THEN
    ALTER TABLE inventory_transfers
      ADD CONSTRAINT inventory_transfers_initiation_kind_check
      CHECK (initiation_kind IN ('outbound', 'request'));
  END IF;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END
$do$;

DO $do$
DECLARE
  cname text;
BEGIN
  SELECT conname INTO cname
  FROM pg_constraint
  WHERE conrelid = 'inventory_transfers'::regclass
    AND contype = 'c'
    AND conname = 'inventory_transfers_status_check';
  IF cname IS NOT NULL THEN
    EXECUTE format('ALTER TABLE inventory_transfers DROP CONSTRAINT %I', cname);
  END IF;
  ALTER TABLE inventory_transfers
    ADD CONSTRAINT inventory_transfers_status_check
    CHECK (status IN (
      'Pending Approval', 'Submitted', 'Approved', 'Shipped',
      'Received', 'Completed', 'Rejected', 'Cancelled'
    ));
EXCEPTION
  WHEN duplicate_object THEN NULL;
END
$do$;

CREATE INDEX IF NOT EXISTS idx_inventory_transfers_initiation_kind
  ON inventory_transfers (initiation_kind, status);
