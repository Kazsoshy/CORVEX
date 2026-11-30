-- ============================================================
-- CORVEX — Branch Manager user-management + roles.view grants
-- Migration: 098_bm_user_management_permissions.sql
-- Branch-scoped staff CRUD (collector / sales_staff / inventory_staff).
-- ============================================================

BEGIN;

INSERT INTO role_permissions (role_id, permission_id, granted)
SELECT r.role_id, p.permission_id, TRUE
FROM roles r
CROSS JOIN permissions p
WHERE r.slug = 'branch_manager'
  AND p.code IN (
    'users.view',
    'users.create',
    'users.edit',
    'users.disable',
    'users.activate',
    'roles.view'
  )
  AND COALESCE(p.status, 'Active') = 'Active'
ON CONFLICT (role_id, permission_id) DO UPDATE
  SET granted = TRUE, updated_at = NOW();

COMMIT;
