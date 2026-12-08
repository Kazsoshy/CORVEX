-- In-app password reset requests (forgot password → OM/BM notify → admin handoff).
-- Additive only. Unique 109_ prefix. No destructive SQL.

CREATE TABLE IF NOT EXISTS password_reset_requests (
  id                SERIAL PRIMARY KEY,
  identifier_raw    VARCHAR(255) NOT NULL,
  matched_user_id   INTEGER REFERENCES users(id) ON DELETE SET NULL,
  account_kind      VARCHAR(20) NOT NULL DEFAULT 'unknown'
                      CHECK (account_kind IN ('employee', 'customer', 'unknown')),
  branch_id         INTEGER REFERENCES branches(id) ON DELETE SET NULL,
  contact_note      VARCHAR(500),
  status            VARCHAR(20) NOT NULL DEFAULT 'pending'
                      CHECK (status IN ('pending', 'fulfilled', 'dismissed')),
  created_at        TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  fulfilled_at      TIMESTAMP,
  fulfilled_by      INTEGER REFERENCES users(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_password_reset_requests_status_created
  ON password_reset_requests (status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_password_reset_requests_matched_pending
  ON password_reset_requests (matched_user_id, status)
  WHERE status = 'pending' AND matched_user_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_password_reset_requests_identifier_created
  ON password_reset_requests (LOWER(identifier_raw), created_at DESC);

COMMENT ON TABLE password_reset_requests IS
  'Forgot-password requests from the public login flow; OM/BM are notified in-app and issue a temporary password out of band.';
