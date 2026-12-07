import { resolveAdminPage } from './adminRoutes';
import { resolveBranchManagerPage } from './branchManagerRoutes';
import { OM_LEDGER_PATH, getLedgerLegacyTab, buildLedgerUrl, isLedgerPath } from './omLedgerRoutes.js';
import { getOmLegacyRedirectEntry } from './omLegacyRoutes.js';

const ROUTE_DEFINITIONS = [
  { pattern: /^\/operating-manager\/dashboard$/, pageType: 'dashboard' },
  // Legacy alias — redirects to admin inventory (same module)
  { pattern: /^\/operating-manager\/inventory-centralization$/, pageType: 'inventoryCentralizationRedirect' },
  { pattern: /^\/operating-manager\/branch-performance$/, pageType: 'branchPerformance' },
  { pattern: /^\/operating-manager\/branch-performance\/comparison$/, pageType: 'branchComparison' },
  { pattern: /^\/operating-manager\/branch-performance\/branch\/([^/]+)$/, pageType: 'branchDetail', params: ['branchId'] },
  { pattern: /^\/operating-manager\/branch-performance\/trends$/, pageType: 'historicalTrends' },
  { pattern: /^\/operating-manager\/leaflet$/, pageType: 'leafletMap' },
  { pattern: /^\/operating-manager\/leaflet\/delinquency$/, pageType: 'leafletDelinquency' },
  { pattern: /^\/operating-manager\/leaflet\/profitability$/, pageType: 'leafletProfitability' },
  { pattern: /^\/operating-manager\/leaflet\/territory$/, pageType: 'leafletTerritory' },
  { pattern: /^\/operating-manager\/reports$/, pageType: 'reports' },
  { pattern: /^\/operating-manager\/reports\/collections$/, pageType: 'reportCollections' },
  { pattern: /^\/operating-manager\/reports\/sales$/, pageType: 'reportSales' },
  { pattern: /^\/operating-manager\/reports\/inventory$/, pageType: 'reportInventory' },
  { pattern: /^\/operating-manager\/reports\/delinquency$/, pageType: 'reportDelinquency' },
  { pattern: /^\/operating-manager\/reports\/executive-summary$/, pageType: 'reportExecutive' },
  { pattern: /^\/operating-manager\/notifications$/, pageType: 'notifications' },
  { pattern: /^\/operating-manager\/profile$/, pageType: 'profile' },
  { pattern: /^\/operating-manager\/customers$/, pageType: 'customers' },
  { pattern: /^\/operating-manager\/customers\/([^/]+)$/, pageType: 'customerDetail', params: ['customerId'] },
  { pattern: /^\/operating-manager\/sales-history\/([^/]+)$/, pageType: 'salesHistoryInvoice', params: ['invoiceId'] },
  { pattern: /^\/operating-manager\/territories$/, pageType: 'territories' },
  { pattern: /^\/operating-manager\/ledger$/, pageType: 'ledger' },
  { pattern: /^\/operating-manager\/saw-results$/, pageType: 'sawResults' },
];

export function matchOperatingManagerRoute(pathname) {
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

export function buildOperatingManagerBreadcrumbs(pageType, params = {}) {
  const crumbs = [{ label: 'Operating Dashboard', to: '/operating-manager/dashboard' }];
  const branchPerf = [{ label: 'Branch Performance', to: '/operating-manager/branch-performance' }];
  const gis = [{ label: 'Leaflet | OpenStreetMap', to: '/operating-manager/leaflet' }];
  const reports = [{ label: 'Reports & Analytics', to: '/operating-manager/reports' }];

  switch (pageType) {
    case 'dashboard':
      return [{ label: 'Operating Dashboard', to: '/operating-manager/dashboard' }];
    case 'inventoryCentralizationRedirect':
      return [...crumbs, { label: 'Inventory Management', to: '/operating-manager/admin/inventory' }];
    case 'branchPerformance':
      return [...crumbs, ...branchPerf];
    case 'branchComparison':
      return [...crumbs, ...branchPerf, { label: 'Branch Comparison', to: '/operating-manager/branch-performance/comparison' }];
    case 'branchDetail':
      return [...crumbs, ...branchPerf, { label: 'Branch Detail', to: `/operating-manager/branch-performance/branch/${params.branchId}` }];
    case 'historicalTrends':
      return [...crumbs, ...branchPerf, { label: 'Historical Trends', to: '/operating-manager/branch-performance/trends' }];
    case 'leafletMap':
      return [...crumbs, ...gis];
    case 'leafletDelinquency':
      return [...crumbs, ...gis, { label: 'Delinquency Heatmap', to: '/operating-manager/leaflet/delinquency' }];
    case 'leafletProfitability':
      return [...crumbs, ...gis, { label: 'Profitability Analysis', to: '/operating-manager/leaflet/profitability' }];
    case 'leafletTerritory':
      return [...crumbs, ...gis, { label: 'Territory Analysis', to: '/operating-manager/leaflet/territory' }];
    case 'reports':
      return [...crumbs, ...reports];
    case 'reportCollections':
      return [...crumbs, ...reports, { label: 'Collection Reports', to: '/operating-manager/reports/collections' }];
    case 'reportSales':
      return [...crumbs, ...reports, { label: 'Sales Reports', to: '/operating-manager/reports/sales' }];
    case 'reportInventory':
      return [...crumbs, ...reports, { label: 'Inventory Reports', to: '/operating-manager/reports/inventory' }];
    case 'reportDelinquency':
      return [...crumbs, ...reports, { label: 'Delinquency Reports', to: '/operating-manager/reports/delinquency' }];
    case 'reportExecutive':
      return [...crumbs, ...reports, { label: 'Executive Summary', to: '/operating-manager/reports/executive-summary' }];
    case 'notifications':
      return [...crumbs, { label: 'Notifications', to: '/operating-manager/notifications' }];
    case 'profile':
      return [...crumbs, { label: 'Profile', to: '/operating-manager/profile' }];
    case 'customers':
      return [...crumbs, { label: 'Customer Records', to: '/operating-manager/customers' }];
    case 'customerDetail':
      return [...crumbs, { label: 'Customer Records', to: '/operating-manager/customers' }, { label: 'Customer Detail', to: `/operating-manager/customers/${params.customerId}` }];
    case 'ledger':
    case 'ledgerRedirect':
      return [...crumbs, { label: 'Payments & Ledger', to: OM_LEDGER_PATH }];
    case 'salesHistoryInvoice':
      return [
        ...crumbs,
        { label: 'Payments & Ledger', to: buildLedgerUrl('sales') },
        { label: 'Invoice Details', to: `/operating-manager/sales-history/${params.invoiceId}` },
      ];
    case 'territories':
      return [...crumbs, { label: 'Territories', to: '/operating-manager/territories' }];
    case 'sawResults':
      return [...crumbs, { label: 'SAW Results', to: '/operating-manager/saw-results' }];
    default:
      return crumbs;
  }
}

export function resolveOperatingManagerPage(pathname) {
  // Old Payment History / Digital Receipts / Sales History list URLs now live in the
  // Payments & Ledger tab shell; the page body redirects (query kept) without mounting them.
  const legacyLedgerTab = getLedgerLegacyTab(pathname);
  if (legacyLedgerTab) {
    return {
      pageType: 'ledgerRedirect',
      params: { tab: legacyLedgerTab },
      breadcrumbs: buildOperatingManagerBreadcrumbs('ledgerRedirect'),
      title: 'Payments & Ledger',
      badge: 'Operating manager',
      module: 'operating',
    };
  }

  const legacyEntry = getOmLegacyRedirectEntry(pathname);
  if (legacyEntry) {
    return {
      pageType: 'legacyRedirect',
      params: { to: legacyEntry.to },
      breadcrumbs: [
        { label: 'Operating Dashboard', to: '/operating-manager/dashboard' },
        { label: legacyEntry.title, to: legacyEntry.to },
      ],
      title: legacyEntry.title,
      badge: 'Operating manager',
      module: 'operating',
    };
  }

  if (pathname.startsWith('/operating-manager/admin') || pathname.startsWith('/admin')) {
    const legacyPath = pathname.replace('/operating-manager/admin', '/admin');
    const resolved = resolveAdminPage(legacyPath);
    if (!resolved) return null;

    return {
      ...resolved,
      module: 'admin',
      title: ADMIN_TITLES[resolved.pageType] ?? resolved.title ?? 'Operating Manager',
      // The admin "Dashboard" crumb was the retired admin dashboard; it now means the Operating Dashboard.
      breadcrumbs: rewriteBreadcrumbs(
        resolved.breadcrumbs.map((crumb) => (
          crumb.to === '/admin/dashboard'
            ? { label: 'Operating Dashboard', to: '/operating-manager/dashboard' }
            : crumb
        )),
        '/admin',
        '/operating-manager/admin',
      ),
      badge: 'Operating manager',
    };
  }

  if (pathname.startsWith('/operating-manager/operations') || pathname.startsWith('/branch-manager')) {
    const legacyPath = pathname.replace('/operating-manager/operations', '/branch-manager');
    const resolved = resolveBranchManagerPage(legacyPath);
    if (!resolved) return null;

    const breadcrumbs = rewriteBreadcrumbs(resolved.breadcrumbs, '/branch-manager', '/operating-manager/operations')
      .map((crumb) => {
        if (resolved.pageType === 'settings' && crumb.label === 'Settings') {
          return { ...crumb, label: 'System Configuration' };
        }
        // The BM dashboard needs an assigned branch (403 for the OM); the OM's home is the Operating Dashboard.
        if (crumb.to === '/operating-manager/operations/dashboard') {
          return { label: 'Operating Dashboard', to: '/operating-manager/dashboard' };
        }
        // Payment detail and the branch ledger crumb both land on the OM ledger tab.
        if (
          crumb.to === '/operating-manager/operations/payment-history'
          || (typeof crumb.to === 'string' && crumb.to.startsWith('/operating-manager/operations/ledger'))
        ) {
          const tab = crumb.to.includes('tab=sales') ? 'sales' : 'payments';
          return { label: 'Payments & Ledger', to: buildLedgerUrl(tab) };
        }
        return crumb;
      });

    return {
      ...resolved,
      module: 'operations',
      title: OPERATION_TITLES[resolved.pageType] ?? resolved.title ?? 'Operating Manager',
      breadcrumbs,
      badge: 'Operating manager',
    };
  }

  const match = matchOperatingManagerRoute(pathname);
  if (!match) return null;

  const titles = {
    dashboard: 'Operating Dashboard',
    inventoryCentralizationRedirect: 'Inventory Management',
    branchPerformance: 'Branch Performance',
    branchComparison: 'Branch Comparison',
    branchDetail: 'Branch Detail',
    historicalTrends: 'Historical Trends',
    leafletMap: 'Leaflet | OpenStreetMap',
    leafletDelinquency: 'Delinquency Heatmap',
    leafletProfitability: 'Profitability Analysis',
    leafletTerritory: 'Territory Analysis',
    reports: 'Reports & Analytics',
    reportCollections: 'Collection Reports',
    reportSales: 'Sales Reports',
    reportInventory: 'Inventory Reports',
    reportDelinquency: 'Delinquency Reports',
    reportExecutive: 'Executive Summary',
    notifications: 'Notifications',
    profile: 'Profile',
    customers: 'Customer Records',
    customerDetail: 'Customer Detail',
    ledger: 'Payments & Ledger',
    salesHistoryInvoice: 'Invoice Details',
    sawResults: 'SAW Results',
  };

  return {
    pageType: match.pageType,
    params: match.params,
    breadcrumbs: buildOperatingManagerBreadcrumbs(match.pageType, match.params),
    title: titles[match.pageType] ?? 'Operating Manager',
    badge: 'Operating manager',
    module: 'operating',
  };
}

export function isOperatingManagerNavActive(fullPath, navTo) {
  const pathname = normalizeOperatingManagerPath(fullPath.split('?')[0]);
  if (navTo === '/operating-manager/dashboard') {
    return pathname === '/operating-manager/dashboard';
  }
  if (navTo === '/operating-manager/admin/inventory') {
    return pathname === '/operating-manager/admin/inventory'
      || pathname === '/operating-manager/inventory-centralization';
  }
  if (navTo === '/operating-manager/branch-performance') {
    return pathname.startsWith('/operating-manager/branch-performance');
  }
  if (navTo === '/operating-manager/leaflet') {
    return pathname === '/operating-manager/leaflet' || pathname.startsWith('/operating-manager/leaflet/');
  }
  if (navTo === '/operating-manager/operations/reports') {
    return pathname === navTo || pathname.startsWith(`${navTo}/`);
  }
  if (navTo === '/operating-manager/reports') {
    return pathname.startsWith('/operating-manager/reports');
  }
  if (navTo === '/operating-manager/operations/field-activity-reports') {
    return pathname.startsWith('/operating-manager/operations/field-activity-reports');
  }
  if (navTo === '/operating-manager/notifications') return pathname === '/operating-manager/notifications';
  if (navTo === '/operating-manager/profile') return pathname === '/operating-manager/profile';
  if (navTo === '/operating-manager/customers') return pathname.startsWith('/operating-manager/customers');
  if (navTo === OM_LEDGER_PATH) return isLedgerPath(pathname);
  if (navTo.split('?')[0] === '/operating-manager/operations/staff-performance') {
    return pathname.startsWith('/operating-manager/operations/staff-performance');
  }
  if (navTo === '/operating-manager/operations/field-operations') {
    return pathname === navTo || pathname.startsWith(`${navTo}/`);
  }
  if (navTo === '/operating-manager/sales-history') {
    return pathname.startsWith('/operating-manager/sales-history');
  }
  if (
    navTo === '/operating-manager/operations/payment-history'
    || navTo === '/operating-manager/operations/credit-history'
  ) {
    return pathname.startsWith('/operating-manager/operations/payment-history')
      || pathname.startsWith('/operating-manager/operations/credit-history');
  }
  return pathname === navTo;
}

const ADMIN_TITLES = {
  dashboard: 'Administration Dashboard',
  userList: 'User Management',
  userForm: 'Add / Edit User',
  branchList: 'Branch Management',
  branchDetail: 'Branch Details',
  inventory: 'Inventory Management',
  productCategories: 'Product Categories',
  suppliers: 'Suppliers',
  reports: 'System Reports',
  auditLogs: 'Audit Logs',
  notifications: 'Notifications',
  profile: 'Profile',
};

const OPERATION_TITLES = {
  dashboard: 'Operations Dashboard',
  settings: 'System Configuration',
  approvalCenter: 'Approval Center',
  auditLog: 'Audit Log',
  customers: 'Customers',
  customerDetail: 'Customer Detail',
  // Management label; field portals call the same records Visit Outcomes.
  fieldActivityReports: 'Field Activity Reports',
  fieldActivityReportDetail: 'Field Activity Report',
  fieldOperations: 'Field Operations',
  routePerformance: 'Route Performance',
  collectorRoutes: 'Collector Dispatch',
  collectorRouteHistory: 'Collector Route History',
  collectorAgentRouteHistory: 'Collector Route History',
  collectorDetail: 'Collector Daily Dispatch',
  salesSchedules: 'Sales Agent Dispatch',
  salesAssignmentHistory: 'Sales Assignment History',
  salesAgentAssignmentHistory: 'Sales Assignment History',
  salesAgentDetail: 'Sales Agent Daily Dispatch',
  ciQueue: 'CI Approval Queue',
  ciDetail: 'CI Detail',
  leafletMap: 'Leaflet | OpenStreetMap',
  leafletTerritory: 'Territory Map',
  leafletDelinquency: 'Delinquency Heatmap',
  leafletProfitability: 'Profitability Zones',
  accountLocationDetail: 'Account Location Detail',
  reports: 'Reports & Analytics',
  reportCollection: 'Collection Reports',
  reportSales: 'Sales Reports',
  reportInventory: 'Inventory Reports',
  reportDelinquency: 'Delinquency Reports',
  reportInvoices: 'Sales Reports',
  staffPerformance: 'Staff Performance',
  staffPerformanceScorecard: 'Staff Performance · Scorecard',
  staffCollectors: 'Collector Performance',
  staffSales: 'Sales Agent Performance',
  staffScorecards: 'Performance Scorecards',
  alerts: 'Alerts & Exceptions',
  notifications: 'Notifications',
  profile: 'Profile',
};

function normalizeOperatingManagerPath(pathname) {
  if (pathname.startsWith('/admin')) return pathname.replace('/admin', '/operating-manager/admin');
  if (pathname.startsWith('/branch-manager')) return pathname.replace('/branch-manager', '/operating-manager/operations');
  return pathname;
}

function rewriteBreadcrumbs(items, fromPrefix, toPrefix) {
  return items?.map((item) => ({
    ...item,
    to: item.to?.startsWith(fromPrefix) ? item.to.replace(fromPrefix, toPrefix) : item.to,
  })) ?? [];
}
