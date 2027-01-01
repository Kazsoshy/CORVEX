-- Link customer referrals to their field visit and persist the published route order.
ALTER TABLE purchase_requests
  ADD COLUMN IF NOT EXISTS visit_id INTEGER REFERENCES field_visits(visit_id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_purchase_requests_visit_id
  ON purchase_requests (visit_id)
  WHERE visit_id IS NOT NULL;

ALTER TABLE field_visits
  ADD COLUMN IF NOT EXISTS route_sequence INTEGER;
