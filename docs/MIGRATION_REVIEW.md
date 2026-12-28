# Migration review checklist

## Current change: `123_referral_visit_and_route_sequence.sql`

### 1. Search first

- [x] Referrals stay on `purchase_requests` (`request_type = 'referral'`); no parallel referral table
- [x] `field_visits` had no column for the published stop order

### 2. Justify

- [x] `purchase_requests.visit_id` links a referral to the visit whose outcome updates its status
- [x] `field_visits.route_sequence` stores the generated collection visit sequence
- [x] Unique `123_` prefix; registered in `run_migrations.js`

### 3. Safety

- [x] No DROP TABLE / TRUNCATE / mass DELETE
- [x] Existing rows keep NULL values
- [x] Mirrored in `ensureSchema.js`

### 4. Verify

- [x] `npm run check:migrations`
- [x] Local migrate smoke when DB is available
- [ ] No production execution without separate approval

---

## Previous change: `122_overdue_monitoring.sql`

### 1. Search first

- [x] Extends existing `collection_follow_up_counters` (one row per customer)
- [x] Follow-up detail stays in `field_activity_reports`; customer endorsements remain separate

### 2. Justify

- [x] Long overdue monitoring needs status, reason, recorder, dates, and history (FR-37 / FR-38)
- [x] Unique `122_` prefix; registered in `run_migrations.js`
- [x] Non-destructive (`ADD COLUMN IF NOT EXISTS`, CHECK, partial index)

### 3. Safety

- [x] No DROP TABLE / TRUNCATE / mass DELETE
- [x] Existing counter rows keep `monitoring_status = NULL`
- [x] Mirrored in `ensureSchema.js`

### 4. Verify

- [x] `npm run check:migrations`
- [x] Local migrate smoke when DB is available
- [ ] No production execution without separate approval

---

## Previous change: `121_customer_portal_invite_status.sql`

### 1. Search first

- [x] Reuses `customers.portal_status`, `customers.user_id`, and `customer_portal_invitations`
- [x] No parallel customer login or invitation tables
- [x] Live DB: no duplicate `customers.user_id` values before unique index

### 2. Justify

- [x] Sales Agents need Invitation Failed after Gmail/SMTP delivery fails (FR-01, FR-04, REQ-ROLE-06)
- [x] Unique `121_` prefix; registered in `run_migrations.js`
- [x] Non-destructive (widen CHECK, unique index)

### 3. Safety

- [x] No DROP TABLE / TRUNCATE / mass DELETE
- [x] Existing statuses `none`, `pending`, `invited`, `active` remain valid
- [x] Mirrored in `ensureSchema.js`

### 4. Verify

- [x] `npm run check:migrations`
- [x] Local migrate smoke when DB is available
- [ ] No production execution without separate approval

---

## Previous change: `120_inventory_transfer_requests.sql`

### 1. Search first

- [x] Extends existing `inventory_transfers` — no parallel request or transfer table
- [x] Reuses delivery scheduling, `branch_vehicles`, and transfer lines from 114–116
- [x] No existing `initiation_kind` column found before this change

### 2. Justify

- [x] Requesting branch must pull stock from a supplying branch (FR-22…25 / REQ-INV-03)
- [x] Unique `120_` prefix; registered in `run_migrations.js`
- [x] Non-destructive (`ADD COLUMN IF NOT EXISTS`, widen CHECK, index)

### 3. Safety

- [x] No DROP TABLE / TRUNCATE / mass DELETE
- [x] Existing transfers default `initiation_kind = 'outbound'`
- [x] Status CHECK keeps historical values and adds `Cancelled` only
- [x] Mirrored in `ensureSchema.js`

### 4. Verify

- [x] `npm run check:migrations`
- [x] Local migrate smoke when DB is available
- [ ] No production execution without separate approval

---

## Previous change: `119_customer_field_referral.sql`

### 1. Search first

- [x] Extends existing `purchase_requests` — no parallel lead or referral table
- [x] Reuses customer identity (`customers` + `customerDuplicateLookup`) when a referred person is already on file
- [x] Field visits still require `customer_id`; referred prospects are linked or created as customers

### 2. Justify

- [x] Customer portal referral of a new/other person to a chosen sales agent; sales agent visit list (REQ-UR-04)
- [x] Unique `119_` prefix; registered in `run_migrations.js`
- [x] Non-destructive (`ADD COLUMN IF NOT EXISTS` + backfill of `request_type` only)

### 3. Safety

- [x] No DROP TABLE / TRUNCATE / mass DELETE
- [x] Existing purchase and assistance rows keep their meaning via `request_type` backfill
- [x] Idempotent column/index adds; mirrored in `ensureSchema.js`

### 4. Verify

- [x] `npm run check:migrations`
- [x] Local migrate smoke when DB is available
- [ ] No production execution without separate approval

---

## Previous change: `118_customer_blacklist.sql`

### 1. Search first

- [x] Extends existing `customer_credit_info` — no parallel customer/credit tables
- [x] No existing `is_blacklisted` / blacklist columns found before this change
- [x] Reuses BM/OM branchOps for toggle; installment/CI gates reuse sales + credit review paths

### 2. Justify

- [x] REQ-PAY-08: Branch Manager blacklist flag blocks new arrangements without manager approval
- [x] Unique `118_` prefix; registered in `run_migrations.js`
- [x] Non-destructive (`ADD COLUMN IF NOT EXISTS` + partial index only)

### 3. Safety

- [x] No DROP TABLE / TRUNCATE / mass DELETE
- [x] Existing rows default `is_blacklisted = FALSE`
- [x] Idempotent column/index adds; mirrored in `ensureSchema.js`

### 4. Verify

- [x] `npm run check:migrations`
- [ ] Local migrate smoke when DB is available
- [ ] No production execution without separate approval

---

## Previous change: `117_field_visit_statuses.sql`

### 1. Search first

- [x] Extends existing `field_visits.status` CHECK — no parallel visit tables
- [x] Keeps legacy `Pending` / `Completed` for collectors
- [x] Shared vocabulary in `backend/lib/fieldVisitStatuses.js`

### 2. Justify

- [x] Sales Agent visit progress needs Scheduled / In Progress / Follow-up / Unsuccessful / Cancelled (FR-16…20 / REQ-UR-04)
- [x] Unique `117_` prefix; registered in `run_migrations.js`
- [x] Non-destructive (`DROP CONSTRAINT` then widen CHECK only)

### 3. Safety

- [x] No DROP TABLE / TRUNCATE / mass DELETE
- [x] Existing Pending/Completed rows remain valid
- [x] Mirrored in `ensureSchema.js`

### 4. Verify

- [ ] `npm run check:migrations`
- [ ] Local migrate smoke when DB is available
- [ ] No production execution without separate approval

---

## Previous change: `116_transfer_delivery_status_history.sql`

### 1. Search first

- [x] Extends existing `inventory_transfers.delivery_status` CHECK — no parallel transfer tables
- [x] Adds `inventory_transfer_delivery_history` for schedule/transport audit trail (no competing audit system)
- [x] Reuses `branch_vehicles` + delivery scheduling from `114` / transport flag from `115`

### 2. Justify

- [x] Warehouse inter-branch delivery needs Delayed / Rejected / Cancelled statuses + change history (FR-22…25 / REQ-INV-03)
- [x] Unique `116_` prefix; registered in `run_migrations.js`
- [x] Non-destructive (`DROP CONSTRAINT` then widen CHECK; `CREATE TABLE IF NOT EXISTS`; status backfill for rejected only)

### 3. Safety

- [x] No DROP TABLE / TRUNCATE / mass DELETE of business rows
- [x] Rejected transfers only update `delivery_status` when not already Rejected
- [x] Idempotent table/index adds; mirrored in `ensureSchema.js`

### 4. Verify

- [x] `npm run check:migrations`
- [x] Local migrate smoke (`116_transfer_delivery_status_history.sql`)
- [ ] No production execution without separate approval

---

## Previous change: `115_location_verify_transport_flag.sql`

### 1. Search first

- [x] Extends existing `customers` (map pin trust) — no parallel geo tables
- [x] Extends existing `inventory_transfers` with `transport_available` — reuses delivery scheduling from `114`
- [x] No existing `location_verified` / transport-unavailable flag found before this change

### 2. Justify

- [x] Collector route accuracy: distinguish verified vs unverified pins (FR-28…30)
- [x] Inter-branch transfers: allow submit when no truck is free, surface condition to BM/OM (FR-22…25)
- [x] Unique `115_` prefix; registered in `run_migrations.js`
- [x] Non-destructive (`ADD COLUMN IF NOT EXISTS` only)

### 3. Safety

- [x] No DROP TABLE / TRUNCATE / mass DELETE
- [x] Existing customers default `location_verified = FALSE`; existing transfers default `transport_available = TRUE`
- [x] Idempotent column adds; mirrored in `ensureSchema.js`

### 4. Verify

- [x] `npm run check:migrations`
- [ ] Local migrate smoke (`115_location_verify_transport_flag.sql`) — apply via `node backend/run_migrations.js` when DB is available
- [ ] No production execution without separate approval

---

## Previous change: `114_transfer_delivery_scheduling.sql`

### 1. Search first

- [x] Extends existing `inventory_transfers` (REQ-INV-03 / FR-22…25); no parallel transfer tables
- [x] No existing vehicle/fleet table; adds minimal `branch_vehicles` for transfer logistics only
- [x] Reuses transfer notifications pattern in `inventoryTransferNotifications.js`

### 2. Justify

- [x] Warehouse inter-branch delivery date + transport availability on existing transfer workflow
- [x] Unique `114_` prefix; registered in `run_migrations.js`
- [x] Non-destructive (`CREATE TABLE IF NOT EXISTS`, `ADD COLUMN IF NOT EXISTS`, seed INSERT only when empty)

### 3. Safety

- [x] No DROP TABLE / TRUNCATE / mass DELETE of business rows
- [x] Existing transfers remain valid (`requested_delivery_date` nullable for legacy rows; new creates require it in API)
- [x] Idempotent column/table adds

### 4. Verify

- [x] `npm run check:migrations`
- [x] Local migrate smoke (`114_transfer_delivery_scheduling.sql`)
- [x] No production execution without separate approval

---

## Previous change: `113_credit_consent.sql` (merged from `This`, renumbered from `108`)

### 1. Search first

- [x] Extends existing `customers` and `credit_investigations` — no new tables
- [x] Privacy ack pattern already on customers (`privacy_notice_*`); credit consent mirrors that shape
- [x] Reuses `createCreditReview` / `resubmitCreditReview` as single write path

### 2. Justify

- [x] Phase 2 privacy plan: store versioned credit / cross-branch consent per application
- [x] Unique `113_` prefix; registered in `run_migrations.js`
- [x] Non-destructive (`ADD COLUMN IF NOT EXISTS` only)

### 3. Safety

- [x] No DROP TABLE / TRUNCATE
- [x] Existing CI rows remain valid with NULL consent (new submits require consent)
- [x] Idempotent column adds

### 4. Verify

- [x] `npm run check:migrations`
- [x] Local migrate smoke (`113_credit_consent.sql` applied)
- [x] No production execution without separate approval
