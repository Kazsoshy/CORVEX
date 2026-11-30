-- ============================================================
-- CORVEX foundation seed (not operational demo data)
-- Migration: 002_seed_data.sql
-- Keeps: roles, permissions, role_permissions, branches, payment_methods
-- Operational users/customers/inventory/transactions: npm run seed:operational-demo
-- ============================================================

BEGIN;

-- ============================================================
-- ROLES
-- ============================================================
INSERT INTO roles (role_name, slug) VALUES
('Super Admin', 'super_admin'),
('Operating Manager', 'operating_manager'),
('Branch Manager', 'branch_manager'),
('Inventory Staff', 'inventory_staff'),
('Sales Staff', 'sales_staff'),
('Collector', 'collector'),
('Customer', 'customer');

-- ============================================================
-- PERMISSIONS
-- ============================================================
INSERT INTO permissions (label, description) VALUES
('View Dashboard', 'Ability to view dashboard'),
('Manage Users', 'Ability to create, edit, and delete users'),
('Manage Roles', 'Ability to manage role permissions'),
('Manage Branches', 'Ability to manage branch information'),
('View Inventory', 'Ability to view inventory levels'),
('Manage Inventory', 'Ability to update inventory and process restocks'),
('View Sales', 'Ability to view sales data'),
('Create Sales', 'Ability to create sales invoices'),
('View Collections', 'Ability to view collection data'),
('Process Collections', 'Ability to process payment collections'),
('View Reports', 'Ability to view system reports'),
('Manage System', 'Ability to manage system settings');

-- ============================================================
-- ROLE_PERMISSIONS (Basic RBAC setup)
-- ============================================================
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.role_id, p.permission_id
FROM roles r, permissions p
WHERE r.slug = 'super_admin';

INSERT INTO role_permissions (role_id, permission_id, granted)
SELECT r.role_id, p.permission_id,
       CASE WHEN p.label = 'Manage System' THEN FALSE ELSE TRUE END
FROM roles r, permissions p
WHERE r.slug = 'operating_manager';

INSERT INTO role_permissions (role_id, permission_id, granted)
SELECT r.role_id, p.permission_id,
       CASE WHEN p.label IN ('Manage Users', 'Manage Roles', 'Manage System') THEN FALSE ELSE TRUE END
FROM roles r, permissions p
WHERE r.slug = 'branch_manager';

-- ============================================================
-- BRANCHES (lookup / org structure — staffed by seed:operational-demo)
-- ============================================================
INSERT INTO branches (branch_name, address, latitude, longitude, phone, email, status) VALUES
('Davao City Branch', '88 MacArthur Highway, Davao City', 7.0731, 125.6128, '(082) 221-4488', 'davao@corvex.ph', 'Active'),
('General Santos Branch', '12 Magsaysay Ave, General Santos City', 6.1164, 125.1756, '(083) 552-8800', 'gensan@corvex.ph', 'Active'),
('Davao Oriental Branch', '5 Dahican Road, Mati City, Davao Oriental', 6.9564, 126.2219, '(087) 388-1122', 'davoriental@corvex.ph', 'Active');

-- ============================================================
-- PAYMENT METHODS
-- ============================================================
INSERT INTO payment_methods (method_name, status) VALUES
('Cash', 'Active'),
('Check', 'Active'),
('Bank Transfer', 'Active'),
('GCash', 'Active'),
('Maya', 'Active'),
('Credit', 'Active');

COMMIT;
