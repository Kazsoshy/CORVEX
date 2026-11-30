# Migration review checklist

Complete this checklist **before** proposing or committing a new SQL migration or schema change.

## Current change: `098_bm_user_management_permissions.sql`

### 1. Search first

- [x] Extends existing `role_permissions` / permissions catalog — no new tables
- [x] Grants only `users.*` + `roles.view` to `branch_manager` (not `roles.assign` / destructive system ops)
- [x] Not a parallel identity/balance/payment ledger structure

### 2. Justify

- [x] BM branch-scoped User Management (Collectors / Sales / Warehouse) needs catalog permissions for `/api/users` and `/api/roles` GET
- [x] Unique `098_` prefix
- [x] Added to `backend/run_migrations.js`
- [x] Mirrored in `backend/lib/ensureSchema.js`

### 3. Safety

- [x] Additive `role_permissions` upsert only
- [x] Backward-compatible
- [x] No destructive SQL (`DROP TABLE` / `TRUNCATE` / mass `DELETE`)

### 4. Verify

- [x] `npm run check:migrations` (run with implement)
- [ ] Local migrate smoke (`098_bm_user_management_permissions.sql`)
- [x] No production execution without separate approval

**Agents:** if any box is unchecked, stop and ask the user rather than inventing a parallel schema.
