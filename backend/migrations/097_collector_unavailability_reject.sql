-- BM reject path for collector unavailability requests.
-- Rejected is distinct from Cancelled (collector self-withdraw).
-- review_notes holds BM reject/confirm notes; reason stays the collector request reason.

ALTER TABLE collector_unavailability
  ADD COLUMN IF NOT EXISTS review_notes VARCHAR(500);

DO $$
DECLARE
  cname text;
BEGIN
  SELECT con.conname INTO cname
  FROM pg_constraint con
  JOIN pg_class rel ON rel.oid = con.conrelid
  JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
  WHERE nsp.nspname = 'public'
    AND rel.relname = 'collector_unavailability'
    AND con.contype = 'c'
    AND pg_get_constraintdef(con.oid) ILIKE '%status%';

  IF cname IS NOT NULL THEN
    EXECUTE format('ALTER TABLE collector_unavailability DROP CONSTRAINT %I', cname);
  END IF;
END $$;

ALTER TABLE collector_unavailability
  DROP CONSTRAINT IF EXISTS collector_unavailability_status_check;

ALTER TABLE collector_unavailability
  ADD CONSTRAINT collector_unavailability_status_check
  CHECK (status IN ('Requested', 'Confirmed', 'Cancelled', 'Rejected'));

COMMENT ON COLUMN collector_unavailability.review_notes IS
  'BM notes on confirm/reject. Distinct from reason (collector request text).';
