# Migration review checklist

Complete this checklist **before** proposing or committing a new SQL migration or schema change.

## Current change: `100_collection_early_settlement.sql`

### 1. Search first

- [x] Extends existing `collection_payment` — no new tables
- [x] Reuses existing `sales_invoice_adjustments` for discount audit (no parallel ledger)
- [x] Not a fork of customer balances or payment history

### 2. Justify

- [x] Phase 2 Collection Log: first-month early settlement posts cash + writes off policy savings
- [x] Unique `100_` prefix (avoids known 051/052/053/060 collisions)
- [x] Added to `backend/run_migrations.js`
- [x] Mirrored in `backend/lib/ensureSchema.js`

### 3. Safety

- [x] Additive columns only (`early_settlement_discount`, `early_settlement_invoice_id`)
- [x] Backward-compatible (NULL when not used)
- [x] No destructive SQL (`DROP TABLE` / `TRUNCATE` / mass `DELETE`)

### 4. Verify

- [x] `npm run check:migrations` (run with implement)
- [ ] Local migrate / ensureSchema smoke (columns also mirrored in ensureSchema)
- [x] No production execution without separate approval

**Agents:** if any box is unchecked, stop and ask the user rather than inventing a parallel schema.
