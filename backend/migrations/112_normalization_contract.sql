-- CORVEX-DESTRUCTIVE-AUTHORIZED: drop legacy restocks, replace central_inventory with a view, and drop redundant columns after application cutover. Restore from the pre-change pg_dump. Do not replay this file in reverse.

BEGIN;

-- Refuse to drop restocks while a row still has no header/line home.
DO $$
BEGIN
  IF to_regclass('public.restocks') IS NULL THEN
    RETURN;
  END IF;
  IF EXISTS (
    SELECT 1
    FROM restocks r
    WHERE NOT EXISTS (
      SELECT 1
      FROM restock_lines l
      JOIN restock_headers h ON h.restock_id = l.restock_id
      WHERE h.branch_id = r.branch_id
        AND l.product_id = r.product_id
        AND l.quantity = r.quantity
    )
    AND NOT EXISTS (
      SELECT 1 FROM restock_headers h WHERE h.restock_ref = 'LEGACY-RST-' || r.restock_id
    )
  ) THEN
    RAISE EXCEPTION 'Unmigrated restocks rows remain. Do not drop restocks.';
  END IF;
END $$;

DROP TABLE IF EXISTS restocks;

DROP TABLE IF EXISTS central_inventory;
CREATE VIEW central_inventory AS
SELECT
  p.id AS product_id,
  COALESCE(SUM(bi.available_stock), 0)::integer AS total_quantity,
  COUNT(bi.inventory_id)::integer AS branch_count,
  COALESCE(MAX(bi.updated_at), CURRENT_TIMESTAMP) AS updated_at
FROM products p
LEFT JOIN branch_inventory bi ON bi.product_id = p.id
GROUP BY p.id;

DROP INDEX IF EXISTS idx_branch_inventory_stock_status;
ALTER TABLE branch_inventory DROP COLUMN IF EXISTS quantity;
ALTER TABLE branch_inventory DROP COLUMN IF EXISTS status;
ALTER TABLE branch_inventory DROP COLUMN IF EXISTS stock_status;
ALTER TABLE branch_inventory
  ADD COLUMN stock_status varchar(30)
  GENERATED ALWAYS AS (
    CASE
      WHEN available_stock <= 0 THEN 'Out of Stock'
      WHEN reorder_level > 0 AND available_stock <= (reorder_level * 0.3) THEN 'Critical Stock'
      WHEN reorder_level > 0 AND available_stock <= reorder_level THEN 'Low Stock'
      ELSE 'Sufficient'
    END
  ) STORED;
CREATE INDEX IF NOT EXISTS idx_branch_inventory_stock_status ON branch_inventory (stock_status);

ALTER TABLE inventory_transfers DROP COLUMN IF EXISTS product_id;
ALTER TABLE inventory_transfers DROP COLUMN IF EXISTS quantity;

ALTER TABLE products DROP COLUMN IF EXISTS category;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'users'
      AND column_name = 'full_name'
      AND is_generated = 'NEVER'
  ) THEN
    ALTER TABLE users DROP COLUMN full_name;
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'users'
      AND column_name = 'full_name'
  ) THEN
    ALTER TABLE users
      ADD COLUMN full_name varchar(120)
      GENERATED ALWAYS AS (
        NULLIF(left(btrim(
          COALESCE(NULLIF(btrim(first_name), ''), '')
          || CASE WHEN NULLIF(btrim(middle_name), '') IS NULL THEN '' ELSE ' ' || btrim(middle_name) END
          || CASE WHEN NULLIF(btrim(last_name), '') IS NULL THEN '' ELSE ' ' || btrim(last_name) END
        ), 120), '')
      ) STORED;
  END IF;
END $$;

ALTER TABLE users DROP COLUMN IF EXISTS contact_number;
ALTER TABLE users DROP COLUMN IF EXISTS avatar_initials;

DROP INDEX IF EXISTS idx_territories_default_sales_agent;
DROP INDEX IF EXISTS idx_territories_default_collector;
ALTER TABLE territories DROP COLUMN IF EXISTS assigned_user;
ALTER TABLE territories DROP COLUMN IF EXISTS default_collector_id;
ALTER TABLE territories DROP COLUMN IF EXISTS default_sales_agent_id;

COMMIT;
