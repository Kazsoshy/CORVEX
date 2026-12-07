# SAW hybrid scope decisions — collector staffing triangle

CORVEX collection ops use three complementary links. They are **not** interchangeable:

| Link | Storage | Meaning |
| --- | --- | --- |
| Customer → Territory | `customers.territory_id` | Geography / barangay zone |
| Customer → Primary Collector | `customers.account_manager_id` | Permanent collection-book ownership |
| Collector → Territories (many) | `territory_assignments` (`UNIQUE(territory_id, user_id)`) | Which zones a collector covers for staffing |

Daily duty is **`field_visits`** (BM publish from Collector Dispatch / SAW). Temporary other-zone work uses cover + published visits; it does **not** rewrite Primary or home territory assignments unless BM edits them.

## Explicit non-goals (this hybrid)

- Exclusive one-collector-per-territory via `territories.default_collector_id` as ownership
- Replacing Primary with territory-only ownership
- Branch-wide auto-dispatch proposal / allocator product
- New Promise-to-Pay or Follow-up schedule tables (tags come from existing FAR when present)

## Visit reason (dispatch tables)

Eligible / published rows expose `visit_reasons` chips derived from SAW / invoice / FAR signals (Due, Overdue, Promise to Pay, Follow-up, Spot Cash). One customer row per day; multiple reasons may appear as chips.

## UX entry points

- **Territories:** assign collectors covering a zone
- **User Management (collector):** assign branch territories at create/edit
- **Customers Field staffing:** Primary Collector; prefer zone collectors; soft-warn cross-zone
- **Collector Dispatch:** roster Zones column + Visit reason on detail / collector route list

## Branch Manager User Management + SAW Results

- **BM User Management** (`/branch-manager/users`) is a **branch-ops extension** of manuscript FR-04 (OM remains org-wide account admin). BM may create/edit/enable/disable **Collectors, Sales Agents, and Warehouse** in their own branch only. Mutations keep audit_log rows and notify Active Operating Managers.
- **BM SAW Results** (`/branch-manager/saw-results`) is a **read-only** branch slice of persisted `saw_results`. Org recompute stays OM/super_admin only.
