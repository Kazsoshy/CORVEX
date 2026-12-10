# CORVEX normalization design

PostgreSQL 18.6 through the `pg` pool. There is no ORM. Schema changes are `111_normalization_expand.sql` (repair and constraints) and `112_normalization_contract.sql` (drop obsolete structures after application cutover). Prefixes `051`, `052`, `053`, and `060` are not reused.

This pack is the dependency map, revised relationships, old-to-new mapping, and page checklist. Application cutover follows it in the same change set: every module reads the authoritative source below. Financial rules, approval posting, SAW weights (40/30/30), and role gates stay as they are.

## Authoritative sources

| Information | Source |
| --- | --- |
| User name | `users.first_name`, `middle_name`, `last_name`. `full_name` is a generated column. |
| User phone | `users.phone`. API still accepts and returns `contact_number` as that phone. |
| User initials | Computed in `avatarInitials()` from first and last name. |
| Branch | `branches` |
| Customer | `customers`. Structured address columns are canonical. `address` is a display string refreshed by trigger when those parts are present. |
| Customer credit profile | `customer_credit_info` |
| Customer standing | `customer_activity` (maintained snapshot, reconciled to open invoices) |
| Product | `products` |
| Category | `product_categories` via `products.category_id` |
| Catalog supplier | `products.supplier_id` (one supplier per product) |
| Document supplier | `restock_headers.supplier_id` |
| Branch stock quantity | `branch_inventory.available_stock` |
| Branch reorder threshold | `branch_inventory.reorder_level` (copied from `products.reorder_point` when a row is created) |
| Stock status | Generated `branch_inventory.stock_status` from quantity and reorder level (Out of Stock, Critical Stock, Low Stock, Sufficient). Not writable. |
| Enterprise stock | View `central_inventory` = sum of `available_stock` and count of branch rows |
| Territory | `territories` |
| Collector zone roster | `territory_assignments` |
| Permanent collection book | `customers.account_manager_id` |
| Permanent sales book | `customers.assigned_sales_agent_id` |
| Daily sales canvass | `sales_area_assignments` |
| Temporary collector cover | `collector_book_coverage` |
| Dispatch stop | `field_visits` |
| Invoice | `sales_invoices`. Open balance uses `COALESCE(final_obligation, total_amount)`. |
| Invoice lines | `sales_invoice_items` |
| Installments | `sales_invoice_installments` |
| Customer payments | `collection_payment` |
| Payment allocation | `credit_history` rows with `collection_id`, `sales_id`, and `payment_amount`. No new allocations table. |
| Restock | `restock_headers` and `restock_lines` |
| Transfer | `inventory_transfers` and `inventory_transfer_lines` |
| Stock history | `stock_movements` |

`collection_payment_allocations` and `spot_cash_pickups` are not added. SAW weights stay in code; `saw_results` keeps the weights that were applied. Workflow JSON and address snapshots on change requests, identity verifications, and branch transfers stay as history.

## Dependency map

Actions: retain, derive, retire column, retire table, constraint, view.

| Table | Columns the app uses | Modules | Backend | Action |
| --- | --- | --- | --- | --- |
| branch_inventory | available_stock, reorder_level, branch_id, product_id | Warehouse, BM, OM, Sales, reports | `branchInventoryStock.js`, `inventory.js`, `products.js`, `catalogPolicies.js` | Derive status. Retire `quantity` and `status`. `stock_status` becomes generated. Unique (branch, product) already exists. |
| central_inventory | total_quantity, branch_count | OM inventory, warehouse central | `inventory.js`, `ensureSchema.js` | Replace table with a view. Stop `alignCentralInventory` writes. |
| restocks | product, branch, qty, supplier, delivery | Legacy post path, product delete | `inventoryDocuments.js`, `products.js` | Backfill into headers/lines, then retire table. |
| restock_headers | ref, branch, supplier, status, approval actors | Warehouse, BM approvals | `inventory.js`, `approvals.js` | Retain. |
| restock_lines | product, quantity | Warehouse, BM | `inventoryDocuments.js` | Retain. Unique (restock, product) already exists. |
| inventory_transfers | ref, branches, status, approval and ship actors | Warehouse, BM | `inventory.js`, `approvals.js` | Retire header `product_id` and `quantity`. Unique `transfer_ref`. |
| inventory_transfer_lines | product, quantity | Warehouse, BM | `inventoryDocuments.js` | Retain. Backfill header-only rows first. |
| stock_movements | signed qty, type, ref, product, branch | Warehouse, sales reversal | `branchInventoryStock.js` | Retain. Unique (ref, product, type, branch) after a duplicate check. |
| stock_count_headers | ref, branch, status, approval | Warehouse, BM | `inventory.js`, `approvals.js` | Retain. |
| stock_count_lines | system, physical, variance | Warehouse, BM | `inventory.js` | Retain. CHECK variance = physical − system. |
| products | sku, price, category_id, supplier_id, reorder_point | Catalog, sales, warehouse | `products.js`, `inventory.js` | Retire `category` text. |
| product_categories | category_name | Catalog | `productCategories.js` | Retain. |
| suppliers | name, contact, email | Catalog | `suppliers.js` | Retain. `contact` stays the supplier phone (API alias `contact_number` is not `users.contact_number`). |
| customers | identity, structured address, territory, books | All customer roles | `customers.js`, `offlineSync.js` | Retain. Trigger refreshes display `address` from structured parts. |
| customer_credit_info | limit, due day, income | Credit, portal | `creditReview.js`, `customers.js` | Retain. |
| customer_activity | outstanding_balance, purchase_volume, last dates | Collector, SAW, dashboards | `collectionPayment.js`, `salesInvoiceWrite.js` | Retain snapshot. Reconciliation query compares it to open invoices. |
| customer_change_requests | proposed and original JSON | Sales, BM | `customers.js` | Retain history. |
| customer_branch_transfers | snapshot and address copy | Sales, OM | `customerBranchTransfer.js` | Retain history. |
| customer_identity_verifications | search and registration JSON | Sales registration | `customers.js` | Retain. |
| customer_email_otp_challenges | email, code hash | Registration | `customerEmailOtp.js` | Retain. |
| customer_portal_invitations | token, customer, user | Portal | `customerPortal.js` | Retain. |
| users | names, email, phone, employee_id, password, session, preferences | Auth, user admin | `users.js`, `auth.js` | Generated `full_name`. Retire `contact_number` and `avatar_initials`. Email and employee id uniques already exist. |
| roles | slug, name | Auth | `auth.js` | Retain. |
| permissions | code | Super Admin | `permissions.js` | Retain. |
| role_permissions | role, permission | Super Admin | `permissions.js` | Retain. |
| user_permissions | user overrides | Super Admin | `permissions.js` | Retain even when empty. |
| branches | name, manager, policies | OM, BM | `branches.js` | Retain. |
| territories | name, geo, barangay, branch | BM, OM, maps | `territories.js` | Retire `assigned_user`, `default_collector_id`, `default_sales_agent_id`. |
| territory_assignments | territory, user | BM staffing, coverage | `collectorTerritoryStaffing.js` | Retain. Disable-user check reassigns these rows. |
| sales_area_assignments | work dates, agent, status | BM dispatch, Sales | `branchManager.js` | Retain. |
| sales_area_assignment_products | assignment, product | Sales dispatch | `branchManager.js` | Retain. |
| collector_unavailability | date range, status | Collector, BM | `collectorCoverage.js` | Retain. |
| collector_book_coverage | primary, covering, dates | Collector lists | `collectorCoverage.js` | Retain. |
| field_visits | customer, day, type | Collector, Sales, SAW | `sawCollectionData.js` | Retain. |
| field_activity_reports | outcomes, PTP, review | All field roles | `branchManager.js`, `collectionFollowUp.js` | Retain. |
| sales_invoices | obligation, terms, spot cash, review | Sales, BM, portal | `salesInvoiceWrite.js` | Retain. Allocation uses `final_obligation`. |
| sales_invoice_items | product, qty, line total | Sales | `salesInvoiceWrite.js` | Retain. |
| sales_invoice_installments | schedule, paid_amount | Collector, portal | `collectionPayment.js` | Retain. |
| sales_invoice_adjustments | early-settlement audit | Collector | `collectionPayment.js` | Retain. |
| collection_payment | receipt header, amount, review | Collector, BM | `collectionPayment.js`, `offlineSync.js` | Retain. |
| credit_history | slices, running balance | Reports, collector, standing | `collectionPayment.js`, `reports.js` | Retain as the allocation ledger. |
| payment_methods | name | Sales, collector | `collectionPayment.js` | Retain. |
| digital_receipts | receipt artifact | Collector, portal, OM | `digitalReceipts.js` | Retain. |
| collection_follow_up_counters | customer follow-up count | BM desk | `collectionFollowUp.js` | Retain. |
| purchase_requests | portal or agent request | Sales, portal | `purchaseRequests.js` | Retain. |
| purchase_request_items | product, qty | Sales, portal | `purchaseRequests.js` | Retain. |
| special_collection_requests | approval request | BM | `approvals.js` | Retain. |
| spot_cash_pickup_notes | pickup notes | BM, collector | `spotCashPayment.js` | Retain. |
| credit_investigations | submission | Sales, BM, OM | `creditReview.js` | Retain. |
| credit_recommendations | generated advice | BM | `creditRecommendations.js` | Retain. |
| saw_results | rank snapshot and weights used | Collector, OM, BM | `sawCollectionData.js` | Retain. |
| audit_logs | action trail including name snapshot | OM, BM, Super Admin | `auditLog.js` | Retain. Do not merge with security events. |
| security_events | threat workflow | Super Admin | `security.js` | Retain. |
| security_monitor_health | monitor heartbeat | Super Admin | `security.js` | Retain. |
| notifications | user notices | All roles | `notifications.js` | Retain. |
| notification_dedup | dedup keys | Jobs | notification libs | Retain. |
| operational_alerts | desk alerts | BM, OM | `operationalAlerts.js` | Retain. |
| offline_sync_queue | device payload queue | Sales, Collector | `offlineSync.js` | Retain. |
| system_settings | policy JSON | OM, Super Admin | settings libs | Retain. |
| schema_migrations | applied files | Migrate | `run_migrations.js` | Retain. |
| system_backups | backup metadata | Super Admin | `systemBackupJob` | Retain. Files stay outside this table. |
| performance_summary | historical aggregates | Reports | `reports.js` | Retain. |
| performance_targets | target amounts | Staff performance | `performanceTargets.js` | Retain. |
| password_reset_requests | reset workflow | Auth | `passwordResetRequests.js` | Retain. Add to the table inventory when docs are regenerated. |

## Revised relationships

```mermaid
flowchart LR
  products --> product_categories
  products --> suppliers
  branch_inventory --> products
  branch_inventory --> branches
  central_inventory --> branch_inventory
  restock_headers --> restock_lines
  restock_lines --> products
  inventory_transfers --> inventory_transfer_lines
  inventory_transfer_lines --> products
  stock_count_headers --> stock_count_lines
  stock_movements --> branch_inventory
```

```mermaid
flowchart LR
  customers --> branches
  customers --> territories
  customers --> customer_activity
  customers --> customer_credit_info
  sales_invoices --> customers
  sales_invoices --> sales_invoice_items
  sales_invoices --> sales_invoice_installments
  collection_payment --> customers
  credit_history --> collection_payment
  credit_history --> sales_invoices
  territory_assignments --> territories
  territory_assignments --> users
```

System tables (`audit_logs`, `security_events`, `notifications`, `notification_dedup`, `operational_alerts`, `offline_sync_queue`, `system_settings`, `schema_migrations`, `system_backups`, `performance_summary`, `performance_targets`, `password_reset_requests`, `security_monitor_health`) stay separate.

## Old-to-new mapping

| Old | New |
| --- | --- |
| `branch_inventory.quantity` | `available_stock` |
| `branch_inventory.status` | generated `stock_status` |
| stored `branch_inventory.stock_status` | generated `stock_status` |
| `central_inventory` table | view of the same name |
| `restocks` row | `restock_headers` + `restock_lines`, plus existing `stock_movements` |
| `inventory_transfers.product_id` / `quantity` | `inventory_transfer_lines` |
| `products.category` | `product_categories.category_name` via `category_id` |
| `users.full_name` stored | generated from name parts |
| `users.contact_number` | `users.phone` |
| `users.avatar_initials` | `avatarInitials()` |
| `territories.assigned_user` | `territory_assignments` |
| `territories.default_collector_id` | `territory_assignments` |
| `territories.default_sales_agent_id` | `customers.assigned_sales_agent_id` for the sales book. Daily work stays on `sales_area_assignments`. |
| invoice unpaid using `total_amount` only | `COALESCE(final_obligation, total_amount)` |

## Constraints and indexes added

- Unique `inventory_transfers.transfer_ref` when no duplicates exist.
- Unique `stock_movements (movement_ref, product_id, type, branch_id)` when no duplicates exist.
- CHECK `stock_count_lines.variance = physical_quantity - system_quantity` when every row already matches.
- Existing uniques kept: branch inventory (branch, product), user email, employee id, restock ref, count ref, product sku and name, category name.
- Customer display address trigger `customers_refresh_display_address`.

Live precheck on this database: no duplicate transfer refs, movement keys, or emails; no variance mismatches; no legacy `restocks` rows; no header-only transfers; no phone gaps.

## Irreversible steps

`112_normalization_contract.sql` drops `restocks`, replaces `central_inventory` with a view, and drops the retired columns. Restore is a `pg_dump` taken before migrate. There is no practical down migration after those drops.

## Page checklist

Shared: `/`, `/login`, `/activate-account`, `/password-reset`.

Operating Manager: dashboard, customers, ledger, branches, territories, network map, users, approval center, alerts, staff performance, SAW results, reports, inventory, products, suppliers, categories, audit logs, org policies, notifications, profile.

Branch Manager: dashboard, field map, field activity reports, collector dispatch, sales agent dispatch, territories, users, customers, ledger, credit investigations, approval center, branch inventory, staff performance, SAW results, reports, alerts, audit log, notifications, settings.

Sales Agent: dashboard, today’s schedule, log a sale, visit outcomes, customers, credit reviews, sales history, inventory, notifications, settings, profile.

Collector: dashboard, today’s route, visit outcomes, availability, customers, collection history, notifications, settings, profile.

Warehouse: dashboard, transfers, restock, stock counts, branch stock, stock movements, products, suppliers, categories, notifications, settings, profile.

Customer: home, account details, payment schedule, payment history, sales history, receipts, statements, notifications, settings, profile.

Super Admin: dashboard, users, roles, settings, backup, monitoring, security, audit logs, notifications.

## Rollback

1. Stop the API.
2. Restore the database from the pre-change dump in `backups/`.
3. Check out the application revision from before this cutover.
4. Start the API.

Do not try to recreate dropped columns by replaying only `112` in reverse.
