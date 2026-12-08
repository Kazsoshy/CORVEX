# Migration review checklist

## Current change: `111_normalization_expand.sql` and `112_normalization_contract.sql`

### 1. Search first

- [x] Branch stock already lives on `branch_inventory.available_stock` (`branchInventoryStock.js`)
- [x] Restock documents already use `restock_headers` / `restock_lines`; `restocks` is a legacy post log
- [x] `central_inventory` is a stored sum of branch stock, rebuilt in `ensureSchema.js`
- [x] User email and employee id uniques already exist (`069_user_management_controls.sql`)
- [x] `credit_history` already allocates a payment across invoices; no new allocations table
- [x] Territory roster already uses `territory_assignments`

### 2. Justify

- [x] One quantity, one generated stock status, one enterprise stock view, one restock document model
- [x] Unique `111_` and `112_` prefixes; registered in `run_migrations.js`
- [x] `111` is non-destructive repair and constraints
- [x] `112` drops only structures the cutover no longer reads or writes

### 3. Safety

- [x] `112` header contains `CORVEX-DESTRUCTIVE-AUTHORIZED:` because it drops `restocks` and the `central_inventory` table
- [x] Unmigrated `restocks` rows abort the contract instead of being deleted unseen
- [x] Duplicate `transfer_ref` values abort the unique index instead of being deleted
- [x] No TRUNCATE and no mass DELETE of business rows
- [x] Local database `corvex` was dumped to `backups/corvex-pre-normalization.sql` before migrate. This is not a production host.

### 4. Verify

- [x] `npm run check:migrations` (known 051/052/053/060 warnings only)
- [x] Local migrate after backup (`111` then `112`)
- [x] `npm test` — 485 passed, 15 failed. Failures are existing report and page-copy assertions, not the normalization suite. `normalization cutover` passed.

## Rollback

`112` drops tables and columns. Replaying it backwards is not supported.

1. Stop the API.
2. Restore `backups/corvex-pre-normalization.sql` (taken before `111` and `112`).
3. Check out the application revision from before this cutover. The new code expects the contracted schema, and the restored database expects the previous code.
