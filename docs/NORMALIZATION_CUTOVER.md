# CORVEX normalization cutover

Gate A design, dependency map, ERD, old-to-new column mapping, and constraint list: [NORMALIZATION_DESIGN.md](NORMALIZATION_DESIGN.md).

Live schema after the contract: [database-schema-columns.md](database-schema-columns.md) and [database-tables.csv](database-tables.csv).

Relations: 62 tables and 1 view (`central_inventory`). Columns: 789. `password_reset_requests` is in the table list. `restocks` is gone.

## Migrations

| File | What it does |
| --- | --- |
| `backend/migrations/111_normalization_expand.sql` | Copies a phone into an empty `users.phone`, rebuilds a blank customer display address, backfills restock headers/lines and transfer lines, then adds the address trigger, transfer-ref unique, movement unique when clean, and the variance check when every row already matches. |
| `backend/migrations/112_normalization_contract.sql` | Drops obsolete structures after the app reads the new sources. Header `CORVEX-DESTRUCTIVE-AUTHORIZED:`. |

Both are registered in `backend/run_migrations.js` and recorded in `schema_migrations` on the local `corvex` database. Review checklist: [MIGRATION_REVIEW.md](MIGRATION_REVIEW.md).

Backup taken before either file ran: `backups/corvex-pre-normalization.sql`.

## Added

- Trigger `customers_refresh_display_address`
- Unique `uq_inventory_transfers_transfer_ref`
- Unique movement index on `(movement_ref, product_id, type, branch_id)` (pre-check found no duplicates)
- Check that `stock_count_lines.variance = physical_quantity - system_quantity` (existing rows already matched)
- Generated `users.full_name` from first, middle, and last name
- Generated `branch_inventory.stock_status` from `available_stock` and `reorder_level`
- View `central_inventory`: `SUM(available_stock)` and a count of branch rows

## Dropped

- Table `restocks` (after headers and lines were backfilled)
- Table `central_inventory`, replaced by the view of the same name
- `branch_inventory.quantity`, `status`, and the stored `stock_status`
- `inventory_transfers.product_id` and `quantity` (lines are the product and quantity store)
- `products.category` (`category_id` remains)
- `users.contact_number` and `users.avatar_initials`
- `territories.assigned_user`, `default_collector_id`, and `default_sales_agent_id`

`POST /api/inventory/central/realign` reads the view and writes an audit row. It returned 200 for 8 products.

## Code cutover

Writers and readers use `branch_inventory.available_stock`, restock headers and lines, transfer lines, generated user names, and `credit_history` allocations against `COALESCE(final_obligation, total_amount)`. API field names the UI already reads are unchanged. `contact_number` in user forms is still accepted and stored on `users.phone`. Supplier `contact_number` is still the supplier contact alias.

Login now selects the generated `users.full_name` instead of concatenating first and last name.

Frontend pages were not redesigned. No `src/` files changed.

Touched backend files:

- `backend/lib/branchInventoryStock.js`, `catalogPolicies.js`, `collectionPayment.js`, `ensureSchema.js`, `inventoryDocuments.js`, `userAccounts.js`, `userDependencies.js`
- `backend/routes/auth.js`, `branchManager.js`, `branches.js`, `dashboard.js`, `inventory.js`, `products.js`, `territories.js`, `users.js`
- `backend/run_migrations.js`
- `backend/migrations/111_normalization_expand.sql`, `112_normalization_contract.sql`
- `backend/tests/normalizationIntegrity.test.js` and `backend/tests/helpers/reportsHarness.js`
- Seed and repair scripts that inserted `restocks`, wrote transfer header product/quantity, or truncated `central_inventory`

## Verification

Quality commands from this cutover:

| Command | Result |
| --- | --- |
| `npm test` | 485 passed, 15 failed. The `normalization cutover` suite passed. The 15 failures are existing report and page-copy assertions, including `omAnalyticsCompletedOnly.test.js`. |
| `npm run lint` | 4 errors and 308 warnings, all outside this cutover (`collector.js` `string`, a page title, `TerritoriesPage.jsx` `setMenuOpenId`). |
| `npm run check:migrations` | Passed. Known prefix warnings remain for `051`, `052`, `053`, and `060`. |
| `npm run build` | Passed. |

The full test suite was not re-run after the login query switched to `users.full_name`. A live login after that restart returned the generated names (Benjamin Dizon, Carlo Navarro, Helena Uy, System Admin).

Browser pages were opened on `http://localhost:5173` and checked for a heading and a load failure. Write workflows were submitted through the API as the role that owns them.

| Role | Pages | Workflows | Status |
| --- | --- | --- | --- |
| Shared | `/`, `/login`, `/activate-account` (missing token, as expected), `/password-reset` (opens the reset dialog) | Sign-in for each role below | Passed |
| Operating Manager | Dashboard, customers, ledger, branches, territories, network map, users, approval center, alerts, staff performance, SAW results, reports, inventory, products, suppliers, categories, audit logs, org policies, notifications, profile | Cross-branch inventory reads the central view. Realign returned 200. | Passed |
| Branch Manager | Dashboard, field map, field activity reports, collector dispatch, sales agent dispatch, territories, users, customers, ledger, credit investigations, approval center, branch inventory, staff performance, SAW results, reports, alerts, audit log, notifications, settings, profile | Published today's collection visits. Assigned Tibungco to Helena Uy for 2026-12-08. Earlier inventory approve/reject runs left stock unchanged on reject and posted stock on approve. | Passed |
| Warehouse | Dashboard, transfers, restock, stock counts, branch stock, movements, products, suppliers, categories, notifications, settings, profile | Restock, transfer, and stock count were created, rejected (no stock change), and posted (stock and `stock_movements` changed). Those probe documents remain as history. | Passed |
| Sales Agent | Dashboard, today's schedule, log a sale, visit outcomes, customers, credit reviews, sales history, inventory, notifications, settings, profile | See the sales rows below. | Passed |
| Collector | Dashboard, today's route, visit outcomes, availability, customers, collection history, notifications, settings, profile (Carlo Navarro) | See the collector rows below. | Passed |
| Customer | Home, account details, payment schedule, payment history, sales history, receipts, statements, notifications, settings, profile (Ana Santos) | Portal reads returned 200 before the page walk. No portal payment was submitted. | Passed |
| Super Admin | Dashboard, users, roles, settings, backup, monitoring, security, audit logs, notifications | Users, roles, settings, backups, health, and security events returned 200. | Passed |

Sales and collector writes on 2026-12-08:

- Duplicate registration with an existing phone returned 409 `REQUIRES_IDENTITY_VERIFICATION`.
- New customer Norma Q Cutover, `C-2614-2026`. Display address was built from the street, barangay, city, and province.
- Offline sync created Nestor Cutover, `C-2615-2026`, queue status Synced.
- Credit review `ci_id` 1 for customer 51, reason Other, due day 15. It is pending Branch Manager decision and was not approved.
- Installment sale `INV-2026-000002` and spot-cash sale `INV-2026-000003` (awaiting same-day cash pickup), both for customer 51, product 6, quantity 1.
- Field activity report on assignment 1 after the agent started Tibungco.
- Collection `RCP-2026-0007` for customer 6, amount 1.00, remaining balance 3213.29. Visit 188 closed as Partial.
- Visit 189 closed as Promise to Pay. Visit 190 closed as Customer Unavailable.
- Email OTP was not sent. SMTP is off.
- Cash registration does not collect a government ID, so a Branch Manager identity approval was not submitted.

Product 6 at Davao is now 53, status Sufficient. It was 55 before these two sales.

Visit 191 for customer 51 is still Pending on today's collector route. Customer 1 was skipped at publish because the book balance was already zero.

## Rollback

`112` cannot be reversed by a down migration.

1. Stop the API.
2. Restore `backups/corvex-pre-normalization.sql`.
3. Check out the application revision from before this cutover.

The dump has the old tables and columns. The new code expects the view, generated columns, and header/line documents. Restore both together.

The verification customers, invoices, receipt, credit review, field report, and inventory probe documents are in the current database. Restoring the dump removes them.
