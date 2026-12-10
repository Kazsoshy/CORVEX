# CORVEX normalized database proof

Generated: 2026-12-08T05:52:02.881Z
Database: `corvex` as `postgres`
Engine: PostgreSQL 18.6 on x86_64-windows

This file is evidence that the cutover schema is in place on the database that was queried when the file was generated. Companion docs: [NORMALIZATION_DESIGN.md](NORMALIZATION_DESIGN.md), [NORMALIZATION_CUTOVER.md](NORMALIZATION_CUTOVER.md), [database-schema-columns.md](database-schema-columns.md), [database-tables.csv](database-tables.csv).

## Cutover markers

| Check | Value | Expected after normalization |
| --- | --- | --- |
| `restocks` relation | null | null (dropped) |
| `central_inventory` relkind | v | `v` (view) |
| `users.full_name` is_generated | ALWAYS | ALWAYS |
| `branch_inventory` stock columns | available_stock, stock_status | available_stock, stock_status |
| transfer header product/qty columns | 0 | 0 |
| `products.category` column | 0 | 0 |
| `users` retired phone/initials columns | 0 | 0 |
| `territories` retired assignee columns | 0 | 0 |

## Normalization migrations

| Migration | Applied at |
| --- | --- |
| `110_rename_inventory_staff_display.sql` | 2026-12-08T04:36:41.707Z |
| `111_normalization_expand.sql` | 2026-12-08T05:00:02.749Z |
| `112_normalization_contract.sql` | 2026-12-08T05:01:01.361Z |

## Relation inventory

Totals: **62 tables**, **1 views**.

Approx rows come from `pg_stat_user_tables.n_live_tup` (fast estimate; views show 0).

| Name | Kind | Approx rows |
| --- | --- | ---: |
| `audit_logs` | table | 343 |
| `branch_inventory` | table | 8 |
| `branches` | table | 3 |
| `central_inventory` | view | 0 |
| `collection_follow_up_counters` | table | 0 |
| `collection_payment` | table | 32 |
| `collector_book_coverage` | table | 1 |
| `collector_unavailability` | table | 1 |
| `credit_history` | table | 32 |
| `credit_investigations` | table | 1 |
| `credit_recommendations` | table | 0 |
| `customer_activity` | table | 55 |
| `customer_branch_transfers` | table | 0 |
| `customer_change_requests` | table | 0 |
| `customer_credit_info` | table | 52 |
| `customer_email_otp_challenges` | table | 0 |
| `customer_identity_verifications` | table | 0 |
| `customer_portal_invitations` | table | 0 |
| `customers` | table | 55 |
| `digital_receipts` | table | 7 |
| `field_activity_reports` | table | 24 |
| `field_visits` | table | 40 |
| `inventory_transfer_lines` | table | 4 |
| `inventory_transfers` | table | 4 |
| `notification_dedup` | table | 70 |
| `notifications` | table | 152 |
| `offline_sync_queue` | table | 1 |
| `operational_alerts` | table | 2 |
| `password_reset_requests` | table | 1 |
| `payment_methods` | table | 6 |
| `performance_summary` | table | 0 |
| `performance_targets` | table | 0 |
| `permissions` | table | 38 |
| `product_categories` | table | 3 |
| `products` | table | 8 |
| `purchase_request_items` | table | 0 |
| `purchase_requests` | table | 0 |
| `restock_headers` | table | 8 |
| `restock_lines` | table | 8 |
| `role_permissions` | table | 94 |
| `roles` | table | 7 |
| `sales_area_assignment_products` | table | 0 |
| `sales_area_assignments` | table | 1 |
| `sales_invoice_adjustments` | table | 2 |
| `sales_invoice_installments` | table | 314 |
| `sales_invoice_items` | table | 55 |
| `sales_invoices` | table | 55 |
| `saw_results` | table | 29 |
| `schema_migrations` | table | 98 |
| `security_events` | table | 2 |
| `security_monitor_health` | table | 7 |
| `special_collection_requests` | table | 0 |
| `spot_cash_pickup_notes` | table | 0 |
| `stock_count_headers` | table | 5 |
| `stock_count_lines` | table | 5 |
| `stock_movements` | table | 20 |
| `suppliers` | table | 1 |
| `system_backups` | table | 1 |
| `system_settings` | table | 10 |
| `territories` | table | 10 |
| `territory_assignments` | table | 20 |
| `user_permissions` | table | 0 |
| `users` | table | 16 |

## How to regenerate

```bash
node backend/scripts/export_normalization_proof.mjs
```

Point `.env` at the database you want to prove (local or a dump restore). For production, run the same SQL checks on the server and keep that output with this file.
