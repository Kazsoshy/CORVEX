# Migration review checklist

Complete this checklist **before** proposing or committing a new SQL migration or schema change.

## Current change: `097_collector_unavailability_reject.sql`

### 1. Search first

- [x] Extends existing `collector_unavailability` (096) — no parallel leave/coverage table
- [x] `Rejected` status distinct from collector self-`Cancelled`; `review_notes` separate from request `reason`
- [x] Not a parallel identity/balance/payment ledger structure

### 2. Justify

- [x] BM must reject collector self-requests with a visible reason
- [x] Unique `097_` prefix
- [x] Added to `backend/run_migrations.js`
- [x] Mirrored in `backend/lib/ensureSchema.js` (`review_notes` column)

### 3. Safety

- [x] Additive column + status CHECK expansion only
- [x] Backward-compatible (existing Requested/Confirmed/Cancelled rows unchanged)
- [x] No destructive SQL (`DROP TABLE` / `TRUNCATE` / mass `DELETE`)

### 4. Verify

- [x] `npm run check:migrations` (run with implement)
- [x] Local migrate smoke (`097_collector_unavailability_reject.sql`)
- [x] No production execution without separate approval

**Agents:** if any box is unchecked, stop and ask the user rather than inventing a parallel schema.
