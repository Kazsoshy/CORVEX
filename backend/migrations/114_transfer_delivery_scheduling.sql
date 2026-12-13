-- Inter-branch transfer delivery scheduling + branch vehicles (FR-22…25 / REQ-INV-03).
-- Extends inventory_transfers; does not replace stock workflow statuses.

CREATE TABLE IF NOT EXISTS branch_vehicles (
  vehicle_id SERIAL PRIMARY KEY,
  branch_id INTEGER NOT NULL REFERENCES branches(id),
  label VARCHAR(100) NOT NULL,
  plate_number VARCHAR(32),
  vehicle_type VARCHAR(50) NOT NULL DEFAULT 'Delivery Truck',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_branch_vehicles_branch_id
  ON branch_vehicles (branch_id);

CREATE INDEX IF NOT EXISTS idx_branch_vehicles_active
  ON branch_vehicles (branch_id, is_active);

ALTER TABLE inventory_transfers
  ADD COLUMN IF NOT EXISTS requested_delivery_date DATE;

ALTER TABLE inventory_transfers
  ADD COLUMN IF NOT EXISTS confirmed_delivery_date DATE;

ALTER TABLE inventory_transfers
  ADD COLUMN IF NOT EXISTS delivery_status VARCHAR(30) NOT NULL DEFAULT 'Pending';

ALTER TABLE inventory_transfers
  ADD COLUMN IF NOT EXISTS vehicle_id INTEGER REFERENCES branch_vehicles(vehicle_id);

ALTER TABLE inventory_transfers
  ADD COLUMN IF NOT EXISTS source_schedule_confirmed_at TIMESTAMP;

ALTER TABLE inventory_transfers
  ADD COLUMN IF NOT EXISTS source_schedule_confirmed_by INTEGER REFERENCES users(id);

ALTER TABLE inventory_transfers
  ADD COLUMN IF NOT EXISTS destination_schedule_confirmed_at TIMESTAMP;

ALTER TABLE inventory_transfers
  ADD COLUMN IF NOT EXISTS destination_schedule_confirmed_by INTEGER REFERENCES users(id);

ALTER TABLE inventory_transfers
  ADD COLUMN IF NOT EXISTS delivery_schedule_notes TEXT;

ALTER TABLE inventory_transfers
  ADD COLUMN IF NOT EXISTS schedule_updated_at TIMESTAMP;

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
      'Pending', 'Approved', 'Scheduled', 'In Transit', 'Delivered'
    ));
EXCEPTION
  WHEN duplicate_object THEN NULL;
END
$do$;

CREATE INDEX IF NOT EXISTS idx_inventory_transfers_vehicle_date
  ON inventory_transfers (vehicle_id, confirmed_delivery_date)
  WHERE vehicle_id IS NOT NULL
    AND delivery_status IN ('Pending', 'Approved', 'Scheduled', 'In Transit');

CREATE INDEX IF NOT EXISTS idx_inventory_transfers_delivery_status
  ON inventory_transfers (delivery_status);

-- Backfill: received → Delivered, shipped → In Transit, else keep Pending.
UPDATE inventory_transfers
SET delivery_status = CASE
  WHEN status IN ('Received', 'Completed') THEN 'Delivered'
  WHEN status = 'Shipped' THEN 'In Transit'
  ELSE delivery_status
END
WHERE delivery_status = 'Pending'
  AND status IN ('Received', 'Completed', 'Shipped');

-- Seed one default vehicle per active branch when none exist (label only; plate optional).
INSERT INTO branch_vehicles (branch_id, label, vehicle_type, is_active)
SELECT b.id, 'Branch delivery truck', 'Delivery Truck', TRUE
FROM branches b
WHERE b.status = 'Active'
  AND NOT EXISTS (
    SELECT 1 FROM branch_vehicles v WHERE v.branch_id = b.id
  );
