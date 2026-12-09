# CORVEX responsive follow-up — 2026-12-09

**Builds on:** [`RESPONSIVE_AUDIT_2026-12-08.md`](RESPONSIVE_AUDIT_2026-12-08.md)  
**Scope:** System-wide mobile hardening across shared shell + role modules  
**Constraint:** Preserve desktop layouts, branding, and business workflows

---

## Design read

Reading this as: enterprise field-ops shell for BH Marketing staff, in CORVEX navy brand language, dial ENERGY 1 / RHYTHM 1 / MOTION 1.

---

## Baseline (already shipped 2026-12-08)

Authenticated shell already had:

- Off-canvas sidebar at ≤1023px with overlay + Escape close
- Fixed mobile bottom nav (role-priority shortcuts + More)
- Table wrappers with controlled horizontal scroll / column compaction
- Stats grid, form, modal, and Log Sale mobile layouts

---

## Gaps closed in this pass

| ID | Area | Change |
| -- | ---- | ------ |
| F-01 | Top navbar | Wired labeled **Menu** control (`TopNavbar` → opens mobile drawer). Visible on ≤1023px; icon-only under ≤420px |
| F-02 | Bottom nav | Dynamic column count via `--mobile-bottom-nav-cols` so roles with fewer shortcuts do not stretch empty slots |
| F-03 | KPI strip | `KpiStrip` moved off fragile inline flex to `.kpi-strip` (2-col ≤767px, 1-col ≤480px) |
| F-04 | FAR modal | Removed desktop `minmax(260px)` / `minmax(145px)` inline grids; uses `form-grid--pair` + `.far-summary-grid` |
| F-05 | Registration / invite inputs | Replaced fixed `minWidth` inline styles with fluid `.customer-reg-*` classes |
| F-06 | Maps | Phone max-height cap (`min(420px, 58dvh)`); Leaflet popup width fluid |
| F-07 | Modals | Inline `maxWidth` dialogs constrained to viewport width on tablet/phone |
| F-08 | Log Sale sticky summary | Anchored above bottom nav height on phones |
| F-09 | i18n | Short `action.menuNav` / shortened bottom-nav `action.moreNav` labels |

---

## Architecture reminder

Role `*PageBody.jsx` files render into `App.jsx` → `#corvex-main`. Shared shell CSS in `styles.css` + `modern-overrides.css` is the correct place for system-wide responsive behavior.

---

## Remaining optional (not blocking)

1. **R-11** breadcrumbs render in `TopNavbar` (prop still unused)
2. Card-style list alternatives for the densest management tables (SAW / permissions matrices) if horizontal scroll still feels heavy after column hide
3. Live click-through of Sales / Warehouse / Customer / Super Admin at 320–430px after login when convenient

---

## Regression notes

- Desktop collapsed icon rail unchanged when not `.mobile-open`
- No schema / API / RBAC / business-logic changes
- Brand palette and existing desktop compositions preserved
