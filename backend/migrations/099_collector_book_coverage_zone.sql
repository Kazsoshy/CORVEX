-- Optional zone scope for temporary book coverage (NULL = whole book / all zones).
-- Overlapping Active covers for the same primary + zone + date range are rejected in app logic.

ALTER TABLE collector_book_coverage
  ADD COLUMN IF NOT EXISTS zone_id INTEGER REFERENCES territories(territory_id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_collector_book_coverage_zone
  ON collector_book_coverage (primary_collector_id, zone_id, start_date, end_date);

COMMENT ON COLUMN collector_book_coverage.zone_id IS
  'Optional territory scope. NULL = cover all zones of the primary collector.';
