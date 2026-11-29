# Migration review checklist

Complete this checklist **before** proposing or committing a new SQL migration or schema change.

## Current change: `095_far_followup_edit_used.sql`

### 1. Search first

- [x] Searched `edit_reopened_until` / FAR review columns — reopen window exists; no one-shot consume flag yet
- [x] Extending `field_activity_reports` (same FAR review/edit pattern)
- [x] Not a parallel identity/balance/payment ledger structure

### 2. Justify

- [x] After Needs Follow-up or BM reopen, SA may edit once; then hard-lock until BM reopens again (plan 1A/2A)
- [x] Documented in migration header
- [x] Unique `095_` prefix
- [x] Added to `backend/run_migrations.js`
- [x] Mirrored in `backend/lib/ensureSchema.js`

### 3. Safety

- [x] Non-destructive `ADD COLUMN IF NOT EXISTS` + NOT NULL DEFAULT FALSE
- [x] Backward-compatible (existing rows remain editable under coverage-day until follow-up cycle)
- [x] No destructive SQL

### 4. Verify

- [x] `npm run check:migrations` (run with implement)
- [ ] Local migrate smoke
- [x] No production execution without separate approval

**Agents:** if any box is unchecked, stop and ask the user rather than inventing a parallel schema.
