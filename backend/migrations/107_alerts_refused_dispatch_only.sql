-- Refused/Dispute cases belong on Collector Dispatch — close duplicate alert rows.
-- Also allow FAR severity labels (Critical/High/Medium/Low) alongside legacy Warning/Informational.

BEGIN;

ALTER TABLE operational_alerts
  DROP CONSTRAINT IF EXISTS operational_alerts_severity_check;

ALTER TABLE operational_alerts
  ADD CONSTRAINT operational_alerts_severity_check
  CHECK (severity IN (
    'Critical', 'High', 'Medium', 'Low',
    'Warning', 'Informational'
  ));

UPDATE operational_alerts oa
SET
  status = 'Resolved',
  resolved_at = COALESCE(oa.resolved_at, CURRENT_TIMESTAMP),
  resolution_note = COALESCE(
    NULLIF(TRIM(oa.resolution_note), ''),
    'Handled in Collector Dispatch'
  ),
  updated_at = CURRENT_TIMESTAMP
WHERE oa.status = 'Open'
  AND (
    (
      COALESCE(oa.source_key, '') LIKE 'far:%'
      AND EXISTS (
        SELECT 1
        FROM field_activity_reports far
        WHERE far.report_id = oa.entity_id
          AND far.activity_type IN ('Customer Refused', 'Payment Dispute')
      )
    )
    OR (
      COALESCE(oa.source_key, '') LIKE 'far:%'
      AND (
        oa.title ILIKE 'Customer Refused:%'
        OR oa.title ILIKE 'Payment Dispute:%'
        OR oa.title ILIKE 'Field incident: Customer Refused%'
        OR oa.title ILIKE 'Field incident: Payment Dispute%'
      )
    )
  );

COMMIT;
