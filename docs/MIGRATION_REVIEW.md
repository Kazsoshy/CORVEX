# Migration review checklist

## Current change: `108_collection_case_workflow.sql`

### 1. Search first

- [x] Extends existing `field_activity_reports` + `branches` — no new tables
- [x] Reuses follow-up / ack / operational_alerts / notifications
- [x] `return_visit` added to existing `follow_up_reason` CHECK (not a parallel status table)

### 2. Justify

- [x] Per-case assignee + excluded collector required so SAW honors Send another / Hostile without changing `account_manager_id`
- [x] `review_by` distinct from `next_visit_date` (hold clock vs SAW return)
- [x] `balance_checked` + `closing_reason` enforce Dispute / Close rules
- [x] `collection_bm_response_days` is collection-desk config (Spot Cash `bm_response_days` stays separate)
- [x] Unique `108_` prefix; registered in `run_migrations.js`
- [x] Non-destructive (ADD COLUMN IF NOT EXISTS + CHECK replace)

### 3. Safety

- [x] No DROP TABLE / TRUNCATE / mass DELETE
- [x] DROP CONSTRAINT only replaces the follow_up_reason CHECK (idempotent recreate)
- [x] Defaults: `balance_checked=false`, `collection_bm_response_days=2`

### 4. Verify

- [ ] `npm run check:migrations`
- [ ] Local migrate smoke
- [ ] No production execution without separate approval
