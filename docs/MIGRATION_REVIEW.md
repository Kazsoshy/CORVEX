# Migration review checklist

Complete this checklist **before** proposing or committing a new SQL migration or schema change.

## Current change: `105_field_visit_dispatch_snapshot.sql`

### 1. Search first

- [x] Extends existing `field_visits` — no new identity/balance tables
- [x] Reuses publish path (`assignCollectionVisits`) and Completed Route read

### 2. Justify

- [x] Completed Route was recomputing live outstanding + follow-up chips (post-visit), which rewrote why the stop was dispatched
- [x] Need a frozen pre-visit snapshot at Confirm & Publish
- [x] Unique `105_` prefix
- [x] Added to `backend/run_migrations.js`
- [x] Mirrored in `backend/lib/ensureSchema.js`

### 3. Safety

- [x] Additive column only (`dispatch_snapshot_json JSONB NOT NULL DEFAULT '{}'` )
- [x] Existing visits keep empty snapshot and fall back to live fields
- [x] No destructive SQL

### 4. Verify

- [x] `npm run check:migrations`
- [x] Local migrate / ensureSchema smoke
- [x] No production execution without separate approval

**Agents:** if any box is unchecked, stop and ask the user rather than inventing a parallel schema.
