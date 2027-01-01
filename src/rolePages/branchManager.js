export const branchManagerRole = {
  key: 'branchManager',
  label: 'Branch Manager',
  homePath: '/branch-manager',
  entryPath: '/branch-manager/dashboard',
  loginPath: '/branch-manager',
  // accent is shown in the sidebar header — branch name is injected at runtime
  // by App.jsx once the user object is available
  accent: 'Branch operations, field teams, and approvals',
  navSections: [
    {
      title: 'Dashboard',
      items: [
        { label: 'Dashboard', to: '/branch-manager/dashboard' },
      ],
    },
    {
      title: "Today's Field",
      items: [
        { label: 'Field Map', to: '/branch-manager/leaflet' },
        { label: 'Field Activity Reports', to: '/branch-manager/field-activity-reports' },
      ],
    },
    {
      title: 'People & Routes',
      items: [
        { label: 'Collector Dispatch', to: '/branch-manager/field-operations/collectors' },
        { label: 'Sales Agent Dispatch', to: '/branch-manager/field-operations/sales' },
        { label: 'Territories', to: '/branch-manager/territories' },
        { label: 'User Management', to: '/branch-manager/users' },
      ],
    },
    {
      title: 'Customers & Credit',
      items: [
        { label: 'Customers', to: '/branch-manager/customers' },
        { label: 'Office Collection', to: '/branch-manager/office-collection' },
        { label: 'Payments & Ledger', to: '/branch-manager/ledger' },
        { label: 'Credit Investigations', to: '/branch-manager/ci-approvals' },
      ],
    },
    {
      title: 'Branch Operations',
      items: [
        { label: 'Approval Center', to: '/branch-manager/approval-center' },
        { label: 'Branch Inventory', to: '/branch-manager/branch-inventory' },
      ],
    },
    {
      title: 'Results',
      items: [
        { label: 'Staff Performance', to: '/branch-manager/staff-performance?period=week&tab=collectors' },
        { label: 'SAW Results', to: '/branch-manager/saw-results' },
        { label: 'Reports & Analytics', to: '/branch-manager/reports' },
      ],
    },
    {
      title: 'System',
      items: [
        { label: 'Alerts & Exceptions', to: '/branch-manager/alerts' },
        { label: 'Audit Log', to: '/branch-manager/audit-log' },
        { label: 'Notifications', to: '/branch-manager/notifications' },
        { label: 'Settings', to: '/branch-manager/settings' },
      ],
    },
  ],
  navPages: [
    { label: 'Dashboard', to: '/branch-manager/dashboard' },
    { label: 'Field Map', to: '/branch-manager/leaflet' },
    { label: 'Field Activity Reports', to: '/branch-manager/field-activity-reports' },
    { label: 'Collector Dispatch', to: '/branch-manager/field-operations/collectors' },
    { label: 'Sales Agent Dispatch', to: '/branch-manager/field-operations/sales' },
    { label: 'Territories', to: '/branch-manager/territories' },
    { label: 'User Management', to: '/branch-manager/users' },
    { label: 'Customers', to: '/branch-manager/customers' },
    { label: 'Office Collection', to: '/branch-manager/office-collection' },
    { label: 'Payments & Ledger', to: '/branch-manager/ledger' },
    { label: 'Credit Investigations', to: '/branch-manager/ci-approvals' },
    { label: 'Approval Center', to: '/branch-manager/approval-center' },
    { label: 'Branch Inventory', to: '/branch-manager/branch-inventory' },
    { label: 'Staff Performance', to: '/branch-manager/staff-performance?period=week&tab=collectors' },
    { label: 'SAW Results', to: '/branch-manager/saw-results' },
    { label: 'Reports & Analytics', to: '/branch-manager/reports' },
    { label: 'Alerts & Exceptions', to: '/branch-manager/alerts' },
    { label: 'Audit Log', to: '/branch-manager/audit-log' },
    { label: 'Notifications', to: '/branch-manager/notifications' },
    { label: 'Settings', to: '/branch-manager/settings' },
  ],
  routes: {},
};
