# Migration review checklist

## Current change: `108_credit_consent.sql`

### 1. Search first

- [x] Extends existing `customers` and `credit_investigations` — no new tables
- [x] Privacy ack pattern already on customers (`privacy_notice_*`); credit consent mirrors that shape
- [x] Reuses `createCreditReview` / `resubmitCreditReview` as single write path

### 2. Justify

- [x] Phase 2 privacy plan: store versioned credit / cross-branch consent per application
- [x] Unique `108_` prefix; registered in `run_migrations.js`
- [x] Non-destructive (`ADD COLUMN IF NOT EXISTS` only)

### 3. Safety

- [x] No DROP TABLE / TRUNCATE
- [x] Existing CI rows remain valid with NULL consent (new submits require consent)
- [x] Idempotent column adds

### 4. Verify

- [x] `npm run check:migrations`
- [x] Local migrate smoke (`108_credit_consent.sql` applied)
- [x] No production execution without separate approval
