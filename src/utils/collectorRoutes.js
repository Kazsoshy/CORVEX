const ROUTE_DEFINITIONS = [
  { pattern: /^\/collector\/dashboard$/, pageType: 'dashboard' },
  { pattern: /^\/collector\/settings$/, pageType: 'settings' },
  { pattern: /^\/collector\/route\/map$/, pageType: 'routeMap' },
  { pattern: /^\/collector\/route\/summary$/, pageType: 'routeList' },
  { pattern: /^\/collector\/route$/, pageType: 'routeList' },
  { pattern: /^\/collector\/field-reports\/visit\/(\d+)$/, pageType: 'fieldActivityReportDetail', params: ['visitId'] },
  { pattern: /^\/collector\/field-reports\/(\d+)$/, pageType: 'fieldActivityReportDetail', params: ['reportId'] },
  { pattern: /^\/collector\/field-reports$/, pageType: 'fieldActivityReports' },
  { pattern: /^\/collector\/availability$/, pageType: 'availability' },
  { pattern: /^\/collector\/accounts$/, pageType: 'accounts' },
  { pattern: /^\/collector\/office-collection$/, pageType: 'officeCollection' },
  { pattern: /^\/collector\/long-overdue$/, pageType: 'longOverdue' },
  { pattern: /^\/collector\/customers\/(\d+)$/, pageType: 'accountDetail', params: ['accountId'] },
  { pattern: /^\/collector\/history$/, pageType: 'history' },
  { pattern: /^\/collector\/history\/([^/]+)$/, pageType: 'collectionPaymentDetail', params: ['paymentId'] },
  { pattern: /^\/collector\/receipts$/, pageType: 'receiptsRedirect' },
  { pattern: /^\/collector\/receipts\/(\d+)$/, pageType: 'digitalReceipt', params: ['receiptId'] },
  { pattern: /^\/collector\/notifications$/, pageType: 'notifications' },
  { pattern: /^\/collector\/profile$/, pageType: 'profile' },
  { pattern: /^\/collector\/map\/(\d+)$/, pageType: 'customerMap', params: ['accountId'] },
  // Legacy alias — keep so old bookmarks and in-flight links still resolve
  { pattern: /^\/collector\/account-detail\/(\d+)$/, pageType: 'accountDetail', params: ['accountId'] },
  { pattern: /^\/collector\/collection-log\/(\d+)$/, pageType: 'collectionLog', params: ['accountId'] },
  { pattern: /^\/collector\/receipt\/(\d+)$/, pageType: 'digitalReceipt', params: ['receiptId'] },
  { pattern: /^\/collector\/ci-form\/(\d+)$/, pageType: 'ciForm', params: ['accountId'] },
];

export function matchCollectorRoute(pathname) {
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
  if (from === 'route' || from === 'accounts') return from;
  return 'accounts';
}

export function buildCollectorBreadcrumbs(pageType, params = {}, parentContext = 'accounts') {
  const crumbs = [{ label: 'Dashboard', to: '/collector/dashboard' }];

  const accountLabel = params.accountId ? `Customer #${params.accountId}` : 'Account Detail';

  switch (pageType) {
    case 'dashboard':
      return [{ label: 'Dashboard', to: '/collector/dashboard' }];

    case 'settings':
      return [
        ...crumbs,
        { label: 'Settings', to: '/collector/settings' },
      ];

    case 'routeList':
    case 'routeMap':
    case 'routeSummary':
      return [
        ...crumbs,
        { label: "Today's Route", to: '/collector/route' },
        ...(pageType === 'routeMap' ? [{ label: 'Route Map View', to: '/collector/route/map' }] : []),
        ...(pageType === 'routeSummary' ? [{ label: 'Route Summary', to: '/collector/route/summary' }] : []),
      ];

    case 'fieldActivityReports':
      return [...crumbs, { label: 'Visit Outcomes', to: '/collector/field-reports' }];

    case 'availability':
      return [...crumbs, { label: 'My Availability', to: '/collector/availability' }];

    case 'fieldActivityReportDetail':
      return [
        ...crumbs,
        { label: 'Visit Outcomes', to: '/collector/field-reports' },
        {
          label: params.reportId
            ? `Outcome #${params.reportId}`
            : params.visitId
              ? `Visit #${params.visitId}`
              : 'Outcome Detail',
          to: params.reportId
            ? `/collector/field-reports/${params.reportId}`
            : `/collector/field-reports/visit/${params.visitId}`,
        },
      ];

    case 'accounts':
      return [...crumbs, { label: 'Customers', to: '/collector/accounts' }];

    case 'officeCollection':
      return [...crumbs, { label: 'Office Collection', to: '/collector/office-collection' }];

    case 'longOverdue':
      return [...crumbs, { label: 'Long Overdue', to: '/collector/long-overdue' }];

    case 'customerMap': {
      const parentCrumb =
        parentContext === 'route'
          ? { label: "Today's Route", to: '/collector/route' }
          : { label: 'Customers', to: '/collector/accounts' };
      return [
        ...crumbs,
        parentCrumb,
        { label: accountLabel, to: `/collector/customers/${params.accountId}?from=${parentContext}` },
        { label: 'Map', to: `/collector/map/${params.accountId}?from=${parentContext}` },
      ];
    }

    case 'accountDetail': {
      const parentCrumb =
        parentContext === 'route'
          ? { label: "Today's Route", to: '/collector/route' }
          : { label: 'Customers', to: '/collector/accounts' };
      return [...crumbs, parentCrumb, { label: accountLabel, to: `/collector/customers/${params.accountId}?from=${parentContext}` }];
    }

    case 'collectionLog':
      return [
        ...buildCollectorBreadcrumbs('accountDetail', params, parentContext).slice(0, -1),
        { label: accountLabel, to: `/collector/customers/${params.accountId}?from=${parentContext}` },
        { label: 'Collection Log', to: `/collector/collection-log/${params.accountId}?from=${parentContext}` },
      ];

    case 'ciForm':
      return [
        ...buildCollectorBreadcrumbs('accountDetail', params, parentContext).slice(0, -1),
        { label: accountLabel, to: `/collector/customers/${params.accountId}?from=${parentContext}` },
        { label: 'CI Form', to: `/collector/ci-form/${params.accountId}?from=${parentContext}` },
      ];

    case 'history':
    case 'receiptsRedirect':
      return [...crumbs, { label: 'Collection History', to: '/collector/history' }];

    case 'collectionPaymentDetail':
      return [
        ...crumbs,
        { label: 'Collection History', to: '/collector/history' },
        { label: params.paymentId ? `Payment Detail` : 'Payment Detail', to: `/collector/history/${params.paymentId}` },
      ];

    case 'digitalReceipt':
      return [
        ...crumbs,
        { label: 'Collection History', to: '/collector/history' },
        {
          label: 'Digital Receipt',
          to: `/collector/receipts/${params.receiptId}`,
        },
      ];

    case 'notifications':
      return [...crumbs, { label: 'Notifications', to: '/collector/notifications' }];

    case 'profile':
      return [...crumbs, { label: 'Profile', to: '/collector/profile' }];

    default:
      return crumbs;
  }
}

export function resolveCollectorPage(pathname, search = '') {
  const match = matchCollectorRoute(pathname);
  if (!match) return null;

  const parentContext = getParentContext(search);
  const breadcrumbs = buildCollectorBreadcrumbs(match.pageType, match.params, parentContext);

  const titles = {
    dashboard: 'Dashboard',
    settings: 'Settings',
    routeList: "Today's Route",
    routeMap: 'Route Map View',
    routeSummary: 'Route Summary',
    fieldActivityReports: 'Visit Outcomes',
    fieldActivityReportDetail: 'Visit Outcome',
    availability: 'My Availability',
    accounts: 'Customers',
    officeCollection: 'Office Collection',
    longOverdue: 'Long Overdue',
    accountDetail: 'Customer Detail',
    customerMap: 'Customer Map',
    collectionLog: 'Collection Log',
    receiptsRedirect: 'Collection History',
    digitalReceipt: 'Digital Receipt',
    ciForm: 'Credit Investigation Form',
    history: 'Collection History',
    collectionPaymentDetail: 'Payment Detail',
    notifications: 'Notifications',
    profile: 'Profile',
  };

  return {
    pageType: match.pageType,
    params: match.params,
    parentContext,
    breadcrumbs,
    title: titles[match.pageType] ?? 'Field Collector',
    badge: 'Field collector',
  };
}

export function isCollectorNavActive(fullPath, navTo) {
  const pathname = fullPath.split('?')[0];
  if (navTo === '/collector/dashboard') return pathname === '/collector/dashboard';
  if (navTo === '/collector/route') return pathname.startsWith('/collector/route') || fullPath.includes('from=route');
  if (navTo === '/collector/field-reports') return pathname === '/collector/field-reports' || pathname.startsWith('/collector/field-reports/');
  if (navTo === '/collector/availability') return pathname === '/collector/availability';
  if (navTo === '/collector/accounts') {
    return pathname === '/collector/accounts'
      || pathname.startsWith('/collector/customers/')
      || pathname.startsWith('/collector/map/')
      || fullPath.includes('from=accounts');
  }
  if (navTo === '/collector/history') {
    return pathname.startsWith('/collector/history')
      || pathname.startsWith('/collector/receipts/')
      || pathname.startsWith('/collector/receipt/');
  }
  if (navTo === '/collector/notifications') return pathname === '/collector/notifications';
  if (navTo === '/collector/profile') return pathname === '/collector/profile';
  if (navTo === '/collector/settings') return pathname === '/collector/settings';
  return pathname === navTo || pathname.startsWith(`${navTo}/`);
}
