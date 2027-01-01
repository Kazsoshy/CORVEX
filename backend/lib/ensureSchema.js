import { backfillMissingDigitalReceipts } from './digitalReceiptBackfill.js';

/**
 * Applies lightweight schema fixes expected by API routes when migrations
 * have not been run yet. Safe to run on every startup (IF NOT EXISTS).
 */
export async function ensureSchema(client) {
  await client.query(`
    ALTER TABLE users ADD COLUMN IF NOT EXISTS middle_name VARCHAR(50) DEFAULT NULL;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS phone VARCHAR(30);
    ALTER TABLE users ADD COLUMN IF NOT EXISTS full_name VARCHAR(120);
    ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_file VARCHAR(80);
    ALTER TABLE users ADD COLUMN IF NOT EXISTS preferences JSONB DEFAULT NULL;

    ALTER TABLE customers ADD COLUMN IF NOT EXISTS middle_name VARCHAR(50) DEFAULT NULL;
    ALTER TABLE customers ADD COLUMN IF NOT EXISTS contact_person_mname VARCHAR(100) DEFAULT NULL;
    ALTER TABLE customers ADD COLUMN IF NOT EXISTS customer_code VARCHAR(30);
    ALTER TABLE customers ADD COLUMN IF NOT EXISTS contact_person_relationship VARCHAR(80);
    ALTER TABLE customers ADD COLUMN IF NOT EXISTS secondary_contact_fname VARCHAR(100);
    ALTER TABLE customers ADD COLUMN IF NOT EXISTS secondary_contact_lname VARCHAR(100);
    ALTER TABLE customers ADD COLUMN IF NOT EXISTS secondary_contact_phone VARCHAR(30);
    ALTER TABLE customers ADD COLUMN IF NOT EXISTS secondary_contact_relationship VARCHAR(80);
    ALTER TABLE customers ALTER COLUMN contact_person_fname DROP NOT NULL;
    ALTER TABLE customers ALTER COLUMN contact_person_lname DROP NOT NULL;
    ALTER TABLE customers ALTER COLUMN contact_person_phone DROP NOT NULL;

    ALTER TABLE products ADD COLUMN IF NOT EXISTS image_url VARCHAR(500);
    ALTER TABLE products ALTER COLUMN image_url TYPE TEXT;
    ALTER TABLE products ADD COLUMN IF NOT EXISTS supplier_id INT;

    ALTER TABLE notifications ADD COLUMN IF NOT EXISTS category VARCHAR(50);
    ALTER TABLE notifications ADD COLUMN IF NOT EXISTS related_entity VARCHAR(50);
    ALTER TABLE notifications ADD COLUMN IF NOT EXISTS related_id VARCHAR(100);
    ALTER TABLE notifications ADD COLUMN IF NOT EXISTS priority VARCHAR(20) NOT NULL DEFAULT 'normal';

    ALTER TABLE permissions ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP;
    ALTER TABLE permissions ADD COLUMN IF NOT EXISTS status VARCHAR(20) NOT NULL DEFAULT 'Active';
    ALTER TABLE permissions ADD COLUMN IF NOT EXISTS module VARCHAR(80);
    ALTER TABLE permissions ADD COLUMN IF NOT EXISTS code VARCHAR(100);
    ALTER TABLE roles ADD COLUMN IF NOT EXISTS status VARCHAR(20) NOT NULL DEFAULT 'Active';

    ALTER TABLE branch_inventory ADD COLUMN IF NOT EXISTS created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP;
    ALTER TABLE branch_inventory ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP;

    ALTER TABLE field_activity_reports ADD COLUMN IF NOT EXISTS photo TEXT;

    ALTER TABLE product_categories ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP;

    ALTER TABLE customers ADD COLUMN IF NOT EXISTS portal_email VARCHAR(150);
    ALTER TABLE customers ADD COLUMN IF NOT EXISTS portal_status VARCHAR(30) NOT NULL DEFAULT 'none';
    ALTER TABLE customers DROP CONSTRAINT IF EXISTS customers_portal_status_check;
    ALTER TABLE customers ADD CONSTRAINT customers_portal_status_check
      CHECK (portal_status IN ('none', 'pending', 'invited', 'active', 'invite_failed'));
    CREATE UNIQUE INDEX IF NOT EXISTS customers_user_id_unique
      ON customers (user_id)
      WHERE user_id IS NOT NULL;
    ALTER TABLE customers ALTER COLUMN status TYPE VARCHAR(30);
    ALTER TABLE customers ALTER COLUMN first_name TYPE VARCHAR(100);
    ALTER TABLE customers ALTER COLUMN middle_name TYPE VARCHAR(50);
    ALTER TABLE customers ALTER COLUMN last_name TYPE VARCHAR(100);
    ALTER TABLE customers ADD COLUMN IF NOT EXISTS assigned_sales_agent_id INTEGER;
    ALTER TABLE customers ADD COLUMN IF NOT EXISTS id_type VARCHAR(80);
    ALTER TABLE customers ADD COLUMN IF NOT EXISTS id_number VARCHAR(80);
    ALTER TABLE customers ADD COLUMN IF NOT EXISTS id_photo TEXT;
    ALTER TABLE customers ADD COLUMN IF NOT EXISTS id_verification_status VARCHAR(30) NOT NULL DEFAULT 'Unverified';
    ALTER TABLE customers ADD COLUMN IF NOT EXISTS address_region VARCHAR(100);
    ALTER TABLE customers ADD COLUMN IF NOT EXISTS address_province VARCHAR(100);
    ALTER TABLE customers ADD COLUMN IF NOT EXISTS address_city VARCHAR(100);
    ALTER TABLE customers ADD COLUMN IF NOT EXISTS address_barangay VARCHAR(100);
    ALTER TABLE customers ADD COLUMN IF NOT EXISTS address_street VARCHAR(150);
    ALTER TABLE customers ADD COLUMN IF NOT EXISTS address_zip VARCHAR(20);
    ALTER TABLE customers ADD COLUMN IF NOT EXISTS mothers_maiden_name VARCHAR(120);
    ALTER TABLE customers ADD COLUMN IF NOT EXISTS civil_status VARCHAR(30);
    ALTER TABLE customers ALTER COLUMN latitude DROP NOT NULL;
    ALTER TABLE customers ADD COLUMN IF NOT EXISTS customer_type VARCHAR(20) NOT NULL DEFAULT 'Individual';
    ALTER TABLE customers ADD COLUMN IF NOT EXISTS business_name VARCHAR(200);
    ALTER TABLE customers ADD COLUMN IF NOT EXISTS registration_profile_json JSONB NOT NULL DEFAULT '{}'::jsonb;
    ALTER TABLE customers ADD COLUMN IF NOT EXISTS source_assignment_id INTEGER;
    ALTER TABLE customers ADD COLUMN IF NOT EXISTS territory_override_note TEXT;
    ALTER TABLE customers ADD COLUMN IF NOT EXISTS estimated_monthly_revenue DECIMAL(14, 2);
    ALTER TABLE customers ADD COLUMN IF NOT EXISTS estimated_monthly_expenses DECIMAL(14, 2);
    ALTER TABLE customers ADD COLUMN IF NOT EXISTS existing_obligations DECIMAL(14, 2);
    ALTER TABLE customers ADD COLUMN IF NOT EXISTS name_suffix VARCHAR(20);
    ALTER TABLE customers ADD COLUMN IF NOT EXISTS privacy_notice_acknowledged_at TIMESTAMPTZ;
    ALTER TABLE customers ADD COLUMN IF NOT EXISTS privacy_notice_version VARCHAR(40);
    ALTER TABLE customers ADD COLUMN IF NOT EXISTS credit_consent_acknowledged_at TIMESTAMPTZ;
    ALTER TABLE customers ADD COLUMN IF NOT EXISTS credit_consent_version VARCHAR(40);
    ALTER TABLE customers ADD COLUMN IF NOT EXISTS marketing_opt_in BOOLEAN NOT NULL DEFAULT false;
    ALTER TABLE customers ADD COLUMN IF NOT EXISTS phone_verification_status VARCHAR(20) NOT NULL DEFAULT 'Unverified';
    ALTER TABLE customers ADD COLUMN IF NOT EXISTS email_verification_status VARCHAR(20) NOT NULL DEFAULT 'Unverified';
    ALTER TABLE customers ADD COLUMN IF NOT EXISTS identity_match_json JSONB NOT NULL DEFAULT '{}'::jsonb;
    ALTER TABLE customers ADD COLUMN IF NOT EXISTS identity_review_note TEXT;
    ALTER TABLE customers ADD COLUMN IF NOT EXISTS identity_reviewed_by INTEGER;
    ALTER TABLE customers ADD COLUMN IF NOT EXISTS identity_reviewed_at TIMESTAMPTZ;
  `);

  await client.query(`
    DO $identity_status$
    BEGIN
      IF EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'customers_status_check'
      ) THEN
        ALTER TABLE customers DROP CONSTRAINT customers_status_check;
      END IF;
      ALTER TABLE customers
        ADD CONSTRAINT customers_status_check
        CHECK (status IN ('Active', 'Inactive', 'Pending Identity Review', 'Rejected'));
    EXCEPTION
      WHEN duplicate_object THEN NULL;
    END
    $identity_status$;
  `);

  await client.query(`
    CREATE INDEX IF NOT EXISTS idx_customers_identity_review_queue
      ON customers (branch_id, status)
      WHERE status = 'Pending Identity Review';
  `);

  await client.query(`
    DO $email_verify_status$
    BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'customers_email_verification_status_check'
      ) THEN
        ALTER TABLE customers
          ADD CONSTRAINT customers_email_verification_status_check
          CHECK (email_verification_status IN ('Unverified', 'Verified'));
      END IF;
    EXCEPTION
      WHEN duplicate_object THEN NULL;
    END
    $email_verify_status$;
  `);

  await client.query(`
    CREATE TABLE IF NOT EXISTS customer_email_otp_challenges (
      id SERIAL PRIMARY KEY,
      email_normalized VARCHAR(255) NOT NULL,
      code_hash VARCHAR(128) NOT NULL,
      expires_at TIMESTAMPTZ NOT NULL,
      attempt_count INTEGER NOT NULL DEFAULT 0,
      created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      consumed_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_customer_email_otp_email_created
      ON customer_email_otp_challenges (email_normalized, created_at DESC);
  `);

  await client.query(`
    CREATE TABLE IF NOT EXISTS customer_identity_verifications (
      verification_id SERIAL PRIMARY KEY,
      branch_id INTEGER NOT NULL REFERENCES branches(id),
      requested_by INTEGER NOT NULL REFERENCES users(id),
      status VARCHAR(30) NOT NULL DEFAULT 'Pending',
      search_payload_json JSONB NOT NULL DEFAULT '{}'::jsonb,
      proposed_registration_json JSONB NOT NULL DEFAULT '{}'::jsonb,
      match_candidates_json JSONB NOT NULL DEFAULT '[]'::jsonb,
      primary_match_customer_id INTEGER REFERENCES customers(customer_id) ON DELETE SET NULL,
      decision_note TEXT,
      decided_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      decided_at TIMESTAMPTZ,
      clearance_token UUID,
      clearance_expires_at TIMESTAMPTZ,
      search_phone_normalized VARCHAR(20),
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    ALTER TABLE customer_identity_verifications
      ADD COLUMN IF NOT EXISTS search_phone_normalized VARCHAR(20);
    ALTER TABLE customer_identity_verifications
      ADD COLUMN IF NOT EXISTS linked_transfer_id INTEGER;
    ALTER TABLE customer_identity_verifications
      ADD COLUMN IF NOT EXISTS registration_attempt_key VARCHAR(64);
    DROP INDEX IF EXISTS uq_identity_verify_open_requester_phone;
    CREATE UNIQUE INDEX IF NOT EXISTS uq_identity_verify_open_requester_phone
      ON customer_identity_verifications (requested_by, search_phone_normalized)
      WHERE status IN ('Pending', 'Needs Evidence', 'Transfer Linked')
        AND search_phone_normalized IS NOT NULL
        AND search_phone_normalized <> '';
    CREATE TABLE IF NOT EXISTS customer_branch_transfers (
      transfer_id SERIAL PRIMARY KEY,
      customer_id INTEGER NOT NULL REFERENCES customers(customer_id) ON DELETE CASCADE,
      source_branch_id INTEGER NOT NULL REFERENCES branches(id),
      target_branch_id INTEGER NOT NULL REFERENCES branches(id),
      target_territory_id INTEGER REFERENCES territories(territory_id),
      status VARCHAR(30) NOT NULL DEFAULT 'Pending Receiving',
      reason TEXT,
      revision_note TEXT,
      rejection_note TEXT,
      requested_by INTEGER NOT NULL REFERENCES users(id),
      source_bm_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      om_decided_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      decided_at TIMESTAMPTZ,
      applied_at TIMESTAMPTZ,
      snapshot_json JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    ALTER TABLE customer_branch_transfers ADD COLUMN IF NOT EXISTS address_region VARCHAR(100);
    ALTER TABLE customer_branch_transfers ADD COLUMN IF NOT EXISTS address_province VARCHAR(100);
    ALTER TABLE customer_branch_transfers ADD COLUMN IF NOT EXISTS address_city VARCHAR(100);
    ALTER TABLE customer_branch_transfers ADD COLUMN IF NOT EXISTS address_barangay VARCHAR(100);
    ALTER TABLE customer_branch_transfers ADD COLUMN IF NOT EXISTS address_street VARCHAR(255);
    ALTER TABLE customer_branch_transfers ADD COLUMN IF NOT EXISTS address TEXT;
    ALTER TABLE customer_branch_transfers ADD COLUMN IF NOT EXISTS latitude DOUBLE PRECISION;
    ALTER TABLE customer_branch_transfers ADD COLUMN IF NOT EXISTS longitude DOUBLE PRECISION;
    ALTER TABLE customer_branch_transfers ADD COLUMN IF NOT EXISTS proposed_territory_id INTEGER REFERENCES territories(territory_id) ON DELETE SET NULL;
    ALTER TABLE customer_branch_transfers ADD COLUMN IF NOT EXISTS receiving_bm_id INTEGER REFERENCES users(id) ON DELETE SET NULL;
    ALTER TABLE customer_branch_transfers ADD COLUMN IF NOT EXISTS source_release_note TEXT;
    ALTER TABLE customer_branch_transfers ADD COLUMN IF NOT EXISTS proposed_assigned_sales_agent_id INTEGER REFERENCES users(id) ON DELETE SET NULL;
    ALTER TABLE customer_branch_transfers ADD COLUMN IF NOT EXISTS proposed_account_manager_id INTEGER REFERENCES users(id) ON DELETE SET NULL;
  `);

  await client.query(`

    ALTER TABLE credit_investigations ADD COLUMN IF NOT EXISTS request_reason VARCHAR(120);
    ALTER TABLE credit_investigations ADD COLUMN IF NOT EXISTS requested_credit_limit DECIMAL(12, 2);
    ALTER TABLE credit_investigations ADD COLUMN IF NOT EXISTS request_remarks TEXT;
    ALTER TABLE credit_investigations ADD COLUMN IF NOT EXISTS credit_consent_acknowledged_at TIMESTAMPTZ;
    ALTER TABLE credit_investigations ADD COLUMN IF NOT EXISTS credit_consent_version VARCHAR(40);
    ALTER TABLE credit_investigations ADD COLUMN IF NOT EXISTS financial_snapshot_json JSONB NOT NULL DEFAULT '{}'::jsonb;
    ALTER TABLE credit_investigations ADD COLUMN IF NOT EXISTS risk_level VARCHAR(20);
    ALTER TABLE credit_investigations ADD COLUMN IF NOT EXISTS risk_reasons_json JSONB NOT NULL DEFAULT '[]'::jsonb;
    ALTER TABLE credit_investigations ADD COLUMN IF NOT EXISTS approved_credit_limit DECIMAL(12, 2);
    ALTER TABLE credit_investigations ADD COLUMN IF NOT EXISTS approved_payment_due_day SMALLINT;
    ALTER TABLE credit_investigations ADD COLUMN IF NOT EXISTS requested_payment_due_day SMALLINT;
    ALTER TABLE credit_investigations ADD COLUMN IF NOT EXISTS decision_remarks TEXT;
    ALTER TABLE credit_investigations ADD COLUMN IF NOT EXISTS decided_at TIMESTAMP;
    ALTER TABLE customer_credit_info ADD COLUMN IF NOT EXISTS payment_due_day SMALLINT;
    ALTER TABLE customer_credit_info ADD COLUMN IF NOT EXISTS is_blacklisted BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE customer_credit_info ADD COLUMN IF NOT EXISTS blacklisted_at TIMESTAMPTZ;
    ALTER TABLE customer_credit_info ADD COLUMN IF NOT EXISTS blacklisted_by INTEGER;
    ALTER TABLE customer_credit_info ADD COLUMN IF NOT EXISTS blacklist_reason TEXT;
    ALTER TABLE customers ALTER COLUMN longitude DROP NOT NULL;

    ALTER TABLE purchase_requests ADD COLUMN IF NOT EXISTS sales_invoices_id INTEGER;
    ALTER TABLE purchase_requests ADD COLUMN IF NOT EXISTS agent_reply TEXT;
    ALTER TABLE purchase_requests ADD COLUMN IF NOT EXISTS reviewed_by INTEGER;
    ALTER TABLE purchase_requests ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMP;
    ALTER TABLE purchase_requests ADD COLUMN IF NOT EXISTS request_type VARCHAR(20) DEFAULT 'purchase';
    ALTER TABLE purchase_requests ADD COLUMN IF NOT EXISTS referred_full_name VARCHAR(160);
    ALTER TABLE purchase_requests ADD COLUMN IF NOT EXISTS referred_phone VARCHAR(30);
    ALTER TABLE purchase_requests ADD COLUMN IF NOT EXISTS referred_address TEXT;
    ALTER TABLE purchase_requests ADD COLUMN IF NOT EXISTS referred_customer_id INTEGER;

    DO $purchase_request_referral_fk$
    BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'purchase_requests_referred_customer_id_fkey'
      ) THEN
        ALTER TABLE purchase_requests
          ADD CONSTRAINT purchase_requests_referred_customer_id_fkey
          FOREIGN KEY (referred_customer_id) REFERENCES customers(customer_id) ON DELETE SET NULL;
      END IF;
    EXCEPTION
      WHEN duplicate_object THEN NULL;
    END
    $purchase_request_referral_fk$;

    ALTER TABLE sales_invoices ADD COLUMN IF NOT EXISTS reviewed_by INTEGER;
    ALTER TABLE sales_invoices ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMP;
    ALTER TABLE sales_invoices ADD COLUMN IF NOT EXISTS review_note TEXT;
    ALTER TABLE sales_invoices ADD COLUMN IF NOT EXISTS pay_type VARCHAR(20) NOT NULL DEFAULT 'full';
    ALTER TABLE sales_invoices ADD COLUMN IF NOT EXISTS down_payment DECIMAL(12, 2) NOT NULL DEFAULT 0;
    ALTER TABLE sales_invoices ADD COLUMN IF NOT EXISTS term_months INTEGER;
    ALTER TABLE sales_invoices ADD COLUMN IF NOT EXISTS monthly_amount DECIMAL(12, 2);
    ALTER TABLE sales_invoices ADD COLUMN IF NOT EXISTS first_due_date DATE;
    ALTER TABLE sales_invoices ADD COLUMN IF NOT EXISTS spot_cash_settlement VARCHAR(30);
    ALTER TABLE sales_invoices ADD COLUMN IF NOT EXISTS spot_cash_pickup_visit_id INTEGER;
    ALTER TABLE sales_invoices ADD COLUMN IF NOT EXISTS spot_cash_missed_kind VARCHAR(40);
    ALTER TABLE sales_invoices ADD COLUMN IF NOT EXISTS spot_cash_missed_at TIMESTAMPTZ;
    ALTER TABLE sales_invoices ADD COLUMN IF NOT EXISTS delay_fault VARCHAR(20);
    ALTER TABLE sales_invoices ADD COLUMN IF NOT EXISTS goods_released_at TIMESTAMPTZ;
    ALTER TABLE sales_invoices ADD COLUMN IF NOT EXISTS spot_cash_bm_due_date DATE;
    ALTER TABLE sales_invoices ADD COLUMN IF NOT EXISTS spot_cash_escalated_at TIMESTAMPTZ;
    ALTER TABLE field_visits ADD COLUMN IF NOT EXISTS sales_invoice_id INTEGER;
  `);

  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS spot_cash_pickup_notes (
        note_id           SERIAL PRIMARY KEY,
        sales_invoices_id INTEGER NOT NULL REFERENCES sales_invoices(sales_invoices_id) ON DELETE CASCADE,
        action            VARCHAR(40) NOT NULL,
        late_reason       VARCHAR(40),
        note              TEXT NOT NULL,
        meta_json         JSONB,
        created_by        INTEGER REFERENCES users(id),
        created_at        TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      )
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_spot_cash_pickup_notes_invoice
      ON spot_cash_pickup_notes (sales_invoices_id, created_at DESC)
    `);
    await client.query(`
      INSERT INTO system_settings (setting_key, setting_value, updated_at)
      VALUES ('spot_cash_missed_pickup', '{"bm_response_days":2}', CURRENT_TIMESTAMP)
      ON CONFLICT (setting_key) DO NOTHING
    `);
  } catch (err) {
    console.error('[ensureSchema] spot cash missed pickup:', err.message);
  }

  await client.query(`
    DO $do$
    DECLARE
      cname text;
    BEGIN
      SELECT conname INTO cname
      FROM pg_constraint
      WHERE conrelid = 'stock_movements'::regclass
        AND contype = 'c'
        AND pg_get_constraintdef(oid) ILIKE '%Sale Deduction%'
        AND pg_get_constraintdef(oid) NOT ILIKE '%Sale Reversal%';
      IF cname IS NOT NULL THEN
        EXECUTE format('ALTER TABLE stock_movements DROP CONSTRAINT %I', cname);
        ALTER TABLE stock_movements ADD CONSTRAINT stock_movements_type_check
          CHECK (type IN (
            'Sale Deduction', 'Restock', 'Transfer In', 'Transfer Out',
            'Stock Count Adjustment', 'Damage Write-Off', 'Sale Reversal'
          ));
      END IF;
    END
    $do$;
  `);

  await client.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS uq_permissions_code
      ON permissions (code)
      WHERE code IS NOT NULL;
  `);

  await client.query(`
    CREATE TABLE IF NOT EXISTS user_permissions (
      user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      permission_id INTEGER NOT NULL REFERENCES permissions(permission_id) ON DELETE CASCADE,
      granted       BOOLEAN NOT NULL DEFAULT TRUE,
      created_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (user_id, permission_id)
    );
    CREATE INDEX IF NOT EXISTS idx_user_permissions_user
      ON user_permissions (user_id);
  `);

  await client.query(`
    CREATE TABLE IF NOT EXISTS notification_dedup (
      dedup_key  VARCHAR(160) PRIMARY KEY,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
  `);

  await client.query(`
    DO $$
    BEGIN
      IF NOT EXISTS (
        SELECT 1
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relname = 'central_inventory'
      ) THEN
        EXECUTE $view$
          CREATE VIEW central_inventory AS
          SELECT
            p.id AS product_id,
            COALESCE(SUM(bi.available_stock), 0)::integer AS total_quantity,
            COUNT(bi.inventory_id)::integer AS branch_count,
            COALESCE(MAX(bi.updated_at), CURRENT_TIMESTAMP) AS updated_at
          FROM products p
          LEFT JOIN branch_inventory bi ON bi.product_id = p.id
          GROUP BY p.id
        $view$;
      END IF;
    END $$;
  `);

  // Prevent duplicate inventory rows per branch+product (oversell / double-count risk).
  await client.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS uq_branch_inventory_branch_product
      ON branch_inventory (branch_id, product_id);
    CREATE INDEX IF NOT EXISTS idx_branch_inventory_stock_status
      ON branch_inventory (stock_status);
    CREATE INDEX IF NOT EXISTS idx_branch_inventory_available
      ON branch_inventory (available_stock);
  `);

  // Warehouse document tables (also created by 051/052 migrations). Ensure on
  // boot so inventory routes do not 500 into empty Warehouse Staff screens.
  await client.query(`
    CREATE TABLE IF NOT EXISTS inventory_transfer_lines (
      line_id     SERIAL PRIMARY KEY,
      transfer_id INTEGER NOT NULL REFERENCES inventory_transfers(transfer_id) ON DELETE CASCADE,
      product_id  INTEGER NOT NULL REFERENCES products(id),
      quantity    INTEGER NOT NULL CHECK (quantity > 0),
      UNIQUE (transfer_id, product_id)
    );
    CREATE INDEX IF NOT EXISTS idx_inventory_transfer_lines_transfer_id
      ON inventory_transfer_lines (transfer_id);
    CREATE INDEX IF NOT EXISTS idx_inventory_transfer_lines_product_id
      ON inventory_transfer_lines (product_id);

    CREATE TABLE IF NOT EXISTS restock_headers (
      restock_id    SERIAL PRIMARY KEY,
      restock_ref   VARCHAR(100) NOT NULL UNIQUE,
      branch_id     INTEGER NOT NULL REFERENCES branches(id),
      supplier_id   INTEGER NOT NULL REFERENCES suppliers(suppliers_id),
      delivery_ref  VARCHAR(100) NOT NULL,
      received_date DATE NOT NULL,
      recorded_by   INTEGER REFERENCES users(id),
      notes         TEXT,
      status        VARCHAR(30) NOT NULL DEFAULT 'Draft'
                    CHECK (status IN ('Draft', 'Pending Approval', 'Approved', 'Posted', 'Rejected')),
      submitted_by  INTEGER REFERENCES users(id),
      submitted_at  TIMESTAMP,
      approved_by   INTEGER REFERENCES users(id),
      approved_at   TIMESTAMP,
      decision_remarks TEXT,
      posted_by     INTEGER REFERENCES users(id),
      posted_at     TIMESTAMP,
      created_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS restock_lines (
      line_id    SERIAL PRIMARY KEY,
      restock_id INTEGER NOT NULL REFERENCES restock_headers(restock_id) ON DELETE CASCADE,
      product_id INTEGER NOT NULL REFERENCES products(id),
      quantity   INTEGER NOT NULL CHECK (quantity > 0),
      UNIQUE (restock_id, product_id)
    );
    CREATE INDEX IF NOT EXISTS idx_restock_headers_branch_id ON restock_headers (branch_id);
    CREATE INDEX IF NOT EXISTS idx_restock_headers_supplier_id ON restock_headers (supplier_id);
    CREATE INDEX IF NOT EXISTS idx_restock_lines_restock_id ON restock_lines (restock_id);

    CREATE TABLE IF NOT EXISTS stock_count_headers (
      count_id     SERIAL PRIMARY KEY,
      count_ref    VARCHAR(100) NOT NULL UNIQUE,
      branch_id    INTEGER NOT NULL REFERENCES branches(id),
      counted_by   INTEGER REFERENCES users(id),
      notes        TEXT,
      status       VARCHAR(30) NOT NULL DEFAULT 'Completed'
                   CHECK (status IN ('Pending Approval', 'Completed', 'Rejected')),
      approved_by  INTEGER REFERENCES users(id),
      approved_at  TIMESTAMP,
      decision_remarks TEXT,
      created_at   TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at   TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS stock_count_lines (
      line_id            SERIAL PRIMARY KEY,
      count_id           INTEGER NOT NULL REFERENCES stock_count_headers(count_id) ON DELETE CASCADE,
      product_id         INTEGER NOT NULL REFERENCES products(id),
      system_quantity    INTEGER NOT NULL,
      physical_quantity  INTEGER NOT NULL CHECK (physical_quantity >= 0),
      variance           INTEGER NOT NULL,
      notes              TEXT,
      UNIQUE (count_id, product_id)
    );
    CREATE INDEX IF NOT EXISTS idx_stock_count_headers_branch_id ON stock_count_headers (branch_id);
    CREATE INDEX IF NOT EXISTS idx_stock_count_lines_count_id ON stock_count_lines (count_id);
    CREATE INDEX IF NOT EXISTS idx_stock_count_lines_product_id ON stock_count_lines (product_id);
  `);

  // Soften legacy single-SKU transfer columns after document-lines model.
  await client.query(`
    ALTER TABLE inventory_transfers ADD COLUMN IF NOT EXISTS notes TEXT;
    ALTER TABLE inventory_transfers ADD COLUMN IF NOT EXISTS shipped_by INTEGER REFERENCES users(id);
    ALTER TABLE inventory_transfers ADD COLUMN IF NOT EXISTS shipped_at TIMESTAMP;
    ALTER TABLE inventory_transfers ADD COLUMN IF NOT EXISTS received_by INTEGER REFERENCES users(id);
    ALTER TABLE inventory_transfers ADD COLUMN IF NOT EXISTS received_at TIMESTAMP;
    ALTER TABLE inventory_transfers ADD COLUMN IF NOT EXISTS receive_notes TEXT;
  `);

  // Inter-branch delivery scheduling (114) — keep boot resilient if migrate lags.
  await client.query(`
    CREATE TABLE IF NOT EXISTS branch_vehicles (
      vehicle_id SERIAL PRIMARY KEY,
      branch_id INTEGER NOT NULL REFERENCES branches(id),
      label VARCHAR(100) NOT NULL,
      plate_number VARCHAR(32),
      vehicle_type VARCHAR(50) NOT NULL DEFAULT 'Delivery Truck',
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_branch_vehicles_branch_id ON branch_vehicles (branch_id);
    ALTER TABLE inventory_transfers ADD COLUMN IF NOT EXISTS requested_delivery_date DATE;
    ALTER TABLE inventory_transfers ADD COLUMN IF NOT EXISTS confirmed_delivery_date DATE;
    ALTER TABLE inventory_transfers ADD COLUMN IF NOT EXISTS delivery_status VARCHAR(30) NOT NULL DEFAULT 'Pending';
    ALTER TABLE inventory_transfers ADD COLUMN IF NOT EXISTS vehicle_id INTEGER REFERENCES branch_vehicles(vehicle_id);
    ALTER TABLE inventory_transfers ADD COLUMN IF NOT EXISTS source_schedule_confirmed_at TIMESTAMP;
    ALTER TABLE inventory_transfers ADD COLUMN IF NOT EXISTS source_schedule_confirmed_by INTEGER REFERENCES users(id);
    ALTER TABLE inventory_transfers ADD COLUMN IF NOT EXISTS destination_schedule_confirmed_at TIMESTAMP;
    ALTER TABLE inventory_transfers ADD COLUMN IF NOT EXISTS destination_schedule_confirmed_by INTEGER REFERENCES users(id);
    ALTER TABLE inventory_transfers ADD COLUMN IF NOT EXISTS delivery_schedule_notes TEXT;
    ALTER TABLE inventory_transfers ADD COLUMN IF NOT EXISTS schedule_updated_at TIMESTAMP;
    ALTER TABLE inventory_transfers ADD COLUMN IF NOT EXISTS transport_available BOOLEAN NOT NULL DEFAULT TRUE;
    ALTER TABLE inventory_transfers ADD COLUMN IF NOT EXISTS initiation_kind VARCHAR(20) NOT NULL DEFAULT 'outbound';
  `);

  await client.query(`
    CREATE TABLE IF NOT EXISTS inventory_transfer_delivery_history (
      history_id SERIAL PRIMARY KEY,
      transfer_id INTEGER NOT NULL REFERENCES inventory_transfers(transfer_id) ON DELETE CASCADE,
      event_type VARCHAR(40) NOT NULL,
      delivery_status VARCHAR(30),
      requested_delivery_date DATE,
      confirmed_delivery_date DATE,
      vehicle_id INTEGER REFERENCES branch_vehicles(vehicle_id),
      transport_available BOOLEAN,
      remarks TEXT,
      changed_by INTEGER REFERENCES users(id),
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_transfer_delivery_history_transfer
      ON inventory_transfer_delivery_history (transfer_id, created_at DESC);
  `);

  // Customer map-pin verification (collector route accuracy).
  await client.query(`
    ALTER TABLE customers ADD COLUMN IF NOT EXISTS location_verified BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE customers ADD COLUMN IF NOT EXISTS location_verified_at TIMESTAMP;
    ALTER TABLE customers ADD COLUMN IF NOT EXISTS location_verified_by INTEGER REFERENCES users(id);
  `);

  // Restock / stock-count approval columns for existing databases.
  await client.query(`
    ALTER TABLE restock_headers ADD COLUMN IF NOT EXISTS status VARCHAR(30) NOT NULL DEFAULT 'Posted';
    ALTER TABLE restock_headers ADD COLUMN IF NOT EXISTS submitted_by INTEGER REFERENCES users(id);
    ALTER TABLE restock_headers ADD COLUMN IF NOT EXISTS submitted_at TIMESTAMP;
    ALTER TABLE restock_headers ADD COLUMN IF NOT EXISTS approved_by INTEGER REFERENCES users(id);
    ALTER TABLE restock_headers ADD COLUMN IF NOT EXISTS approved_at TIMESTAMP;
    ALTER TABLE restock_headers ADD COLUMN IF NOT EXISTS decision_remarks TEXT;
    ALTER TABLE restock_headers ADD COLUMN IF NOT EXISTS posted_by INTEGER REFERENCES users(id);
    ALTER TABLE restock_headers ADD COLUMN IF NOT EXISTS posted_at TIMESTAMP;
    ALTER TABLE restock_headers ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP;
    ALTER TABLE stock_count_headers ADD COLUMN IF NOT EXISTS approved_by INTEGER REFERENCES users(id);
    ALTER TABLE stock_count_headers ADD COLUMN IF NOT EXISTS approved_at TIMESTAMP;
    ALTER TABLE stock_count_headers ADD COLUMN IF NOT EXISTS decision_remarks TEXT;
    ALTER TABLE stock_count_headers ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP;
  `);
  try {
    await client.query(`ALTER TABLE inventory_transfers ALTER COLUMN product_id DROP NOT NULL`);
  } catch {
    /* already nullable or constraint name differs */
  }
  try {
    await client.query(`ALTER TABLE inventory_transfers ALTER COLUMN quantity DROP NOT NULL`);
  } catch {
    /* already nullable or constraint name differs */
  }

  await client.query(`
    CREATE TABLE IF NOT EXISTS territory_assignments (
      assignment_id  SERIAL PRIMARY KEY,
      territory_id   INTEGER NOT NULL REFERENCES territories(territory_id) ON DELETE CASCADE,
      user_id        INTEGER NOT NULL REFERENCES users(id),
      role_id        INTEGER REFERENCES roles(role_id),
      created_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(territory_id, user_id)
    );
    CREATE INDEX IF NOT EXISTS idx_territory_assignments_territory ON territory_assignments(territory_id);
    CREATE INDEX IF NOT EXISTS idx_territory_assignments_user ON territory_assignments(user_id);
  `);

  // Territories operational model (status, geometry, default personnel)
  try {
    await client.query(`
      ALTER TABLE territories
        ADD COLUMN IF NOT EXISTS status VARCHAR(20) NOT NULL DEFAULT 'Active',
        ADD COLUMN IF NOT EXISTS latitude DECIMAL(10, 7),
        ADD COLUMN IF NOT EXISTS longitude DECIMAL(10, 7),
        ADD COLUMN IF NOT EXISTS radius_meters INTEGER NOT NULL DEFAULT 800,
        ADD COLUMN IF NOT EXISTS barangay_code VARCHAR(20),
        ADD COLUMN IF NOT EXISTS barangay_name VARCHAR(120),
        ADD COLUMN IF NOT EXISTS municipality_name VARCHAR(120),
        ADD COLUMN IF NOT EXISTS province_name VARCHAR(120),
        ADD COLUMN IF NOT EXISTS created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    `);
    try {
      await client.query(`ALTER TABLE territories ALTER COLUMN coverage_area DROP NOT NULL`);
    } catch {
      /* already nullable */
    }
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_territories_branch_status ON territories (branch_id, status);
      CREATE INDEX IF NOT EXISTS idx_territories_barangay_code ON territories (barangay_code) WHERE barangay_code IS NOT NULL;
      CREATE UNIQUE INDEX IF NOT EXISTS uq_territories_branch_name_active
        ON territories (branch_id, lower(btrim(territory_name)))
        WHERE status = 'Active'
    `);
  } catch (err) {
    console.error('[ensureSchema] territories operational columns:', err.message);
  }

  await client.query(`
    CREATE TABLE IF NOT EXISTS system_settings (
      setting_key   VARCHAR(80) PRIMARY KEY,
      setting_value TEXT,
      updated_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS system_backups (
      backup_id   SERIAL PRIMARY KEY,
      backup_type VARCHAR(30) NOT NULL DEFAULT 'Manual',
      status      VARCHAR(30) NOT NULL DEFAULT 'Completed',
      size_bytes  INTEGER,
      created_by  INTEGER REFERENCES users(id),
      file_name   VARCHAR(200) NOT NULL,
      created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
  `);

  try {
    await client.query(`
      INSERT INTO system_settings (setting_key, setting_value, updated_at)
      VALUES (
        'territory_policies',
        '{"inactivityDays":90,"usageSignals":{"assignments":true,"sales":true,"collections":true,"customerActivity":true},"blockers":{"activeCustomers":true,"overdueBalances":true,"openAssignments":true},"mode":"off","notifyBranchManager":true,"preserveHistory":true}',
        CURRENT_TIMESTAMP
      )
      ON CONFLICT (setting_key) DO NOTHING
    `);
  } catch (err) {
    console.error('[ensureSchema] territory_policies seed:', err.message);
  }

  try {
    await client.query(`
      INSERT INTO system_settings (setting_key, setting_value, updated_at)
      VALUES (
        'user_policies',
        '{"inactivity":{"mode":"off","inactivityDays":null,"includeNeverSignedIn":false,"notifyOperatingManagers":true}}',
        CURRENT_TIMESTAMP
      )
      ON CONFLICT (setting_key) DO NOTHING
    `);
  } catch (err) {
    console.error('[ensureSchema] user_policies seed:', err.message);
  }

  try {
    await client.query(`
      INSERT INTO system_settings (setting_key, setting_value, updated_at)
      VALUES (
        'credit_suggestion_policies',
        '{"revenue_fraction":0.3,"max_first_limit":50000,"min_first_limit":1000,"require_evidence_for_suggestion":false,"territory_buffer_meters":250,"offline_credit_max_age_hours":24}',
        CURRENT_TIMESTAMP
      )
      ON CONFLICT (setting_key) DO NOTHING
    `);
  } catch (err) {
    console.error('[ensureSchema] credit_suggestion_policies seed:', err.message);
  }

  try {
    await client.query(`
      INSERT INTO system_settings (setting_key, setting_value, updated_at)
      VALUES (
        'alert_aging_policies',
        '{"amberHours":24,"redHours":48}',
        CURRENT_TIMESTAMP
      )
      ON CONFLICT (setting_key) DO NOTHING
    `);
  } catch (err) {
    console.error('[ensureSchema] alert_aging_policies seed:', err.message);
  }

  try {
    await client.query(`ALTER TABLE products ADD COLUMN IF NOT EXISTS catalog_review_needed BOOLEAN NOT NULL DEFAULT FALSE`);
    await client.query(`ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS catalog_review_needed BOOLEAN NOT NULL DEFAULT FALSE`);
    await client.query(`ALTER TABLE product_categories ADD COLUMN IF NOT EXISTS catalog_review_needed BOOLEAN NOT NULL DEFAULT FALSE`);
    await client.query(`
      INSERT INTO system_settings (setting_key, setting_value, updated_at)
      VALUES (
        'catalog_policies',
        '{"inactivity":{"mode":"off","inactivityDays":null,"notifyOperatingManagers":true,"preserveHistory":true}}',
        CURRENT_TIMESTAMP
      )
      ON CONFLICT (setting_key) DO NOTHING
    `);
  } catch (err) {
    console.error('[ensureSchema] catalog_policies seed:', err.message);
  }

  // Supplier.contact stores phone numbers; replace name-only seed values.
  await client.query(`
    UPDATE suppliers
    SET contact = '09' || LPAD(((suppliers_id * 7919) % 1000000000)::text, 9, '0'),
        updated_at = NOW()
    WHERE contact IS NULL
       OR TRIM(contact) = ''
       OR contact !~ '[0-9]';
  `);

  // Branch Management: Branch Code, structured address, operations/status policy fields.
  try {
    await client.query(`ALTER TABLE branches ADD COLUMN IF NOT EXISTS branch_code VARCHAR(20)`);
    await client.query(`ALTER TABLE branches ADD COLUMN IF NOT EXISTS address_street VARCHAR(150)`);
    await client.query(`ALTER TABLE branches ADD COLUMN IF NOT EXISTS address_barangay VARCHAR(100)`);
    await client.query(`ALTER TABLE branches ADD COLUMN IF NOT EXISTS address_city VARCHAR(100)`);
    await client.query(`ALTER TABLE branches ADD COLUMN IF NOT EXISTS address_province VARCHAR(100)`);
    await client.query(`ALTER TABLE branches ADD COLUMN IF NOT EXISTS address_zip VARCHAR(20)`);
    await client.query(`ALTER TABLE branches ADD COLUMN IF NOT EXISTS operations_state VARCHAR(20) NOT NULL DEFAULT 'operating'`);
    await client.query(`ALTER TABLE branches ADD COLUMN IF NOT EXISTS operations_reason TEXT`);
    await client.query(`ALTER TABLE branches ADD COLUMN IF NOT EXISTS operations_recorded_at TIMESTAMPTZ`);
    await client.query(`ALTER TABLE branches ADD COLUMN IF NOT EXISTS operations_recorded_by INTEGER`);
    await client.query(`ALTER TABLE branches ADD COLUMN IF NOT EXISTS status_reason TEXT`);
    await client.query(`ALTER TABLE branches ADD COLUMN IF NOT EXISTS status_changed_at TIMESTAMPTZ`);
    await client.query(`ALTER TABLE branches ADD COLUMN IF NOT EXISTS status_changed_by INTEGER`);
    await client.query(`ALTER TABLE branches ADD COLUMN IF NOT EXISTS status_policy_key VARCHAR(40)`);
    await client.query(`ALTER TABLE branches ADD COLUMN IF NOT EXISTS last_activity_at TIMESTAMPTZ`);
    await client.query(`ALTER TABLE branches ADD COLUMN IF NOT EXISTS gcash_account_name VARCHAR(120)`);
    await client.query(`ALTER TABLE branches ADD COLUMN IF NOT EXISTS gcash_mobile VARCHAR(30)`);
    await client.query(`ALTER TABLE branches ADD COLUMN IF NOT EXISTS gcash_qr_image TEXT`);
    await client.query(`ALTER TABLE branches ADD COLUMN IF NOT EXISTS collection_retry_days INTEGER NOT NULL DEFAULT 1`);
    await client.query(`ALTER TABLE branches ADD COLUMN IF NOT EXISTS collection_max_not_available INTEGER NOT NULL DEFAULT 3`);
    await client.query(`ALTER TABLE branches ADD COLUMN IF NOT EXISTS collection_ptp_grace_days INTEGER NOT NULL DEFAULT 1`);
    await client.query(`ALTER TABLE branches ADD COLUMN IF NOT EXISTS collection_ptp_max_days_ahead INTEGER NOT NULL DEFAULT 7`);
    await client.query(`ALTER TABLE branches ADD COLUMN IF NOT EXISTS collection_bm_response_days INTEGER NOT NULL DEFAULT 2`);
    await client.query(`CREATE SEQUENCE IF NOT EXISTS branches_code_seq START 1`);
    await client.query(`
      DO $$
      DECLARE rec RECORD;
      BEGIN
        FOR rec IN SELECT id FROM branches WHERE branch_code IS NULL ORDER BY created_at, id
        LOOP
          UPDATE branches
             SET branch_code = 'BR-' || LPAD(nextval('branches_code_seq')::TEXT, 5, '0')
           WHERE id = rec.id;
        END LOOP;
      END $$;
    `);
    await client.query(`CREATE UNIQUE INDEX IF NOT EXISTS branches_branch_code_key ON branches (branch_code)`);
    await client.query(`
      INSERT INTO system_settings (setting_key, setting_value, updated_at)
      VALUES (
        'branch_policies',
        '{"inactivity":{"mode":"off","inactivityMonths":null,"reactivateOnActivity":true,"notifyOperatingManagers":true}}',
        CURRENT_TIMESTAMP
      )
      ON CONFLICT (setting_key) DO NOTHING
    `);
  } catch (err) {
    console.error('[ensureSchema] branch management controls:', err.message);
  }

  // Audit log enrichment + login lockout fields (safe if migration 052 already applied).
  // Run as separate statements so one failure cannot skip the rest.
  try {
    await client.query(`ALTER TABLE audit_logs ALTER COLUMN user_id DROP NOT NULL`);
    await client.query(`ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS role_name VARCHAR(100)`);
    await client.query(`ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS module VARCHAR(100)`);
    await client.query(`ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS activity VARCHAR(150)`);
    await client.query(`ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS description TEXT`);
    await client.query(`ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS status VARCHAR(50)`);
    await client.query(`ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS affected_record VARCHAR(200)`);
    await client.query(`ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS branch_id INTEGER`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_audit_logs_branch_id ON audit_logs (branch_id)`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_audit_logs_branch_created ON audit_logs (branch_id, created_at DESC)`);
    await client.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS failed_login_count INTEGER NOT NULL DEFAULT 0`);
    await client.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS login_locked_until TIMESTAMP NULL`);
    await client.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT FALSE`);
    await client.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS session_revoked_at TIMESTAMPTZ NULL`);
    await client.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS status_changed_at TIMESTAMPTZ NULL`);
    await client.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS status_changed_by INTEGER NULL REFERENCES users(id)`);
    await client.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS status_reason TEXT NULL`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at ON audit_logs (created_at DESC)`);
    await client.query(`
      UPDATE audit_logs
      SET
        module = COALESCE(module, 'Authentication'),
        activity = COALESCE(activity, action),
        description = COALESCE(description, status_details),
        status = COALESCE(
          status,
          CASE
            WHEN status_details ILIKE '%fail%' THEN 'Failed Login'
            WHEN status_details ILIKE '%success%' THEN 'Successful Login'
            WHEN action ILIKE '%lock%' THEN 'Account Locked'
            ELSE status_details
          END
        )
      WHERE module IS NULL
        AND (action ILIKE '%login%' OR status_details ILIKE '%login%')
    `);
  } catch (err) {
    console.error('[ensureSchema] audit enrichment:', err.message);
  }

  // Super Admin module permission catalog (idempotent by code).
  try {
    await client.query(`
      INSERT INTO permissions (label, description, module, code, status)
      SELECT v.label, v.description, v.module, v.code, 'Active'
      FROM (VALUES
        ('View Dashboard', 'Ability to view the Super Admin system dashboard', 'Dashboard', 'dashboard.view'),
        ('View Users', 'Ability to view the user directory', 'Users', 'users.view'),
        ('Create User', 'Ability to create new user accounts', 'Users', 'users.create'),
        ('Edit User', 'Ability to edit existing user accounts', 'Users', 'users.edit'),
        ('Disable User', 'Ability to disable (soft-delete) user accounts', 'Users', 'users.disable'),
        ('Activate/Deactivate User', 'Ability to change a user account Active/Inactive status', 'Users', 'users.activate'),
        ('View Roles', 'Ability to view roles and the permissions matrix', 'Role & Permissions', 'roles.view'),
        ('Create Role', 'Ability to create roles', 'Role & Permissions', 'roles.create'),
        ('Edit Role', 'Ability to edit roles', 'Role & Permissions', 'roles.edit'),
        ('Archive Role', 'Ability to archive roles', 'Role & Permissions', 'roles.delete'),
        ('Assign Permissions', 'Ability to assign module permissions to users or roles', 'Role & Permissions', 'roles.assign'),
        ('View System Settings', 'Ability to view company and system settings', 'System Settings', 'settings.view'),
        ('Update System Settings', 'Ability to update or reset system settings', 'System Settings', 'settings.update'),
        ('View Backups', 'Ability to view backup history', 'Backup & Restore', 'backup.view'),
        ('Create Backup', 'Ability to create a manual system backup', 'Backup & Restore', 'backup.create'),
        ('Restore Backup', 'Ability to restore settings from a backup', 'Backup & Restore', 'backup.restore'),
        ('Download Backup', 'Ability to download a backup file', 'Backup & Restore', 'backup.download'),
        ('View Database Monitoring', 'Ability to view database and server monitoring', 'Database Monitoring', 'monitoring.view'),
        ('Access Monitoring Details', 'Ability to refresh and inspect monitoring details', 'Database Monitoring', 'monitoring.details'),
        ('View Security Monitoring', 'Ability to view the security monitoring dashboard', 'Security Monitoring', 'security.view'),
        ('View Security Events', 'Ability to view security events', 'Security Monitoring', 'security.events'),
        ('Manage Security Settings', 'Ability to update security event status and run sweeps', 'Security Monitoring', 'security.manage'),
        ('View Audit Logs', 'Ability to view system audit logs', 'Audit Logs', 'audit.view'),
        ('View Audit Details', 'Ability to open full audit log detail records', 'Audit Logs', 'audit.details'),
        ('View Notifications', 'Ability to view the notifications inbox', 'Notifications', 'notifications.view'),
        ('Manage Notifications', 'Ability to mark notifications as read', 'Notifications', 'notifications.manage')
      ) AS v(label, description, module, code)
      WHERE NOT EXISTS (SELECT 1 FROM permissions p WHERE p.code = v.code)
    `);

    await client.query(`
      INSERT INTO role_permissions (role_id, permission_id, granted)
      SELECT r.role_id, p.permission_id, TRUE
      FROM roles r
      CROSS JOIN permissions p
      WHERE r.slug = 'super_admin'
        AND p.code IS NOT NULL
        AND COALESCE(p.status, 'Active') = 'Active'
      ON CONFLICT (role_id, permission_id) DO UPDATE SET granted = TRUE, updated_at = NOW()
    `);

    // Branch Manager: branch-scoped staff User Management (not role assignment / policies).
    await client.query(`
      INSERT INTO role_permissions (role_id, permission_id, granted)
      SELECT r.role_id, p.permission_id, TRUE
      FROM roles r
      CROSS JOIN permissions p
      WHERE r.slug = 'branch_manager'
        AND p.code IN (
          'users.view', 'users.create', 'users.edit', 'users.disable', 'users.activate',
          'roles.view'
        )
        AND COALESCE(p.status, 'Active') = 'Active'
      ON CONFLICT (role_id, permission_id) DO UPDATE SET granted = TRUE, updated_at = NOW()
    `);
  } catch (err) {
    console.error('[ensureSchema] permission catalog:', err.message);
  }

  await client.query(`
    ALTER TABLE field_activity_reports ALTER COLUMN visit_id DROP NOT NULL;
    ALTER TABLE field_activity_reports ADD COLUMN IF NOT EXISTS assignment_id INTEGER;
    ALTER TABLE field_activity_reports ADD COLUMN IF NOT EXISTS customer_id INTEGER;
    ALTER TABLE field_activity_reports ADD COLUMN IF NOT EXISTS severity VARCHAR(20);
    ALTER TABLE field_activity_reports ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ;
    ALTER TABLE field_activity_reports ADD COLUMN IF NOT EXISTS updated_by INTEGER;
    ALTER TABLE field_activity_reports ADD COLUMN IF NOT EXISTS review_status VARCHAR(30) NOT NULL DEFAULT 'Submitted';
    ALTER TABLE field_activity_reports ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ;
    ALTER TABLE field_activity_reports ADD COLUMN IF NOT EXISTS reviewed_by INTEGER;
    ALTER TABLE field_activity_reports ADD COLUMN IF NOT EXISTS review_notes TEXT;
    ALTER TABLE field_activity_reports ADD COLUMN IF NOT EXISTS revision_history_json JSONB NOT NULL DEFAULT '[]'::jsonb;
    ALTER TABLE field_activity_reports ADD COLUMN IF NOT EXISTS photo_exception_reason TEXT;
    ALTER TABLE field_activity_reports ADD COLUMN IF NOT EXISTS is_superseded BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE field_activity_reports ADD COLUMN IF NOT EXISTS superseded_by INTEGER;
    ALTER TABLE field_activity_reports ADD COLUMN IF NOT EXISTS edit_reopened_until TIMESTAMPTZ;
    ALTER TABLE field_activity_reports ADD COLUMN IF NOT EXISTS followup_edit_used BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE field_activity_reports ADD COLUMN IF NOT EXISTS promise_date DATE;
    ALTER TABLE field_activity_reports ADD COLUMN IF NOT EXISTS promised_amount NUMERIC(12, 2);
    ALTER TABLE field_activity_reports ADD COLUMN IF NOT EXISTS next_visit_date DATE;
    ALTER TABLE field_activity_reports ADD COLUMN IF NOT EXISTS follow_up_reason VARCHAR(30);
    ALTER TABLE field_activity_reports ADD COLUMN IF NOT EXISTS not_available_count INTEGER;
    ALTER TABLE field_activity_reports ADD COLUMN IF NOT EXISTS follow_up_status VARCHAR(20) NOT NULL DEFAULT 'open';
    ALTER TABLE field_activity_reports ADD COLUMN IF NOT EXISTS sales_invoice_id INTEGER;
    ALTER TABLE field_activity_reports ADD COLUMN IF NOT EXISTS acknowledged_by INTEGER;
    ALTER TABLE field_activity_reports ADD COLUMN IF NOT EXISTS acknowledged_at TIMESTAMPTZ;
    ALTER TABLE field_activity_reports ADD COLUMN IF NOT EXISTS assignee_collector_id INTEGER;
    ALTER TABLE field_activity_reports ADD COLUMN IF NOT EXISTS excluded_collector_id INTEGER;
    ALTER TABLE field_activity_reports ADD COLUMN IF NOT EXISTS review_by DATE;
    ALTER TABLE field_activity_reports ADD COLUMN IF NOT EXISTS balance_checked BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE field_activity_reports ADD COLUMN IF NOT EXISTS closing_reason VARCHAR(60);

    ALTER TABLE field_visits ADD COLUMN IF NOT EXISTS visit_outcome VARCHAR(40);
    ALTER TABLE field_visits ADD COLUMN IF NOT EXISTS visit_remarks TEXT;
    ALTER TABLE field_visits ADD COLUMN IF NOT EXISTS visited_at TIMESTAMP;
    ALTER TABLE field_visits ADD COLUMN IF NOT EXISTS dispatch_snapshot_json JSONB NOT NULL DEFAULT '{}'::jsonb;

    ALTER TABLE field_visits DROP CONSTRAINT IF EXISTS field_visits_status_check;
    ALTER TABLE field_visits
      ADD CONSTRAINT field_visits_status_check
      CHECK (status IN (
        'Pending',
        'Pending Visit',
        'Scheduled',
        'In Progress',
        'Visited',
        'Follow-up Required',
        'Unsuccessful Visit',
        'Completed',
        'Cancelled'
      ));

    ALTER TABLE collection_payment ADD COLUMN IF NOT EXISTS reference_number VARCHAR(100);
    ALTER TABLE collection_payment ADD COLUMN IF NOT EXISTS payment_proof_image TEXT;
    ALTER TABLE collection_payment ADD COLUMN IF NOT EXISTS early_settlement_discount DECIMAL(12,2);
    ALTER TABLE collection_payment ADD COLUMN IF NOT EXISTS early_settlement_invoice_id INTEGER;
  `);

  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS collection_follow_up_counters (
        customer_id INTEGER NOT NULL REFERENCES customers(customer_id) ON DELETE CASCADE,
        sales_invoice_id INTEGER REFERENCES sales_invoices(sales_invoices_id) ON DELETE SET NULL,
        not_available_count INTEGER NOT NULL DEFAULT 0,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (customer_id)
      )
    `);
    await client.query(`
      ALTER TABLE collection_follow_up_counters
        ADD COLUMN IF NOT EXISTS monitoring_status VARCHAR(20),
        ADD COLUMN IF NOT EXISTS overdue_reason VARCHAR(120),
        ADD COLUMN IF NOT EXISTS reason_recorded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        ADD COLUMN IF NOT EXISTS reason_recorded_at TIMESTAMPTZ,
        ADD COLUMN IF NOT EXISTS monitoring_started_at TIMESTAMPTZ,
        ADD COLUMN IF NOT EXISTS monitoring_closed_at TIMESTAMPTZ,
        ADD COLUMN IF NOT EXISTS monitoring_history JSONB NOT NULL DEFAULT '[]'::jsonb;
      ALTER TABLE collection_follow_up_counters
        DROP CONSTRAINT IF EXISTS collection_follow_up_counters_monitoring_status_check;
      ALTER TABLE collection_follow_up_counters
        ADD CONSTRAINT collection_follow_up_counters_monitoring_status_check
        CHECK (monitoring_status IS NULL OR monitoring_status IN ('open', 'closed'));
      CREATE INDEX IF NOT EXISTS idx_follow_up_counters_monitoring_open
        ON collection_follow_up_counters (monitoring_status)
        WHERE monitoring_status = 'open';
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_far_follow_up_open
      ON field_activity_reports (customer_id, follow_up_status, next_visit_date)
      WHERE follow_up_status = 'open' AND next_visit_date IS NOT NULL
    `);
  } catch (err) {
    console.error('[ensureSchema] collection follow-up:', err.message);
  }

  try {
    await client.query(`
      ALTER TABLE purchase_requests
        ADD COLUMN IF NOT EXISTS visit_id INTEGER REFERENCES field_visits(visit_id) ON DELETE SET NULL;
      CREATE INDEX IF NOT EXISTS idx_purchase_requests_visit_id
        ON purchase_requests (visit_id)
        WHERE visit_id IS NOT NULL;
      ALTER TABLE field_visits
        ADD COLUMN IF NOT EXISTS route_sequence INTEGER;
    `);
  } catch (err) {
    console.error('[ensureSchema] referral visit and route sequence:', err.message);
  }

  // General Collection: one visit per customer per day (sales_invoice_id IS NULL).
  // Spot Cash Cash pickups may use invoice-specific Collection rows the same day.
  try {
    await client.query(`DROP INDEX IF EXISTS uq_field_visits_collection_customer_day`);
    await client.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS uq_field_visits_collection_customer_day
      ON field_visits (customer_id, scheduled_date)
      WHERE visit_type = 'Collection' AND sales_invoice_id IS NULL
    `);
    await client.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS uq_field_visits_collection_spot_cash_invoice
      ON field_visits (sales_invoice_id)
      WHERE visit_type = 'Collection' AND sales_invoice_id IS NOT NULL
    `);
  } catch (err) {
    console.error('[ensureSchema] field_visits unique day index:', err.message);
  }

  try {
    await client.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS uq_far_one_active_per_assignment
      ON field_activity_reports (assignment_id)
      WHERE assignment_id IS NOT NULL AND is_superseded = FALSE
    `);
  } catch (err) {
    console.error('[ensureSchema] FAR one-active-per-assignment index:', err.message);
  }

  await client.query(`
    CREATE TABLE IF NOT EXISTS sales_area_assignments (
      assignment_id   SERIAL PRIMARY KEY,
      branch_id       INTEGER NOT NULL REFERENCES branches(id),
      sales_agent_id  INTEGER NOT NULL REFERENCES users(id),
      assigned_by     INTEGER REFERENCES users(id),
      territory_id    INTEGER REFERENCES territories(territory_id) ON DELETE SET NULL,
      area_name       VARCHAR(150) NOT NULL,
      coverage_notes  TEXT,
      work_date       DATE NOT NULL,
      end_date        DATE,
      status          VARCHAR(20) NOT NULL DEFAULT 'Assigned'
                      CHECK (status IN ('Assigned', 'In Progress', 'Done', 'Not Started', 'Incomplete')),
      latitude        DECIMAL(10, 7),
      longitude       DECIMAL(10, 7),
      radius_meters   INTEGER NOT NULL DEFAULT 800
                      CHECK (radius_meters >= 100 AND radius_meters <= 20000),
      started_at      TIMESTAMP,
      completed_at    TIMESTAMP,
      closure_notes   TEXT,
      closeout_report_id INTEGER REFERENCES field_activity_reports(report_id) ON DELETE SET NULL,
      created_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_sales_area_assignments_agent_date
      ON sales_area_assignments (sales_agent_id, work_date);
    CREATE TABLE IF NOT EXISTS sales_area_assignment_products (
      assignment_id INTEGER NOT NULL REFERENCES sales_area_assignments(assignment_id) ON DELETE CASCADE,
      product_id    INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      PRIMARY KEY (assignment_id, product_id)
    );
  `);

  try {
    await client.query(`
      ALTER TABLE sales_area_assignments
        ADD COLUMN IF NOT EXISTS end_date DATE;
      UPDATE sales_area_assignments
      SET end_date = work_date
      WHERE end_date IS NULL;
      ALTER TABLE sales_area_assignments
        ALTER COLUMN end_date SET DEFAULT CURRENT_DATE;
      ALTER TABLE sales_area_assignments
        ALTER COLUMN end_date SET NOT NULL;
      ALTER TABLE sales_area_assignments
        ADD COLUMN IF NOT EXISTS closure_notes TEXT;
      ALTER TABLE sales_area_assignments
        ADD COLUMN IF NOT EXISTS closeout_report_id INTEGER REFERENCES field_activity_reports(report_id) ON DELETE SET NULL;
      UPDATE sales_area_assignments
      SET status = CASE
        WHEN started_at IS NULL THEN 'Not Started'
        ELSE 'Incomplete'
      END,
      updated_at = CURRENT_TIMESTAMP
      WHERE status = 'Expired';
      ALTER TABLE sales_area_assignments
        DROP CONSTRAINT IF EXISTS sales_area_assignments_status_check;
      ALTER TABLE sales_area_assignments
        ADD CONSTRAINT sales_area_assignments_status_check
        CHECK (status IN ('Assigned', 'In Progress', 'Done', 'Not Started', 'Incomplete'));
      DROP INDEX IF EXISTS uq_sales_area_territory_day;
      DROP INDEX IF EXISTS uq_sales_area_agent_name_day;
      CREATE INDEX IF NOT EXISTS idx_sales_area_assignments_agent_range
        ON sales_area_assignments (sales_agent_id, work_date, end_date);
      CREATE INDEX IF NOT EXISTS idx_sales_area_assignments_territory_range
        ON sales_area_assignments (territory_id, work_date, end_date)
        WHERE territory_id IS NOT NULL;
    `);
  } catch (err) {
    console.error('[ensureSchema] sales_area_assignments date range:', err.message);
  }

  await client.query(`
    ALTER TABLE credit_investigations
      ADD COLUMN IF NOT EXISTS revision_history_json JSONB NOT NULL DEFAULT '[]'::jsonb;
    ALTER TABLE credit_investigations
      ADD COLUMN IF NOT EXISTS resubmitted_at TIMESTAMP;
    ALTER TABLE credit_investigations
      ADD COLUMN IF NOT EXISTS resubmitted_by INTEGER REFERENCES users(id);

    CREATE TABLE IF NOT EXISTS credit_recommendations (
      recommendation_id   SERIAL PRIMARY KEY,
      customer_id         INTEGER NOT NULL REFERENCES customers(customer_id),
      branch_id           INTEGER NOT NULL REFERENCES branches(id),
      recommendation_type VARCHAR(40) NOT NULL,
      trigger_reason      TEXT NOT NULL,
      evidence_json       JSONB NOT NULL DEFAULT '{}'::jsonb,
      risk_level          VARCHAR(20),
      risk_score          INTEGER,
      suggested_action    TEXT,
      status              VARCHAR(30) NOT NULL DEFAULT 'New'
                          CHECK (status IN ('New', 'Watching', 'Converted to CI', 'Dismissed')),
      converted_ci_id     INTEGER REFERENCES credit_investigations(ci_id) ON DELETE SET NULL,
      dismissed_reason    TEXT,
      dismissed_by        INTEGER REFERENCES users(id),
      dismissed_at        TIMESTAMP,
      generated_at        TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      last_evaluated_at   TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      created_at          TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at          TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_credit_recommendations_branch_status
      ON credit_recommendations (branch_id, status);
    CREATE INDEX IF NOT EXISTS idx_credit_recommendations_customer
      ON credit_recommendations (customer_id, status);
  `);

  try {
    await client.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS uq_credit_recommendations_open_type
      ON credit_recommendations (customer_id, recommendation_type)
      WHERE status IN ('New', 'Watching')
    `);
  } catch (err) {
    console.error('[ensureSchema] credit_recommendations unique index:', err.message);
  }

  await client.query(`
    ALTER TABLE operational_alerts ADD COLUMN IF NOT EXISTS source_key VARCHAR(160);
    ALTER TABLE operational_alerts ADD COLUMN IF NOT EXISTS entity_type VARCHAR(40);
    ALTER TABLE operational_alerts ADD COLUMN IF NOT EXISTS entity_id INTEGER;
    ALTER TABLE operational_alerts ADD COLUMN IF NOT EXISTS link_path VARCHAR(240);
    ALTER TABLE operational_alerts ADD COLUMN IF NOT EXISTS resolution_note TEXT;
    ALTER TABLE operational_alerts ADD COLUMN IF NOT EXISTS resolved_by INTEGER;
    ALTER TABLE operational_alerts ADD COLUMN IF NOT EXISTS assigned_at TIMESTAMP;
    ALTER TABLE operational_alerts ADD COLUMN IF NOT EXISTS escalated_at TIMESTAMP;
    ALTER TABLE operational_alerts ADD COLUMN IF NOT EXISTS escalation_reason TEXT;
  `);

  try {
    await client.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS uq_operational_alerts_open_source_key
        ON operational_alerts (source_key)
        WHERE status = 'Open' AND source_key IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_operational_alerts_status ON operational_alerts (status);
      CREATE INDEX IF NOT EXISTS idx_operational_alerts_severity ON operational_alerts (severity);
      CREATE INDEX IF NOT EXISTS idx_operational_alerts_branch_status ON operational_alerts (branch_id, status);
    `);
  } catch (err) {
    console.error('[ensureSchema] operational_alerts indexes:', err.message);
  }

  await client.query(`
    CREATE TABLE IF NOT EXISTS collector_unavailability (
      unavailability_id   SERIAL PRIMARY KEY,
      branch_id           INTEGER NOT NULL REFERENCES branches(id),
      collector_id        INTEGER NOT NULL REFERENCES users(id),
      start_date          DATE NOT NULL,
      end_date            DATE NOT NULL,
      status              VARCHAR(20) NOT NULL DEFAULT 'Requested',
      source              VARCHAR(20) NOT NULL DEFAULT 'self',
      reason              VARCHAR(500),
      review_notes        VARCHAR(500),
      created_by          INTEGER REFERENCES users(id),
      reviewed_by         INTEGER REFERENCES users(id),
      reviewed_at         TIMESTAMP,
      created_at          TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at          TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    ALTER TABLE collector_unavailability
      ADD COLUMN IF NOT EXISTS review_notes VARCHAR(500);
    ALTER TABLE collector_unavailability
      ADD COLUMN IF NOT EXISTS evidence_photo TEXT;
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
      status                  VARCHAR(20) NOT NULL DEFAULT 'Active',
      notes                   VARCHAR(500),
      unavailability_id       INTEGER REFERENCES collector_unavailability(unavailability_id) ON DELETE SET NULL,
      created_by              INTEGER REFERENCES users(id),
      created_at              TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at              TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    ALTER TABLE collector_book_coverage
      ADD COLUMN IF NOT EXISTS zone_id INTEGER REFERENCES territories(territory_id) ON DELETE SET NULL;
    CREATE INDEX IF NOT EXISTS idx_collector_book_coverage_primary_dates
      ON collector_book_coverage (primary_collector_id, start_date, end_date);
    CREATE INDEX IF NOT EXISTS idx_collector_book_coverage_covering_dates
      ON collector_book_coverage (covering_collector_id, start_date, end_date);
    CREATE INDEX IF NOT EXISTS idx_collector_book_coverage_branch_status
      ON collector_book_coverage (branch_id, status);
    CREATE INDEX IF NOT EXISTS idx_collector_book_coverage_zone
      ON collector_book_coverage (primary_collector_id, zone_id, start_date, end_date);
  `);

  try {
    await client.query(`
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
          AND pg_get_constraintdef(con.oid) ILIKE '%status%'
          AND pg_get_constraintdef(con.oid) NOT ILIKE '%Rejected%';
        IF cname IS NOT NULL THEN
          EXECUTE format('ALTER TABLE collector_unavailability DROP CONSTRAINT %I', cname);
        END IF;
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint WHERE conname = 'collector_unavailability_status_check'
        ) THEN
          ALTER TABLE collector_unavailability
            ADD CONSTRAINT collector_unavailability_status_check
            CHECK (status IN ('Requested', 'Confirmed', 'Cancelled', 'Rejected'));
        END IF;
      END $$;
    `);
  } catch (err) {
    console.error('[ensureSchema] collector_unavailability status check:', err.message);
  }

  try {
    await client.query(`
      UPDATE products p
      SET supplier_id = r.supplier_id
      FROM (
        SELECT l.product_id, h.supplier_id,
               ROW_NUMBER() OVER (PARTITION BY l.product_id ORDER BY h.received_date DESC, h.restock_id DESC) AS rn
        FROM restock_lines l
        JOIN restock_headers h ON h.restock_id = l.restock_id
        WHERE h.supplier_id IS NOT NULL
      ) r
      WHERE p.id = r.product_id AND r.rn = 1 AND p.supplier_id IS NULL;

      -- If any products still have no supplier_id, assign an active supplier
      UPDATE products p
      SET supplier_id = s.suppliers_id
      FROM (
        SELECT suppliers_id,
               ROW_NUMBER() OVER (ORDER BY suppliers_id) AS rn,
               COUNT(*) OVER () AS total
        FROM suppliers
        WHERE status = 'Active'
      ) s
      WHERE p.supplier_id IS NULL
        AND s.total > 0
        AND s.rn = ((p.id % s.total) + 1);
    `);
  } catch (err) {
    console.error('[ensureSchema] products supplier_id link:', err.message);
  }

  try {
    const inserted = await backfillMissingDigitalReceipts(client);
    if (inserted > 0) {
      console.info(`[ensureSchema] digital_receipts backfill: inserted ${inserted} missing rows`);
    }
  } catch (err) {
    console.error('[ensureSchema] digital_receipts backfill:', err.message);
  }
}
