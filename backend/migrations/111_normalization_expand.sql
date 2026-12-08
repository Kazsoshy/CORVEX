-- Expand: repair data and add constraints. Does not remove relations or columns.
-- Safe to apply before application cutover. Contract is 112.

BEGIN;

-- Canonical phone when the dedicated column is empty.
UPDATE users
SET phone = btrim(contact_number)
WHERE (phone IS NULL OR btrim(phone) = '')
  AND contact_number IS NOT NULL
  AND btrim(contact_number) <> '';

-- Fill a blank display address from structured parts. Do not overwrite a non-blank address.
UPDATE customers
SET address = left(btrim(concat_ws(', ',
      NULLIF(btrim(address_street), ''),
      NULLIF(btrim(address_barangay), ''),
      NULLIF(btrim(address_city), ''),
      NULLIF(btrim(address_province), ''),
      NULLIF(btrim(address_region), ''),
      NULLIF(btrim(address_zip), '')
    )), 150)
WHERE btrim(COALESCE(address, '')) = ''
  AND (
    NULLIF(btrim(address_street), '') IS NOT NULL
    OR NULLIF(btrim(address_barangay), '') IS NOT NULL
    OR NULLIF(btrim(address_city), '') IS NOT NULL
    OR NULLIF(btrim(address_province), '') IS NOT NULL
    OR NULLIF(btrim(address_region), '') IS NOT NULL
    OR NULLIF(btrim(address_zip), '') IS NOT NULL
  );

CREATE OR REPLACE FUNCTION customers_refresh_display_address()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  built text;
BEGIN
  built := NULLIF(btrim(concat_ws(', ',
    NULLIF(btrim(NEW.address_street), ''),
    NULLIF(btrim(NEW.address_barangay), ''),
    NULLIF(btrim(NEW.address_city), ''),
    NULLIF(btrim(NEW.address_province), ''),
    NULLIF(btrim(NEW.address_region), ''),
    NULLIF(btrim(NEW.address_zip), '')
  )), '');
  IF built IS NOT NULL THEN
    NEW.address := left(built, 150);
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_customers_refresh_display_address ON customers;
CREATE TRIGGER trg_customers_refresh_display_address
  BEFORE INSERT OR UPDATE OF address_street, address_barangay, address_city,
    address_province, address_region, address_zip, address
  ON customers
  FOR EACH ROW
  EXECUTE FUNCTION customers_refresh_display_address();

-- Legacy restock rows become posted header/line documents when no matching line exists.
INSERT INTO restock_headers (
  restock_ref, branch_id, supplier_id, delivery_ref, received_date, notes, status, created_at, updated_at
)
SELECT
  'LEGACY-RST-' || r.restock_id,
  r.branch_id,
  r.supplier_id,
  COALESCE(NULLIF(btrim(r.delivery_ref), ''), 'LEGACY-' || r.restock_id),
  COALESCE(r.received_date, CURRENT_DATE),
  'Migrated from legacy restocks',
  'Posted',
  CURRENT_TIMESTAMP,
  CURRENT_TIMESTAMP
FROM restocks r
WHERE r.supplier_id IS NOT NULL
  AND r.quantity IS NOT NULL
  AND r.quantity > 0
  AND NOT EXISTS (
    SELECT 1
    FROM restock_headers h
    JOIN restock_lines l ON l.restock_id = h.restock_id
    WHERE h.branch_id = r.branch_id
      AND l.product_id = r.product_id
      AND l.quantity = r.quantity
      AND h.delivery_ref IS NOT DISTINCT FROM r.delivery_ref
  )
  AND NOT EXISTS (
    SELECT 1 FROM restock_headers h WHERE h.restock_ref = 'LEGACY-RST-' || r.restock_id
  );

INSERT INTO restock_lines (restock_id, product_id, quantity)
SELECT h.restock_id, r.product_id, r.quantity
FROM restocks r
JOIN restock_headers h ON h.restock_ref = 'LEGACY-RST-' || r.restock_id
WHERE NOT EXISTS (
  SELECT 1 FROM restock_lines l
  WHERE l.restock_id = h.restock_id AND l.product_id = r.product_id
);

-- Header-only transfers become lines before the header product columns are removed.
INSERT INTO inventory_transfer_lines (transfer_id, product_id, quantity)
SELECT t.transfer_id, t.product_id, t.quantity
FROM inventory_transfers t
WHERE t.product_id IS NOT NULL
  AND t.quantity IS NOT NULL
  AND t.quantity > 0
  AND NOT EXISTS (
    SELECT 1 FROM inventory_transfer_lines l WHERE l.transfer_id = t.transfer_id
  )
ON CONFLICT (transfer_id, product_id) DO NOTHING;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM inventory_transfers GROUP BY transfer_ref HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION 'Duplicate inventory_transfers.transfer_ref values exist. Resolve them before adding the unique index.';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes WHERE indexname = 'uq_inventory_transfers_transfer_ref'
  ) THEN
    CREATE UNIQUE INDEX uq_inventory_transfers_transfer_ref ON inventory_transfers (transfer_ref);
  END IF;
END $$;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM stock_movements
    GROUP BY movement_ref, product_id, type, branch_id
    HAVING COUNT(*) > 1
  ) THEN
    RAISE NOTICE 'stock_movements duplicates exist; unique index was not created.';
  ELSIF NOT EXISTS (
    SELECT 1 FROM pg_indexes WHERE indexname = 'uq_stock_movements_ref_product_type_branch'
  ) THEN
    CREATE UNIQUE INDEX uq_stock_movements_ref_product_type_branch
      ON stock_movements (movement_ref, product_id, type, branch_id);
  END IF;
END $$;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM stock_count_lines
    WHERE variance IS DISTINCT FROM (physical_quantity - system_quantity)
  ) THEN
    RAISE NOTICE 'stock_count_lines variance does not match physical minus system; CHECK was not added.';
  ELSIF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'stock_count_lines_variance_check'
  ) THEN
    ALTER TABLE stock_count_lines
      ADD CONSTRAINT stock_count_lines_variance_check
      CHECK (variance = physical_quantity - system_quantity);
  END IF;
END $$;

COMMIT;
