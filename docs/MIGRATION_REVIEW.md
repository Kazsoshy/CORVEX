# Migration review checklist

Complete this checklist **before** proposing or committing a new SQL migration or schema change.

## Current change: `106_resolve_non_urgent_operational_alerts.sql`

### 1. Search first

- [x] Reuses `operational_alerts` — no new tables
- [x] Writers for stock-count / territory / branch-transfer removed in application code
- [x] Field Incident + Inventory Stockout writers retained

### 2. Justify

- [x] Alerts desk principle: urgent only when no other decision page
- [x] One-time resolve of open non-urgent rows with note `Handled in Approval Center`
- [x] Unique `106_` prefix; registered in `backend/run_migrations.js`
- [x] Non-destructive (UPDATE status only; no DELETE/DROP)

### 3. Safety

- [x] No schema DROP / TRUNCATE
- [x] Does not touch Field Incident or stockout open rows
- [x] Idempotent for already-resolved rows (WHERE status = 'Open')

### 4. Verify

- [x] `npm run check:migrations`
- [x] Local migrate smoke (`106_resolve_non_urgent_operational_alerts.sql`)
- [x] No production execution without separate approval

**Agents:** if any box is unchecked, stop and ask the user rather than inventing a parallel schema.
