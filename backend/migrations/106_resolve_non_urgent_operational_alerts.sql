-- Close open operational alerts that now belong on Approval Center / other desks.
-- Does not delete rows. Keeps Field Incident and Inventory Stockout open.

BEGIN;

UPDATE operational_alerts
SET
  status = 'Resolved',
  resolved_at = COALESCE(resolved_at, CURRENT_TIMESTAMP),
  resolution_note = COALESCE(
    NULLIF(TRIM(resolution_note), ''),
    'Handled in Approval Center'
  ),
  updated_at = CURRENT_TIMESTAMP
WHERE status = 'Open'
  AND (
    alert_type ILIKE '%Stock Count%'
    OR alert_type ILIKE '%Territory Exception%'
    OR alert_type ILIKE '%Branch Transfer%'
    OR COALESCE(source_key, '') LIKE 'stock_count:%'
    OR COALESCE(source_key, '') LIKE 'customer-territory-review:%'
    OR COALESCE(source_key, '') LIKE 'customer-branch-transfer%'
  );

COMMIT;
