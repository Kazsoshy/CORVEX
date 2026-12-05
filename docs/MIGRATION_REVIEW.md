# Migration review checklist

Complete this checklist **before** proposing or committing a new SQL migration or schema change.

## Current change: `104_field_outcome_bm_review.sql`

### 1. Search first

- [x] Extends existing `notifications` and `field_activity_reports` — no new identity/balance tables
- [x] Reuses collection follow-up (`bm_review` / `dispute_hold`) and existing inbox notifications

### 2. Justify

- [x] BM field-outcome inbox needs priority (urgent vs normal) for Refused / dispute / safety
- [x] Acknowledgement gate (`acknowledged_by` / `acknowledged_at`) before BM decisions
- [x] Unique `104_` prefix
- [x] Added to `backend/run_migrations.js`
- [x] Mirrored in `backend/lib/ensureSchema.js`

### 3. Safety

- [x] Additive columns only (`priority`, `acknowledged_by`, `acknowledged_at`)
- [x] Nullable ack fields; priority defaults to `normal` — existing rows remain valid
- [x] No destructive SQL

### 4. Verify

- [x] `npm run check:migrations`
- [x] Local migrate / ensureSchema smoke (`104_field_outcome_bm_review.sql` applied)
- [x] No production execution without separate approval

**Agents:** if any box is unchecked, stop and ask the user rather than inventing a parallel schema.
