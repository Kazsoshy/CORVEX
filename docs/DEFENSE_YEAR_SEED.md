# Defense-year seed (preserve live users)

Builds synthetic operational history for **2025-12-09 → 2026-12-08** without touching live Super Admin / OM / BM accounts.

## Script

- [`backend/scripts/seed_defense_year_history.js`](../backend/scripts/seed_defense_year_history.js)
- npm: `PRESERVE_USERS=YES npm run seed:defense-year`

## Safety rules

- Requires `PRESERVE_USERS=YES`.
- Never deletes or updates the five protected production emails:
  - `superadmin@corvexph.site`
  - `bianca.yap@corvexph.site`
  - `roberto.santos@corvexph.site`
  - `maria.reyes@corvexph.site`
  - `antonio.cruz@corvexph.site`
- Clears operational tables only (`customers`, invoices, collections, inventory docs, etc.).
- Keeps `users`, `roles`, `branches`, and BM `manager_id` links.
- Creates missing collectors / sales / warehouse per branch (password `Corvex@2026` for **new** staff only).
- Assigns barangay territories in **geographic clusters** (contiguous lat/lon chunks) so one collector’s permanent book is not scattered across distant zones (e.g. Buhangin vs Tibungco).
- Refuses non-localhost unless `CONFIRM_DEFENSE_SEED=YES`.

### Repair cross-zone Primary books (without full reseed)

```bash
# dry run
node backend/scripts/repair_collector_geo_assignments.js

# apply Primary Collector realignment to zone-staffed collectors
APPLY=1 node backend/scripts/repair_collector_geo_assignments.js
```

## Recommended flow

1. Take a fresh production `pg_dump` (keep off-server copy).
2. Confirm `schema_migrations` includes `111_normalization_expand.sql` and `112_normalization_contract.sql`.
3. Restore dump into local `corvex_defense`.
4. Run `PRESERVE_USERS=YES DB_NAME=corvex_defense npm run seed:defense-year`.
5. Verify protected emails + password hashes unchanged; check monthly invoice counts.
6. Dump seeded DB and restore on the VPS during a short maintenance window; restart API.

## Do not use on production

- `npm run seed:operational-demo`
- `npm run seed:reset-demo`

Those wipe users.

---

## Related: consolidated CI demo (CONTRA-02)

Additive seed only (no user wipe):

```bash
# local
npm run seed:consolidated-ci

# deployed / non-localhost
CONFIRM_CONSOLIDATED_CI_SEED=YES npm run seed:consolidated-ci
```

Creates a **Pending** Davao CI plus a linked General Santos customer (same phone + verified ID) with unsettled balance so BM can open **Credit Investigations → Consolidated obligations** and test the acknowledgment gate. Script: `backend/scripts/seed_consolidated_ci_demo.js`.

---

## Related: Operating Manager demo (Approval Center + Delinquency)

Additive seed only (no user wipe):

```bash
# local
npm run seed:om-demo

# deployed / non-localhost
CONFIRM_OM_SEED=YES npm run seed:om-demo
```

Seeds pending OM Approval Center queues (escalated CI above BM ceiling, inventory transfers, central restocks, Pending OM branch transfers) plus overdue installment accounts across aging buckets for Reports → Delinquency. Script: `backend/scripts/seed_operating_manager_demo.js`. Marker: `om-demo-seed` / `OM-DEMO-*`.
