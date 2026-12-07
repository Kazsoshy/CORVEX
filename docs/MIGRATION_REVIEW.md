# Migration review checklist

## Current change: `107_alerts_refused_dispatch_only.sql`

### 1. Search first

- [x] Extends existing `operational_alerts` severity CHECK — no new tables
- [x] Resolves open Refused/Dispute FAR-linked alerts only

### 2. Justify

- [x] Refused/Dispute decided on Collector Dispatch — alerts were duplicates
- [x] Severity CHECK must accept FAR labels (Critical/High/Medium/Low)
- [x] Unique `107_` prefix; registered in `run_migrations.js`
- [x] Non-destructive (UPDATE + constraint replace; no DELETE of data rows)

### 3. Safety

- [x] No DROP TABLE / TRUNCATE
- [x] Keeps Safety/Location/stockout/ad-hoc alerts open
- [x] Idempotent for already-resolved rows

### 4. Verify

- [x] `npm run check:migrations`
- [x] Local migrate smoke (`107_alerts_refused_dispatch_only.sql` applied)
- [x] No production execution without separate approval
