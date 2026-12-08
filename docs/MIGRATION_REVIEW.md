# Migration review checklist

## Current change: `109_password_reset_requests.sql`

### 1. Search first

- [x] No existing password-reset-request table; `/password-reset` is a static notice only
- [x] Reuses `users`, `branches`, `notifications` (via app code), temporary-password handoff
- [x] Does not fork customer/user identity tables

### 2. Justify

- [x] FR-04…07 admin account recovery + FR-39 operational dashboard notifications
- [x] Stores pending forgot-password requests so OM/BM can be notified and fulfill via existing temp-password flows
- [x] Unique `109_` prefix; registered in `run_migrations.js`
- [x] Non-destructive (CREATE TABLE / INDEX IF NOT EXISTS)

### 3. Safety

- [x] No DROP TABLE / TRUNCATE / mass DELETE
- [x] FKs use ON DELETE SET NULL so user/branch removal does not cascade-delete audit of requests
- [x] Status/account_kind constrained by CHECK

### 4. Verify

- [x] `npm run check:migrations`
- [x] Local migrate smoke
- [ ] No production execution without separate approval
