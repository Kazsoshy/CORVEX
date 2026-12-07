# CORVEX responsive audit — Desktop / Tablet / Mobile

**Date:** 2026-12-08  
**Scope:** Full app shell + role modules (OM, BM, Collector, Sales, Warehouse, Customer, Admin via OM, Super Admin, Login, Landing)  
**Method:** Static code review across `src/` + live viewport checks at 390 / 768 / desktop against `http://localhost:5173` (OM session)  
**Constraint:** No feature removal; no redesign; fixes limited to verified breakage

---

## Executive verdict

The authenticated shell is largely responsive: off-canvas sidebar at ≤1023px, fixed mobile bottom nav with content inset, table wrappers with horizontal scroll, and broad `@media` coverage in `styles.css` + `modern-overrides.css`.

**Not fully “done” yet:** dense management tables (SAW, users, products, comparison reports) intentionally scroll horizontally on phones; some modals/forms still need phone stacking; bottom-nav shortcuts only expose the first four flattened nav items.

**Critical mobile drawer bug (collapsed sidebar)** was verified and fixed in this pass.

### Corrections vs static-only subagent reports

Two static audits ([Audit role page shells](2f0a322e-d722-46b4-aafe-45bd20ae7048), [Audit responsive layout patterns](6d0fd1a3-7be1-438c-bfd3-7a79074319b0)) flagged **missing** `.mobile-bottom-nav` and invoice-drawer CSS. Those are **false positives**: styles live in `modern-overrides.css` (bottom nav ~4086 / 4471+; drawer ~6313+). Live OM session at 390px showed fixed bottom nav (`display: grid`, height 62px) and `.content` `padding-bottom: 80px`.

Still valid from those reports and already reflected above: collapsed-sidebar mobile drawer (R-01, fixed), first-4 bottom-nav shortcuts (R-10), unused breadcrumbs (R-11), wide table min-widths (R-09), credit-modal inline grids (R-02, fixed).

---

## Architecture (how layout works)

| Layer | Desktop (≥1024px) | Tablet / Mobile (≤1023px) |
| ----- | ----------------- | ------------------------- |
| Shell | Grid: sidebar + top bar + `main.content` | Single column; sidebar off-canvas |
| Nav open | Collapse toggle on rail | Hamburger (`TopNavbar`) + bottom **More** |
| Bottom nav | Hidden (`display: none`) | Fixed 5-slot bar (4 links + More) |
| Tables | Full width | `corvex-table-wrapper` / `overflow-x: auto` |
| Forms | Multi-column grids | Stack at ~860px / 767px (when not overridden by inline styles) |

Role `*PageBody.jsx` files do **not** own the shell; they render into `App.jsx` → `#corvex-main`.

---

## Live checks performed

| Viewport | Role / route | Result |
| -------- | ------------ | ------ |
| 390×844 | Landing `/` | Loads; carousel track is wide but page scroll width contained |
| 390×844 | Login `/login` | Usable stack layout |
| 390×844 | OM Dashboard, SAW Results, Reports, Approval Center, Users, Inventory, Org Policies, Customers, Ledger, Network Map | No page-level horizontal overflow; tables wrapped |
| 768×1024 | OM Network Map | Branch metric cards readable; grid stacks |
| Post-fix 390 | OM Dashboard quick actions | 2×2 grid, 44px targets |
| Post-fix 390 | Collapsed + mobile-open sidebar | Section summaries + link labels visible again |

---

## Findings

Severity: **Critical** = blocks use; **High** = serious UX/layout break; **Medium** = degraded; **Low** = polish / debt.

| ID | Module | Device | Severity | Problem | Status |
| -- | ------ | ------ | -------- | ------- | ------ |
| R-01 | App shell / `modern-overrides.css` collapsed rail | Mobile / Tablet | **Critical** | Desktop-collapsed sidebar used `!important` to hide `.nav-group-summary` and `.nav-link-text`. Opening the mobile drawer kept those rules, so labels vanished and groups could not toggle. | **Fixed** — `.app-shell.collapsed.mobile-open` restore rules + `App.jsx` allows summary toggle when drawer open |
| R-02 | `CreditReviewRequestModal.jsx` | Mobile | **High** | Inline `gridTemplateColumns: '1fr 1fr'` overrode responsive `.form-grid` stacking | **Fixed** — `form-grid--pair` stacks ≤860px |
| R-03 | `OmDashboardPage` quick actions | Mobile | **High** | Actions + filters wrapped unevenly; cramped toolbar | **Fixed** — 2×2 action grid + full-width filters ≤767px |
| R-04 | `TopNavbar` icon controls | Mobile / Tablet | **Medium** | Menu / bell / profile at 38px (&lt; 44px tap target) | **Fixed** — 44px under ≤1023px |
| R-05 | `DateRangePopover.jsx` | Mobile | **Medium** | Fixed 420× two-column popover cramped on narrow screens | **Fixed** — CSS panel stacks ≤560px |
| R-06 | `WarehousePageBody` stock detail | Mobile | **Medium** | Inline 2-column grid | **Fixed** — `form-grid--pair` |
| R-07 | `CollectorDayCompletePanel` | Mobile | **Medium** | `grid-cols-2` from xs | **Fixed** — `grid-cols-1 sm:grid-cols-2` |
| R-08 | `ReportsShared` donut legend | Mobile | **Medium** | Fixed 160px donut + table in flex row | **Fixed** — stack ≤560px |
| R-09 | Wide tables (SAW / users / products / branches) | Mobile | **High** | Wide min-widths forced heavy horizontal scroll | **Fixed** — ≤767px hide low-priority columns + `min-width: 0` (essential columns kept) |
| R-10 | Bottom nav shortcut set | Mobile | **Medium** | First four flattened section items mismatched field priorities | **Fixed** — `MOBILE_TAB_PATHS_BY_ROLE` + `pickMobileTabItems` in `App.jsx` |
| R-11 | `TopNavbar` breadcrumbs prop unused | All | **Low** | Shell computes breadcrumbs; navbar never renders them | **Open** — deferred (not required for phone usability) |
| R-12 | Customer `/customer/login` | Mobile | **Low** | No top bar / bottom nav (`isCustomerLogin`) | **Open** — acceptable for login; documented |
| R-13 | Ghost / underline buttons with `padding: 0` | Mobile | **Medium** | Several clear-filter / copy controls under 44px | **Fixed** — `(pointer: coarse)` / ≤760px ghost + report sort hit areas |
| R-14 | Reports / Approval filter strips | Mobile | **Medium** | Dense segmented filters crowded | **Fixed (light)** — ≤640px wrap + full-width selects for approval/reports |
| R-15 | Landing product track | Mobile | **Low** | Extremely wide carousel track; contained by overflow | **OK** if overflow stays clipped |
| R-16 | Duplicate CSS systems | All | **Low** | `styles.css` + `modern-overrides.css` + scattered Tailwind `md:` | **Debt** — prefer globals; avoid inline grids |

---

## Fixes shipped in this pass

1. `src/modern-overrides.css` — restore collapsed sidebar labels/groups when `.mobile-open`; `form-grid--pair`; donut legend stack; ≤640px approval/reports filters  
2. `src/App.jsx` — mobile drawer can toggle nav groups even if desktop rail is collapsed; role-priority bottom nav  
3. `src/components/shared/CreditReviewRequestModal.jsx` — responsive pair grids  
4. `src/styles.css` — OM dashboard mobile toolbar; 44px navbar targets; date-range panel CSS; table column compaction; ghost hit areas  
5. `src/components/shared/DateRangePopover.jsx` — class-based panel layout  
6. `src/components/warehouse/WarehousePageBody.jsx` — stock detail pair grid; product `cell-category` / `cell-sku`  
7. `src/components/collector/CollectorDayCompletePanel.jsx` — xs single column  
8. `src/components/branchManager/ReportsShared.jsx` — donut legend mobile class  
9. `src/components/admin/UserManagement.jsx` — share `corvex-table-users` styles for mobile column hide  

### Follow-up pass live checks (390px)

| Role | Result |
| ---- | ------ |
| OM | Bottom nav: Dashboard / Approval / Reports / Inventory; SAW hides Branch/Territory/Collector/Distance; no page overflow |
| BM | Bottom nav: Dashboard / Approval / Collector Dispatch / Customers; Approval/Reports/Customers no page overflow |
| Collector | Bottom nav: Dashboard / Today's Route / Collection History / Customers; route page no page overflow |
| Sales / Warehouse | Not re-logged (credential browser fill declined); R-10 paths mapped in code to Schedule/Log Sale/Customers and Transfers/Branch Stock/Products |

---

## Remaining optional (not blocking)

1. **R-11** breadcrumbs in `TopNavbar` (or drop unused prop)  
2. Live Sales / Warehouse / Customer / Super Admin at 390px when convenient  
3. Card-style lists for field tables only if horizontal scroll still feels heavy after column hide  

---

## Role risk map

| Role | Shell | Highest remaining risk |
| ---- | ----- | ---------------------- |
| Operating Manager | Shared shell | SAW / users / reports tables; long mobile drawer |
| Branch Manager | Shared shell | Approval Center, Reports, invoice drawer (CSS present), dispatch tables |
| Collector | Shared shell | Route map + history tables; sticky log actions OK |
| Sales | Shared shell | Log Sale forms; credit modal (pair grid fixed) |
| Warehouse | Shared shell | Products min-width 720px; transfers toolbars |
| Customer | Shared shell (no chrome on login) | Statements / history tables |
| Super Admin | Shared shell | Roles/permissions matrices |
| Login / Landing | Outside shell | Landing carousel overflow containment |

---

## Regression notes

- Desktop collapsed icon rail behavior intentionally unchanged when **not** `.mobile-open`  
- Bottom nav padding (`--mobile-bottom-nav-height`) preserved  
- No schema / API / business-logic changes  
