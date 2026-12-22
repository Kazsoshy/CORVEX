-- Extend inter-branch delivery statuses + schedule change history (FR-22…25 / REQ-INV-03).
-- Non-destructive: widens CHECK, adds history table, mirrors ensureSchema boot patch.

DO $do$
DECLARE
  cname text;
BEGIN
  SELECT conname INTO cname
  FROM pg_constraint
  WHERE conrelid = 'inventory_transfers'::regclass
    AND contype = 'c'
    AND pg_get_constraintdef(oid) ILIKE '%delivery_status%';
  IF cname IS NOT NULL THEN
    EXECUTE format('ALTER TABLE inventory_transfers DROP CONSTRAINT %I', cname);
  END IF;
  ALTER TABLE inventory_transfers
    ADD CONSTRAINT inventory_transfers_delivery_status_check
    CHECK (delivery_status IN (
      'Pending',
      'Approved',
      'Scheduled',
      'In Transit',
      'Delivered',
      'Delayed',
      'Rejected',
      'Cancelled'
    ));
EXCEPTION
  WHEN duplicate_object THEN NULL;
END
$do$;

-- Align rejected transfers that still show Pending delivery status.
UPDATE inventory_transfers
SET delivery_status = 'Rejected'
WHERE status = 'Rejected'
  AND delivery_status IS DISTINCT FROM 'Rejected';

CREATE TABLE IF NOT EXISTS inventory_transfer_delivery_history (
  history_id SERIAL PRIMARY KEY,
  transfer_id INTEGER NOT NULL REFERENCES inventory_transfers(transfer_id) ON DELETE CASCADE,
  event_type VARCHAR(40) NOT NULL,
  delivery_status VARCHAR(30),
  requested_delivery_date DATE,
  confirmed_delivery_date DATE,
  vehicle_id INTEGER REFERENCES branch_vehicles(vehicle_id),
  transport_available BOOLEAN,
  remarks TEXT,
  changed_by INTEGER REFERENCES users(id),
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_transfer_delivery_history_transfer
  ON inventory_transfer_delivery_history (transfer_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_transfer_delivery_history_created
  ON inventory_transfer_delivery_history (created_at DESC);
