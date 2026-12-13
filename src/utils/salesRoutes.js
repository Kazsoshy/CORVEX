const ROUTE_DEFINITIONS = [
  { pattern: /^\/sales\/dashboard$/, pageType: 'dashboard' },
  { pattern: /^\/sales\/settings$/, pageType: 'settings' },
  { pattern: /^\/sales\/schedule\/map$/, pageType: 'scheduleMap' },
  { pattern: /^\/sales\/schedule\/(\d+)$/, pageType: 'areaAssignmentDetail', params: ['assignmentId'] },
  { pattern: /^\/sales\/schedule$/, pageType: 'scheduleList' },
  { pattern: /^\/sales\/field-reports\/(\d+)$/, pageType: 'fieldActivityReportDetail', params: ['reportId'] },
  { pattern: /^\/sales\/field-reports$/, pageType: 'fieldActivityReports' },
  { pattern: /^\/sales\/customers$/, pageType: 'customers' },
  { pattern: /^\/sales\/customers\/new$/, pageType: 'customerForm' },
  { pattern: /^\/sales\/customers\/(\d+)\/edit$/, pageType: 'customerEdit', params: ['customerId'] },
  { pattern: /^\/sales\/customers\/(\d+)$/, pageType: 'customerDetail', params: ['customerId'] },
  // Legacy alias — keep so old bookmarks and in-flight links still resolve
  { pattern: /^\/sales\/customer-detail\/([^/]+)$/, pageType: 'customerDetail', params: ['customerId'] },
  { pattern: /^\/sales\/visit-log\/(\d+)$/, pageType: 'visitLog', params: ['visitId'] },
  { pattern: /^\/sales\/log-sale\/(\d+)$/, pageType: 'logSale', params: ['customerId'] },
  { pattern: /^\/sales\/log-sale$/, pageType: 'logSale' },
  { pattern: /^\/sales\/ci-form\/(\d+)$/, pageType: 'ciForm', params: ['customerId'] },
  { pattern: /^\/sales\/credit-investigations$/, pageType: 'ciSubmissions' },
  { pattern: /^\/sales\/credit-investigations\/(\d+)$/, pageType: 'ciSubmissionDetail', params: ['ciId'] },
  { pattern: /^\/sales\/history$/, pageType: 'history' },
  { pattern: /^\/sales\/invoices\/([^/]+)$/, pageType: 'invoiceDetails', params: ['invoiceId'] },
  { pattern: /^\/sales\/history\/([^/]+)$/, pageType: 'invoiceDetails', params: ['invoiceId'] },
  // Legacy product-detail URLs resolve to the inventory list (no SA product detail page).
  { pattern: /^\/sales\/inventory\/([^/]+)$/, pageType: 'inventory' },
  { pattern: /^\/sales\/inventory$/, pageType: 'inventory' },
  { pattern: /^\/sales\/notifications$/, pageType: 'notifications' },
  { pattern: /^\/sales\/profile$/, pageType: 'profile' },
  { pattern: /^\/sales\/route-tracking$/, pageType: 'routeTracking' },
  { pattern: /^\/sales\/purchase-requests$/, pageType: 'purchaseRequests' },
  { pattern: /^\/sales\/payment-history$/, pageType: 'creditHistory' },
  { pattern: /^\/sales\/payment-history\/([^/]+)$/, pageType: 'creditDetail', params: ['creditId'] },
  { pattern: /^\/sales\/credit-history$/, pageType: 'creditHistory' },
  { pattern: /^\/sales\/credit-history\/([^/]+)$/, pageType: 'creditDetail', params: ['creditId'] },
  { pattern: /^\/sales\/audit-log$/, pageType: 'auditLog' },
];

export function matchSalesRoute(pathname) {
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

export function getParentContext(search) {
  const params = new URLSearchParams(search);
  const from = params.get('from');
  if (from === 'schedule' || from === 'customers') return from;
  return 'customers';
}

export function buildSalesBreadcrumbs(pageType, params = {}, parentContext = 'customers') {
  const crumbs = [{ label: 'Dashboard', to: '/sales/dashboard' }];
  const customerLabel = params.customerId ? `Customer #${params.customerId}` : 'Customer Detail';
  const creditCrumbs = [{ label: 'Payment History', to: '/sales/payment-history' }];

  switch (pageType) {
    case 'dashboard':
      return [{ label: 'Dashboard', to: '/sales/dashboard' }];

    case 'settings':
      return [...crumbs, { label: 'Settings', to: '/sales/settings' }];

    case 'scheduleList':
    case 'scheduleMap':
      return [
        ...crumbs,
        { label: "Today's Schedule", to: '/sales/schedule' },
        ...(pageType === 'scheduleMap' ? [{ label: 'Territory Map', to: '/sales/schedule/map' }] : []),
      ];

    case 'areaAssignmentDetail':
      return [
        ...crumbs,
        { label: "Today's Schedule", to: '/sales/schedule' },
        { label: 'Assigned Area', to: `/sales/schedule/${params.assignmentId}` },
      ];

    case 'fieldActivityReports':
      return [...crumbs, { label: 'Visit Outcomes', to: '/sales/field-reports' }];

    case 'fieldActivityReportDetail':
      return [
        ...crumbs,
        { label: 'Visit Outcomes', to: '/sales/field-reports' },
        { label: 'Outcome Detail', to: `/sales/field-reports/${params.reportId}` },
      ];

    case 'customers':
      return [...crumbs, { label: 'Customers', to: '/sales/customers' }];

    case 'customerForm':
      return [...crumbs, { label: 'Customers', to: '/sales/customers' }, { label: 'Add Customer', to: '/sales/customers/new' }];

    case 'customerEdit':
      return [
        ...crumbs,
        { label: 'Customers', to: '/sales/customers' },
        { label: customerLabel, to: `/sales/customers/${params.customerId}?from=customers` },
        { label: 'Edit', to: `/sales/customers/${params.customerId}/edit` },
      ];

    case 'customerDetail': {
      const parentCrumb =
        parentContext === 'schedule'
          ? { label: "Today's Schedule", to: '/sales/schedule' }
          : { label: 'Customers', to: '/sales/customers' };
      return [...crumbs, parentCrumb, { label: customerLabel, to: `/sales/customers/${params.customerId}?from=${parentContext}` }];
    }

    case 'visitLog':
      return [
        ...crumbs,
        { label: "Today's Schedule", to: '/sales/schedule' },
        { label: 'Field Visit Log', to: `/sales/visit-log/${params.visitId}` },
      ];

    case 'logSale':
      return [
        ...crumbs,
        {
          label: 'Log a Sale',
          to: params.customerId ? `/sales/log-sale/${params.customerId}` : '/sales/log-sale',
        },
      ];

    case 'ciSubmissions':
      return [...crumbs, { label: 'Credit Reviews', to: '/sales/credit-investigations' }];

    case 'ciSubmissionDetail':
      return [
        ...crumbs,
        { label: 'Credit Reviews', to: '/sales/credit-investigations' },
        { label: `CI #${params.ciId}`, to: `/sales/credit-investigations/${params.ciId}` },
      ];

    case 'ciForm':
      return [
        ...buildSalesBreadcrumbs('customerDetail', params, parentContext).slice(0, -1),
        { label: customerLabel, to: `/sales/customers/${params.customerId}?from=${parentContext}` },
        { label: 'Request Credit Review', to: `/sales/ci-form/${params.customerId}?from=${parentContext}` },
      ];

    case 'history':
      return [...crumbs, { label: 'Sales History', to: '/sales/history' }];

    case 'invoiceDetails':
      return [
        ...crumbs,
        { label: 'Sales History', to: '/sales/history' },
        { label: `Invoice #${params.invoiceId}`, to: `/sales/invoices/${params.invoiceId}` },
      ];

    case 'inventory':
      return [...crumbs, { label: 'Inventory', to: '/sales/inventory' }];

    case 'creditHistory':
      return [...crumbs, ...creditCrumbs];

    case 'creditDetail':
      return [...crumbs, ...creditCrumbs, { label: 'Payment Details', to: `/sales/payment-history/${params.creditId}` }];

    case 'notifications':
      return [...crumbs, { label: 'Notifications', to: '/sales/notifications' }];

    case 'profile':
      return [...crumbs, { label: 'Profile', to: '/sales/profile' }];

    case 'routeTracking':
      return [...crumbs, { label: 'Field Visits', to: '/sales/route-tracking' }];

    case 'purchaseRequests':
      return [...crumbs, { label: 'Customer Referrals', to: '/sales/purchase-requests' }];

    case 'auditLog':
      return [...crumbs, { label: 'Audit Log', to: '/sales/audit-log' }];

    default:
      return crumbs;
  }
}

export function resolveSalesPage(pathname, search = '') {
  const match = matchSalesRoute(pathname);
  if (!match) return null;

  const parentContext = getParentContext(search);
  const breadcrumbs = buildSalesBreadcrumbs(match.pageType, match.params, parentContext);

  const titles = {
    dashboard: 'Dashboard',
    settings: 'Settings',
    scheduleList: "Today's Schedule",
    scheduleMap: 'Territory Map',
    areaAssignmentDetail: 'Assigned Area',
    fieldActivityReports: 'Visit Outcomes',
    fieldActivityReportDetail: 'Visit Outcome',
    customers: 'Customers',
    customerForm: 'Add Customer',
    customerEdit: 'Edit Customer',
    customerDetail: 'Customer Detail',
    visitLog: 'Field Visit Log',
    logSale: 'Log a Sale',
    ciForm: 'Request Credit Review',
    ciSubmissions: 'Credit Reviews',
    ciSubmissionDetail: 'Credit Review Detail',
    history: 'Sales History',
    invoiceDetails: 'Invoice Details',
    inventory: 'Inventory',
    notifications: 'Notifications',
    profile: 'Profile',
    routeTracking: 'Field Visits',
    purchaseRequests: 'Customer Referrals',
    auditLog: 'Audit Log',
    creditHistory: 'Payment History',
    creditDetail: 'Payment Details',
  };

  return {
    pageType: match.pageType,
    params: match.params,
    parentContext,
    breadcrumbs,
    title: titles[match.pageType] ?? 'Sales Agent',
    badge: 'Sales agent',
  };
}

export function isSalesNavActive(fullPath, navTo) {
  const pathname = fullPath.split('?')[0];
  if (navTo === '/sales/dashboard') return pathname === '/sales/dashboard' || pathname === '/sales/audit-log';
  if (navTo === '/sales/route-tracking') return pathname === '/sales/route-tracking';
  if (navTo === '/sales/purchase-requests') return pathname.startsWith('/sales/purchase-requests');
  if (navTo === '/sales/log-sale') return pathname.startsWith('/sales/log-sale');
  if (navTo === '/sales/schedule') {
    return pathname.startsWith('/sales/schedule')
      || pathname.startsWith('/sales/visit-log')
      || fullPath.includes('from=schedule');
  }
  if (navTo === '/sales/field-reports') return pathname.startsWith('/sales/field-reports');
  if (navTo === '/sales/customers') {
    return pathname === '/sales/customers'
      || pathname === '/sales/customers/new'
      || /^\/sales\/customers\/\d+\/edit$/.test(pathname)
      || pathname.startsWith('/sales/customers/')
      || /^\/sales\/customers\/\d+$/.test(pathname)
      || fullPath.includes('from=customers');
  }
  if (navTo === '/sales/history') return pathname.startsWith('/sales/history') || pathname.startsWith('/sales/invoices');
  if (navTo === '/sales/inventory') return pathname.startsWith('/sales/inventory');
  if (navTo === '/sales/notifications') return pathname === '/sales/notifications';
  if (navTo === '/sales/payment-history' || navTo === '/sales/credit-history') {
    return pathname.startsWith('/sales/payment-history')
      || pathname.startsWith('/sales/credit-history');
  }
  if (navTo === '/sales/credit-investigations') {
    return pathname.startsWith('/sales/credit-investigations') || pathname.startsWith('/sales/ci-form');
  }
  if (navTo === '/sales/profile') return pathname === '/sales/profile';
  if (navTo === '/sales/settings') return pathname === '/sales/settings';
  return pathname === navTo || pathname.startsWith(`${navTo}/`);
}
