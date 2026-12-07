export const operatingManagerRole = {
  key: 'operatingManager',
  label: 'Operating Manager',
  homePath: '/operating-manager',
  entryPath: '/operating-manager/dashboard',
  loginPath: '/operating-manager',
  accent: 'Cross-branch performance, administration, and field operations',
  navSections: [
    {
      title: 'Dashboard',
      items: [
        { label: 'Dashboard', to: '/operating-manager/dashboard' },
      ],
    },
    {
      title: 'Customers & Credit',
      items: [
        { label: 'Customer Records', to: '/operating-manager/customers' },
        { label: 'Payments & Ledger', to: '/operating-manager/ledger' },
        { label: 'Credit Investigations', to: '/operating-manager/operations/ci-approvals' },
      ],
    },
    {
      title: 'Organization',
      items: [
        { label: 'Branch Management', to: '/operating-manager/admin/branches' },
        { label: 'Territories', to: '/operating-manager/territories' },
        { label: 'User Management', to: '/operating-manager/admin/users' },
      ],
    },
    {
      title: 'Oversight',
      items: [
        { label: 'Approval Center', to: '/operating-manager/operations/approval-center' },
        { label: 'Alerts & Exceptions', to: '/operating-manager/operations/alerts' },
      ],
    },
    {
      title: 'Performance & Analytics',
      items: [
        { label: 'Branch Performance', to: '/operating-manager/branch-performance' },
        { label: 'Staff Performance', to: '/operating-manager/operations/staff-performance?period=week&tab=collectors' },
        { label: 'Field Operations', to: '/operating-manager/operations/field-operations' },
        { label: 'SAW Results', to: '/operating-manager/saw-results' },
        { label: 'Map', to: '/operating-manager/leaflet' },
        { label: 'Reports & Analytics', to: '/operating-manager/reports' },
        { label: 'Operations Reports', to: '/operating-manager/operations/reports' },
      ],
    },
    {
      title: 'Inventory',
      items: [
        { label: 'Inventory Management', to: '/operating-manager/admin/inventory' },
        { label: 'Suppliers', to: '/operating-manager/admin/suppliers' },
        { label: 'Product Categories', to: '/operating-manager/admin/product-categories' },
      ],
    },
    {
      title: 'Administration',
      items: [
        { label: 'Administration', to: '/operating-manager/admin/dashboard' },
        { label: 'System Reports', to: '/operating-manager/admin/reports' },
        { label: 'Audit Logs', to: '/operating-manager/admin/audit-logs' },
        // Not labeled "Settings" — App.jsx hides utility links named Settings from the sidebar.
        { label: 'System Configuration', to: '/operating-manager/operations/settings' },
      ],
    },
  ],
  // Quick links mirror the sidebar; Notifications and Profile stay in the top navbar (hidden from the sidebar).
  navPages: [
    { label: 'Dashboard', to: '/operating-manager/dashboard' },
    { label: 'Customer Records', to: '/operating-manager/customers' },
    { label: 'Payments & Ledger', to: '/operating-manager/ledger' },
    { label: 'Credit Investigations', to: '/operating-manager/operations/ci-approvals' },
    { label: 'Branch Management', to: '/operating-manager/admin/branches' },
    { label: 'Territories', to: '/operating-manager/territories' },
    { label: 'User Management', to: '/operating-manager/admin/users' },
    { label: 'Approval Center', to: '/operating-manager/operations/approval-center' },
    { label: 'Alerts & Exceptions', to: '/operating-manager/operations/alerts' },
    { label: 'Branch Performance', to: '/operating-manager/branch-performance' },
    { label: 'Staff Performance', to: '/operating-manager/operations/staff-performance?period=week&tab=collectors' },
    { label: 'Field Operations', to: '/operating-manager/operations/field-operations' },
    { label: 'SAW Results', to: '/operating-manager/saw-results' },
    { label: 'Leaflet | OpenStreetMap', to: '/operating-manager/leaflet' },
    { label: 'Reports & Analytics', to: '/operating-manager/reports' },
    { label: 'Operations Reports', to: '/operating-manager/operations/reports' },
    { label: 'Inventory Management', to: '/operating-manager/admin/inventory' },
    { label: 'Suppliers', to: '/operating-manager/admin/suppliers' },
    { label: 'Product Categories', to: '/operating-manager/admin/product-categories' },
    { label: 'Administration', to: '/operating-manager/admin/dashboard' },
    { label: 'System Reports', to: '/operating-manager/admin/reports' },
    { label: 'Audit Logs', to: '/operating-manager/admin/audit-logs' },
    { label: 'System Configuration', to: '/operating-manager/operations/settings' },
    { label: 'Notifications', to: '/operating-manager/notifications' },
    { label: 'Profile', to: '/operating-manager/profile' },
  ],
  routes: {},
};
