-- Customer login invitations: record failed Gmail/SMTP delivery and keep one login per customer.
-- Reuses customers.portal_status and customers.user_id. No parallel account tables.

ALTER TABLE customers DROP CONSTRAINT IF EXISTS customers_portal_status_check;
ALTER TABLE customers ADD CONSTRAINT customers_portal_status_check
  CHECK (portal_status IN ('none', 'pending', 'invited', 'active', 'invite_failed'));

CREATE UNIQUE INDEX IF NOT EXISTS customers_user_id_unique
  ON customers (user_id)
  WHERE user_id IS NOT NULL;
