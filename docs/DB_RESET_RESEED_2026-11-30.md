# CORVEX DB reset and operational reseed — completion report

**Date:** 2026-11-30  
**Scope:** Local development only (`DB_HOST=localhost`, `DB_NAME=corvex`)  
**Seeder:** `backend/scripts/seed_operational_demo.js` (`npm run seed:operational-demo`)

---

## Environment gate

| Check | Result |
| --- | --- |
| Host | `localhost` |
| Database | `corvex` |
| `NODE_ENV` | not production |
| Action | Proceeded with backup → DROP/CREATE → migrate → seed |

---

## Backup

| Field | Value |
| --- | --- |
| Path | `backups/corvex_pre_reset_20261130_2045.sql` |
| Size | ~4.3 MB (4,332,100 bytes) |
| Tool | `pg_dump` (PostgreSQL 18) |

Restore example (local only):

```bash
psql -h localhost -U postgres -c "DROP DATABASE IF EXISTS corvex;"
psql -h localhost -U postgres -c "CREATE DATABASE corvex;"
psql -h localhost -U postgres -d corvex -f backups/corvex_pre_reset_20261130_2045.sql
```

---

## Reset procedure executed

1. Verified local gate.
2. Full `pg_dump` backup (above).
3. `DROP DATABASE corvex` / `CREATE DATABASE corvex`.
4. `npm run migrate` (full migration list).
5. Migration hygiene note: `068_territories_barangay_geo.sql` was patched with `CREATE TABLE IF NOT EXISTS system_settings` so migrate can complete on a blank DB (pre-existing ordering debt).
6. `npm run seed:operational-demo` (calls `ensureSchema`, clears operational data, reseeds).

**Not used:** stale `reset_database.ps1` (only 001+002).

---

## Normalization decisions (as-built; no redesign)

1. **No mass DROP of domain tables.** Unused-looking tables were data-cleared only. Schema retained to avoid `ensureSchema` / route breakage.
2. **Dual balance representation kept:** live balance stays on `customer_activity.outstanding_balance`. Seed charges via `chargeCustomerForSale` and reduces balance when demo payments are inserted so activity matches invoice − payments.
3. **Three collector concepts kept separate:**
   - Geography: `customers.territory_id`
   - Zone staffing: `territory_assignments` (two collectors per barangay territory)
   - Primary: `customers.account_manager_id`
   - Daily duty: `field_visits` (+ FAR)
4. **`default_collector_id` / `default_sales_agent_id`:** still populated as territory chrome for existing UI; **not** treated as Primary. Deprecation remains optional later debt — **not dropped**.
5. **Migration prefix collisions (051/052/053/060):** left untouched; no renumbering.
6. **Secondary branches** (General Santos, Davao Oriental) retained as empty shells after migrate; operational demo graph is Davao City–scoped.

---

## Seeded accounts (password: `Corvex@2026`)

| Role | Count | Email samples |
| --- | ---: | --- |
| super_admin | 1 | `superadmin@corvex.ph` |
| operating_manager | 1 | `om@corvex.ph` |
| branch_manager | 1 | `bm.davao@corvex.ph` (wired to `branches.manager_id`) |
| collector | 5 | `collector1@corvex.ph` … `collector5@corvex.ph` |
| sales_staff | 5 | `sa1@corvex.ph` … `sa5@corvex.ph` |
| inventory_staff | 2 | `ws1@corvex.ph`, `ws2@corvex.ph` |
| **Total** | **15** | |

---

## Seeded operational graph (post-seed counts)

| Entity | Count |
| --- | ---: |
| Users | 15 |
| Davao territories | 10 |
| Territory assignments | 20 |
| Customers | 52 |
| Customers with balance &gt; 0 | 46 |
| Confirmed invoices | 52 |
| Collection payments | 25 |
| Field activity reports (PTP / Follow-up) | 20 |
| Products | 8 |
| Branch inventory rows | 8 |
| SAW results persisted | 46 |

### Territories (Davao City)

Tibungco, Angalan, Manambulan, Buda, Calinan, Bangkal, Toril, Tugbok, Buhangin, Matina — real barangay names with approximate centroids; customer pins jittered nearby (synthetic addresses, not real households).

### Inventory mix

Sufficient / Low Stock / Out of Stock rows present on Davao City branch inventory, with Restock stock movements for non-zero SKUs.

---

## Validation results

| Check | Result |
| --- | --- |
| Customers missing territory / Primary / SA / coords | 0 |
| Orphan activity / invoices / payments | 0 |
| Duplicate emails / active territory names / SKUs | 0 |
| Primary not collector or wrong branch | 0 |
| Activity balance vs Σ invoices − Σ payments | **0 mismatches** |
| Role counts | 1/1/1/5/5/2 as planned |
| Password hash smoke (`bcryptjs.compare` Corvex@2026) | Pass (9/9 across all role samples) |

HTTP `/api/auth/login` was unavailable at validation time (API not running); credential hashes match the shared seed password used by `seedDefaults.js`.

---

## Seed migration cleanup (follow-up)

Operational SQL seeds were removed from the migrate path; blank DB now gets **foundation only** from slim `002_seed_data.sql` (roles, permissions, branches, payment methods), then:

```bash
npm run migrate
npm run seed:operational-demo
```

Removed from `run_migrations.js` / disk: `008`–`013`, `016`, `018`, `019`, `021`, `023`, `037`, `039`, `076` seed files. Optional post-migrate `seed:saw-davao` hook removed (covered by operational demo).

## Leftover / deferred debt (not fixed in this pass)

- Migration number collisions `051` / `052` / `053` / `060` — do not add more; renumber only under a dedicated migration hygiene task.
- `ensureSchema` still supplies runtime columns (e.g. `field_visits.visit_outcome`) that blank-DB migrate alone may omit until first boot/seed.
- Whether `default_collector_id` should be deprecated vs Primary remains an open product/schema decision — **no DROP**.
- Stale scripts (`reset_database.ps1`, `migrations/new_schema`) left as legacy.
- Secondary branches have no demo customers in this reseed (Davao-focused operational graph).
- Hybrid schema+inbox migrations `035` / `036` / `038` still exist; their INSERT seeds no-op when users/customers are absent until `seed:operational-demo`.

---

## How to re-run (local only)

```bash
# After a fresh migrate (or on existing local corvex):
npm run seed:operational-demo
```

The seeder refuses to run unless `DB_HOST` is localhost/127.0.0.1, `DB_NAME=corvex`, and `NODE_ENV` is not production.
