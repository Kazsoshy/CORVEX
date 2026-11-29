-- Collector unavailability (self-request or BM-recorded) + whole-book temporary coverage.
-- Does NOT change customers.account_manager_id (Primary Collector ownership stays put).

CREATE TABLE IF NOT EXISTS collector_unavailability (
  unavailability_id   SERIAL PRIMARY KEY,
  branch_id           INTEGER NOT NULL REFERENCES branches(id),
  collector_id        INTEGER NOT NULL REFERENCES users(id),
  start_date          DATE NOT NULL,
  end_date            DATE NOT NULL,
  status              VARCHAR(20) NOT NULL DEFAULT 'Requested'
                      CHECK (status IN ('Requested', 'Confirmed', 'Cancelled')),
  source              VARCHAR(20) NOT NULL DEFAULT 'self'
                      CHECK (source IN ('self', 'bm')),
  reason              VARCHAR(500),
  created_by          INTEGER REFERENCES users(id),
  reviewed_by         INTEGER REFERENCES users(id),
  reviewed_at         TIMESTAMP,
  created_at          TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at          TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT collector_unavailability_date_check CHECK (end_date >= start_date)
);

CREATE INDEX IF NOT EXISTS idx_collector_unavailability_collector_dates
  ON collector_unavailability (collector_id, start_date, end_date);
CREATE INDEX IF NOT EXISTS idx_collector_unavailability_branch_status
  ON collector_unavailability (branch_id, status);

CREATE TABLE IF NOT EXISTS collector_book_coverage (
  coverage_id             SERIAL PRIMARY KEY,
  branch_id               INTEGER NOT NULL REFERENCES branches(id),
  primary_collector_id    INTEGER NOT NULL REFERENCES users(id),
  covering_collector_id   INTEGER NOT NULL REFERENCES users(id),
  start_date              DATE NOT NULL,
  end_date                DATE NOT NULL,
  status                  VARCHAR(20) NOT NULL DEFAULT 'Active'
                          CHECK (status IN ('Active', 'Cancelled')),
  notes                   VARCHAR(500),
  unavailability_id       INTEGER REFERENCES collector_unavailability(unavailability_id) ON DELETE SET NULL,
  created_by              INTEGER REFERENCES users(id),
  created_at              TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at              TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT collector_book_coverage_date_check CHECK (end_date >= start_date),
  CONSTRAINT collector_book_coverage_distinct_check CHECK (primary_collector_id <> covering_collector_id)
);

CREATE INDEX IF NOT EXISTS idx_collector_book_coverage_primary_dates
  ON collector_book_coverage (primary_collector_id, start_date, end_date);
CREATE INDEX IF NOT EXISTS idx_collector_book_coverage_covering_dates
  ON collector_book_coverage (covering_collector_id, start_date, end_date);
CREATE INDEX IF NOT EXISTS idx_collector_book_coverage_branch_status
  ON collector_book_coverage (branch_id, status);

COMMENT ON TABLE collector_unavailability IS
  'Date-range unavailability for collectors. Self submissions start as Requested; BM confirms.';
COMMENT ON TABLE collector_book_coverage IS
  'Temporary whole-book cover: covering collector may receive primary collector SAW pool for date range without changing account_manager_id.';
