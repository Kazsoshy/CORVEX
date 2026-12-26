import { getCIById, getCollectorById, getSalesAgentById } from '../data/branchManagerMockData';

const ROUTE_DEFINITIONS = [
  { pattern: /^\/branch-manager\/dashboard$/, pageType: 'dashboard' },
  { pattern: /^\/branch-manager\/settings$/, pageType: 'settings' },
  { pattern: /^\/branch-manager\/approval-center$/, pageType: 'approvalCenter' },
  { pattern: /^\/branch-manager\/audit-log$/, pageType: 'auditLog' },
  { pattern: /^\/branch-manager\/customers$/, pageType: 'customers' },
  { pattern: /^\/branch-manager\/office-collection$/, pageType: 'officeCollection' },
  { pattern: /^\/branch-manager\/customers\/([^/]+)$/, pageType: 'customerDetail', params: ['customerId'] },
  { pattern: /^\/branch-manager\/territories$/, pageType: 'territories' },
  { pattern: /^\/branch-manager\/users$/, pageType: 'userList' },
  { pattern: /^\/branch-manager\/users\/add$/, pageType: 'userForm' },
  { pattern: /^\/branch-manager\/users\/([^/]+)$/, pageType: 'userForm', params: ['userId'] },
  { pattern: /^\/branch-manager\/saw-results$/, pageType: 'sawResults' },
  { pattern: /^\/branch-manager\/field-activity-reports$/, pageType: 'fieldActivityReports' },
  { pattern: /^\/branch-manager\/field-activity-reports\/([^/]+)$/, pageType: 'fieldActivityReportDetail', params: ['reportId'] },
  { pattern: /^\/branch-manager\/branch-inventory$/, pageType: 'branchInventory' },
  { pattern: /^\/branch-manager\/field-operations$/, pageType: 'fieldOperations' },
  { pattern: /^\/branch-manager\/field-operations\/performance$/, pageType: 'routePerformance' },
  { pattern: /^\/branch-manager\/field-operations\/collectors$/, pageType: 'collectorRoutes' },
  { pattern: /^\/branch-manager\/field-operations\/collectors\/history$/, pageType: 'collectorRouteHistory' },
  { pattern: /^\/branch-manager\/field-operations\/collectors\/([^/]+)\/history$/, pageType: 'collectorAgentRouteHistory', params: ['collectorId'] },
  { pattern: /^\/branch-manager\/field-operations\/collectors\/([^/]+)$/, pageType: 'collectorDetail', params: ['collectorId'] },
  { pattern: /^\/branch-manager\/field-operations\/sales$/, pageType: 'salesSchedules' },
  { pattern: /^\/branch-manager\/field-operations\/sales\/history$/, pageType: 'salesAssignmentHistory' },
  { pattern: /^\/branch-manager\/field-operations\/sales\/([^/]+)\/history$/, pageType: 'salesAgentAssignmentHistory', params: ['agentId'] },
  { pattern: /^\/branch-manager\/field-operations\/sales\/([^/]+)$/, pageType: 'salesAgentDetail', params: ['agentId'] },
  { pattern: /^\/branch-manager\/ci-approvals$/, pageType: 'ciQueue' },
  { pattern: /^\/branch-manager\/ci-approvals\/([^/]+)$/, pageType: 'ciDetail', params: ['ciId'] },
  { pattern: /^\/branch-manager\/leaflet$/, pageType: 'leafletMap' },
  { pattern: /^\/branch-manager\/leaflet\/territory$/, pageType: 'leafletTerritory' },
  // Legacy analytics URLs redirect to Field Map modes via resolveBranchManagerPage.
  { pattern: /^\/branch-manager\/leaflet\/delinquency$/, pageType: 'leafletMap' },
  { pattern: /^\/branch-manager\/leaflet\/profitability$/, pageType: 'leafletMap' },
  // Thin map-only detail is retired — open the real customer record.
  { pattern: /^\/branch-manager\/leaflet\/account\/([^/]+)$/, pageType: 'customerDetail', params: ['customerId'] },
  { pattern: /^\/branch-manager\/reports$/, pageType: 'reports' },
  { pattern: /^\/branch-manager\/reports\/collection$/, pageType: 'reportCollection' },
  { pattern: /^\/branch-manager\/reports\/sales$/, pageType: 'reportSales' },
  { pattern: /^\/branch-manager\/reports\/inventory$/, pageType: 'reportInventory' },
  { pattern: /^\/branch-manager\/reports\/delinquency$/, pageType: 'reportDelinquency' },
  { pattern: /^\/branch-manager\/saw-results$/, pageType: 'sawResults' },
  { pattern: /^\/branch-manager\/reports\/invoices$/, pageType: 'reportInvoices' },
  { pattern: /^\/branch-manager\/staff-performance$/, pageType: 'staffPerformance' },
  { pattern: /^\/branch-manager\/staff-performance\/(collector|sales)\/([^/]+)$/, pageType: 'staffPerformanceScorecard', params: ['scorecardRole', 'staffId'] },
  { pattern: /^\/branch-manager\/staff-performance\/collectors$/, pageType: 'staffCollectors' },
  { pattern: /^\/branch-manager\/staff-performance\/sales$/, pageType: 'staffSales' },
  { pattern: /^\/branch-manager\/staff-performance\/scorecards$/, pageType: 'staffScorecards' },
  { pattern: /^\/branch-manager\/ledger$/, pageType: 'ledger' },
  { pattern: /^\/branch-manager\/sales-history\/([^/]+)$/, pageType: 'salesInvoice', params: ['invoiceId'] },
  { pattern: /^\/branch-manager\/payment-history$/, pageType: 'ledgerRedirect' },
  { pattern: /^\/branch-manager\/payment-history\/([^/]+)$/, pageType: 'creditDetail', params: ['creditId'] },
  // Legacy aliases kept for matchers; App redirects /credit-history → /payment-history.
  { pattern: /^\/branch-manager\/credit-history$/, pageType: 'creditHistory' },
  { pattern: /^\/branch-manager\/credit-history\/([^/]+)$/, pageType: 'creditDetail', params: ['creditId'] },
  { pattern: /^\/branch-manager\/alerts$/, pageType: 'alerts' },
  { pattern: /^\/branch-manager\/notifications$/, pageType: 'notifications' },
  { pattern: /^\/branch-manager\/profile$/, pageType: 'profile' },
];

export function matchBranchManagerRoute(pathname) {
  for (const route of ROUTE_DEFINITIONS) {
    const match = pathname.match(route.pattern);
    if (!match) continue;
    const params = {};
    route.params?.forEach((name, index) => {
      params[name] = match[index + 1];
    });
    return { pageType: route.pageType, params };
  }
  return null;
}

export function buildBranchManagerBreadcrumbs(pageType, params = {}) {
  const crumbs = [{ label: 'Dashboard', to: '/branch-manager/dashboard' }];
  const collectorPathId = params.collectorId ? encodeURIComponent(String(params.collectorId).replace(/\/+$/, '')) : '';
  const collectorBase = '/branch-manager/field-operations/collectors';
  const collector = params.collectorId ? getCollectorById(params.collectorId) : null;
  const agent = params.agentId ? getSalesAgentById(params.agentId) : null;
  const ci = params.ciId ? getCIById(params.ciId) : null;
  const fieldOps = [{ label: 'Routes & Schedules', to: '/branch-manager/field-operations' }];
  const ciCrumbs = [{ label: 'Credit Investigation', to: '/branch-manager/ci-approvals' }];
  const leafletCrumbs = [{ label: 'Field Map', to: '/branch-manager/leaflet' }];
  const reportsCrumbs = [{ label: 'Reports & Analytics', to: '/branch-manager/reports' }];
  const staffCrumbs = [{ label: 'Staff Performance', to: '/branch-manager/staff-performance?period=week&tab=collectors' }];
  const creditCrumbs = [{ label: 'Payments & Ledger', to: '/branch-manager/ledger?tab=payments' }];

  switch (pageType) {
    case 'dashboard': return [{ label: 'Dashboard', to: '/branch-manager/dashboard' }];
    case 'settings': return [...crumbs, { label: 'Settings', to: '/branch-manager/settings' }];
    case 'approvalCenter': return [...crumbs, { label: 'Approval Center', to: '/branch-manager/approval-center' }];
    case 'auditLog': return [...crumbs, { label: 'Audit Log', to: '/branch-manager/audit-log' }];
    case 'customers': return [...crumbs, { label: 'Customers', to: '/branch-manager/customers' }];
    case 'officeCollection': return [...crumbs, { label: 'Office Collection', to: '/branch-manager/office-collection' }];
    case 'customerDetail': return [...crumbs, { label: 'Customers', to: '/branch-manager/customers' }, { label: 'Customer Detail', to: `/branch-manager/customers/${params.customerId}` }];
    case 'territories': return [...crumbs, { label: 'Territories', to: '/branch-manager/territories' }];
    case 'userList': return [...crumbs, { label: 'User Management', to: '/branch-manager/users' }];
    case 'userForm': return [...crumbs, { label: 'User Management', to: '/branch-manager/users' }, { label: params.userId ? 'Edit User' : 'Add User', to: params.userId ? `/branch-manager/users/${params.userId}` : '/branch-manager/users/add' }];
    case 'sawResults': return [...crumbs, { label: 'SAW Results', to: '/branch-manager/saw-results' }];
    case 'ledger': return [...crumbs, { label: 'Payments & Ledger', to: '/branch-manager/ledger' }];
    case 'ledgerRedirect': return [...crumbs, { label: 'Payments & Ledger', to: '/branch-manager/ledger' }];
    case 'creditHistory': return [...crumbs, ...creditCrumbs];
    case 'creditDetail': return [...crumbs, ...creditCrumbs, { label: 'Payment Details', to: `/branch-manager/payment-history/${params.creditId}` }];
    case 'salesInvoice': return [...crumbs, { label: 'Payments & Ledger', to: '/branch-manager/ledger?tab=sales' }, { label: 'Invoice Details', to: `/branch-manager/sales-history/${params.invoiceId}` }];
    case 'fieldActivityReports': return [...crumbs, { label: 'Field Activity Reports', to: '/branch-manager/field-activity-reports' }];
    case 'fieldActivityReportDetail': return [...crumbs, { label: 'Field Activity Reports', to: '/branch-manager/field-activity-reports' }, { label: 'Report Detail', to: `/branch-manager/field-activity-reports/${params.reportId}` }];
    case 'branchInventory': return [...crumbs, { label: 'Branch Inventory', to: '/branch-manager/branch-inventory' }];
    case 'fieldOperations': return [...crumbs, ...fieldOps];
    case 'routePerformance': return [...crumbs, ...fieldOps, { label: "Today's Routes", to: '/branch-manager/field-operations/performance' }];
    case 'collectorRoutes': return [...crumbs, ...fieldOps, { label: 'Collector Dispatch', to: '/branch-manager/field-operations/collectors' }];
    case 'collectorRouteHistory': return [...crumbs, ...fieldOps, { label: 'Collector Dispatch', to: '/branch-manager/field-operations/collectors' }, { label: 'Route History', to: '/branch-manager/field-operations/collectors/history' }];
    case 'collectorAgentRouteHistory': return [...crumbs, ...fieldOps, { label: 'Collector Dispatch', to: '/branch-manager/field-operations/collectors' }, { label: collector?.name ?? 'Collector', to: `${collectorBase}/${collectorPathId}` }, { label: 'Route History', to: `${collectorBase}/${collectorPathId}/history` }];
    case 'collectorDetail': return [...crumbs, ...fieldOps, { label: 'Collector Dispatch', to: '/branch-manager/field-operations/collectors' }, { label: collector?.name ?? 'Daily Dispatch', to: `${collectorBase}/${collectorPathId}` }];
    case 'salesSchedules': return [...crumbs, ...fieldOps, { label: 'Sales Agent Dispatch', to: '/branch-manager/field-operations/sales' }];
    case 'salesAssignmentHistory': return [...crumbs, ...fieldOps, { label: 'Sales Agent Dispatch', to: '/branch-manager/field-operations/sales' }, { label: 'Assignment History', to: '/branch-manager/field-operations/sales/history' }];
    case 'salesAgentAssignmentHistory': return [...crumbs, ...fieldOps, { label: 'Sales Agent Dispatch', to: '/branch-manager/field-operations/sales' }, { label: agent?.name ?? 'Sales Agent', to: `/branch-manager/field-operations/sales/${params.agentId}` }, { label: 'Assignment History', to: `/branch-manager/field-operations/sales/${params.agentId}/history` }];
    case 'salesAgentDetail': return [...crumbs, ...fieldOps, { label: 'Sales Agent Dispatch', to: '/branch-manager/field-operations/sales' }, { label: agent?.name ?? 'Daily Dispatch', to: `/branch-manager/field-operations/sales/${params.agentId}` }];
    case 'ciQueue': return [...crumbs, ...ciCrumbs];
    case 'ciDetail': return [...crumbs, ...ciCrumbs, { label: ci?.customerName ?? 'CI Detail', to: `/branch-manager/ci-approvals/${params.ciId}` }];
    case 'leafletMap': return [...crumbs, ...leafletCrumbs];
    case 'leafletTerritory': return [...crumbs, ...leafletCrumbs, { label: 'Coverage', to: '/branch-manager/leaflet/territory' }];
    case 'reports': return [...crumbs, ...reportsCrumbs];
    case 'reportCollection': return [...crumbs, ...reportsCrumbs, { label: 'Collection Reports', to: '/branch-manager/reports/collection' }];
    case 'reportSales': return [...crumbs, ...reportsCrumbs, { label: 'Sales Reports', to: '/branch-manager/reports/sales' }];
    case 'reportInventory': return [...crumbs, ...reportsCrumbs, { label: 'Inventory Reports', to: '/branch-manager/reports/inventory' }];
    case 'reportDelinquency': return [...crumbs, ...reportsCrumbs, { label: 'Delinquency Reports', to: '/branch-manager/reports/delinquency' }];
    case 'reportInvoices': return [...crumbs, ...reportsCrumbs, { label: 'Sales Invoices', to: '/branch-manager/reports/invoices' }];
    case 'sawResults': return [...crumbs, { label: 'SAW Results', to: '/branch-manager/saw-results' }];
    case 'staffPerformance': return [...crumbs, ...staffCrumbs];
    case 'staffPerformanceScorecard': {
      const role = params.scorecardRole === 'sales' ? 'sales' : 'collector';
      const staffId = params.staffId ? encodeURIComponent(String(params.staffId)) : '';
      return [
        ...crumbs,
        ...staffCrumbs,
        { label: 'Scorecard', to: `/branch-manager/staff-performance/${role}/${staffId}` },
      ];
    }
    case 'staffCollectors': return [...crumbs, ...staffCrumbs, { label: 'Collectors', to: '/branch-manager/staff-performance/collectors' }];
    case 'staffSales': return [...crumbs, ...staffCrumbs, { label: 'Sales Agents', to: '/branch-manager/staff-performance/sales' }];
    case 'staffScorecards': return [...crumbs, ...staffCrumbs, { label: 'Performance Scorecards', to: '/branch-manager/staff-performance/scorecards' }];
    case 'alerts': return [...crumbs, { label: 'Alerts & Exceptions', to: '/branch-manager/alerts' }];
    case 'notifications': return [...crumbs, { label: 'Notifications', to: '/branch-manager/notifications' }];
    case 'profile': return [...crumbs, { label: 'Profile', to: '/branch-manager/profile' }];
    default: return crumbs;
  }
}

export function resolveBranchManagerPage(pathname) {
  const match = matchBranchManagerRoute(pathname);
  if (!match) return null;

  const titles = {
    dashboard: 'Dashboard',
    settings: 'Settings',
    approvalCenter: 'Approval Center',
    auditLog: 'Audit Log',
    customers: 'Customers',
    officeCollection: 'Office Collection',
    customerDetail: 'Customer Detail',
    territories: 'Territories',
    userList: 'User Management',
    userForm: 'User Management',
    sawResults: 'SAW Results',
    fieldActivityReports: 'Field Activity Reports',
    fieldActivityReportDetail: 'Field Activity Report',
    branchInventory: 'Branch Inventory',
    fieldOperations: 'Routes & Schedules',
    routePerformance: "Today's Routes",
    collectorRoutes: 'Collector Dispatch',
    collectorRouteHistory: 'Collector Route History',
    collectorAgentRouteHistory: 'Collector Route History',
    collectorDetail: 'Daily Dispatch',
    salesSchedules: 'Sales Agent Dispatch',
    salesAssignmentHistory: 'Sales Assignment History',
    salesAgentAssignmentHistory: 'Sales Assignment History',
    salesAgentDetail: 'Daily Dispatch',
    ciQueue: 'Credit Investigation',
    ciDetail: 'Credit Investigation Detail',
    leafletMap: 'Field Map',
    leafletTerritory: 'Coverage',
    reports: 'Reports & Analytics',
    reportCollection: 'Collection Reports',
    reportSales: 'Sales Reports',
    reportInventory: 'Inventory Reports',
    reportDelinquency: 'Delinquency Reports',
    reportInvoices: 'Sales Invoices',
    staffPerformance: 'Staff Performance',
    staffPerformanceScorecard: 'Staff Performance · Scorecard',
    staffCollectors: 'Staff Performance · Collectors',
    staffSales: 'Staff Performance · Sales Agents',
    staffScorecards: 'Staff Performance',
    ledger: 'Payments & Ledger',
    ledgerRedirect: 'Payments & Ledger',
    salesInvoice: 'Invoice Details',
    creditHistory: 'Payment History',
    creditDetail: 'Payment Details',
    alerts: 'Alerts & Exceptions',
    notifications: 'Notifications',
    profile: 'Profile',
  };

  return {
    pageType: match.pageType,
    params: match.params,
    breadcrumbs: buildBranchManagerBreadcrumbs(match.pageType, match.params),
    title: titles[match.pageType] ?? 'Branch Manager',
    badge: 'Branch manager',
  };
}

export function isBranchManagerNavActive(fullPath, navTo) {
  const pathname = fullPath.split('?')[0];
  if (navTo === '/branch-manager/dashboard') {
    return pathname === '/branch-manager/dashboard';
  }
  if (navTo === '/branch-manager/customers') return pathname.startsWith('/branch-manager/customers');
  if (navTo === '/branch-manager/office-collection') return pathname === '/branch-manager/office-collection';
  if (navTo === '/branch-manager/field-operations/collectors') {
    return pathname === '/branch-manager/field-operations/collectors'
      || pathname.startsWith('/branch-manager/field-operations/collectors/');
  }
  if (navTo === '/branch-manager/field-operations/sales') {
    return pathname === '/branch-manager/field-operations/sales'
      || pathname.startsWith('/branch-manager/field-operations/sales/');
  }
  if (navTo === '/branch-manager/field-operations') {
    return pathname === '/branch-manager/field-operations'
      || pathname === '/branch-manager/field-operations/performance';
  }
  if (navTo === '/branch-manager/field-activity-reports') return pathname.startsWith('/branch-manager/field-activity-reports');
  if (navTo === '/branch-manager/branch-inventory') return pathname === '/branch-manager/branch-inventory';
  if (navTo === '/branch-manager/territories') return pathname.startsWith('/branch-manager/territories');
  if (navTo === '/branch-manager/users') return pathname.startsWith('/branch-manager/users');
  if (navTo === '/branch-manager/saw-results') return pathname.startsWith('/branch-manager/saw-results');
  if (navTo === '/branch-manager/ci-approvals') return pathname.startsWith('/branch-manager/ci-approvals');
  if (navTo === '/branch-manager/leaflet') return pathname.startsWith('/branch-manager/leaflet');
  if (navTo === '/branch-manager/reports') return pathname.startsWith('/branch-manager/reports');
  if (navTo === '/branch-manager/saw-results') return pathname === '/branch-manager/saw-results';
  if (navTo === '/branch-manager/staff-performance') return pathname.startsWith('/branch-manager/staff-performance');
  if (navTo === '/branch-manager/ledger' || navTo === '/branch-manager/payment-history' || navTo === '/branch-manager/credit-history') {
    return pathname === '/branch-manager/ledger'
      || pathname.startsWith('/branch-manager/payment-history')
      || pathname.startsWith('/branch-manager/credit-history')
      || pathname.startsWith('/branch-manager/sales-history');
  }
  if (navTo === '/branch-manager/approval-center') return pathname === '/branch-manager/approval-center';
  if (navTo === '/branch-manager/alerts') return pathname === '/branch-manager/alerts';
  if (navTo === '/branch-manager/audit-log') return pathname === '/branch-manager/audit-log';
  if (navTo === '/branch-manager/notifications') return pathname === '/branch-manager/notifications';
  if (navTo === '/branch-manager/profile') return pathname === '/branch-manager/profile';
  if (navTo === '/branch-manager/settings') return pathname === '/branch-manager/settings';
  return pathname === navTo;
}
