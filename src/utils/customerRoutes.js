
const ROUTE_DEFINITIONS = [
  { pattern: /^\/customer\/login$/, pageType: 'login' },
  { pattern: /^\/customer\/dashboard$/, pageType: 'dashboard' },
  // Legacy bookmark; App redirects to /customer/dashboard
  { pattern: /^\/customer\/home$/, pageType: 'dashboard' },
  { pattern: /^\/customer\/(?:my-profile|profile)$/, pageType: 'profile' },
  { pattern: /^\/customer\/account-details$/, pageType: 'accountDetails' },
  { pattern: /^\/customer\/purchases$/, pageType: 'purchases' },
  { pattern: /^\/customer\/purchases\/([^/]+)$/, pageType: 'purchaseDetail', params: ['invoiceId'] },
  { pattern: /^\/customer\/balances$/, pageType: 'balances' },
  { pattern: /^\/customer\/purchase-requests$/, pageType: 'purchaseRequests' },
  { pattern: /^\/customer\/payment-schedule$/, pageType: 'paymentSchedule' },
  { pattern: /^\/customer\/payment-history$/, pageType: 'paymentHistory' },
  { pattern: /^\/customer\/sales-history$/, pageType: 'salesHistory' },
  { pattern: /^\/customer\/receipts$/, pageType: 'receipts' },
  { pattern: /^\/customer\/receipts\/([^/]+)$/, pageType: 'receiptDetail', params: ['receiptId'] },
  { pattern: /^\/customer\/statements$/, pageType: 'statements' },
  { pattern: /^\/customer\/statements\/([^/]+)$/, pageType: 'statementDetail', params: ['statementId'] },
  { pattern: /^\/customer\/notifications$/, pageType: 'notifications' },
  { pattern: /^\/customer\/account-settings$/, pageType: 'accountSettings' },
  { pattern: /^\/customer\/settings$/, pageType: 'settings' },
];

export function matchCustomerRoute(pathname) {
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

export function buildCustomerBreadcrumbs(pageType, params = {}) {
  const crumbs = [{ label: 'Dashboard', to: '/customer/dashboard' }];
  const receiptLabel = params.receiptId ? `Receipt #${params.receiptId}` : 'Receipt';
  const invoiceLabel = params.invoiceId ? `Invoice ${params.invoiceId}` : 'Invoice';

  switch (pageType) {
    case 'login':
      return [{ label: 'Login', to: '/customer/login' }];
    case 'dashboard':
      return [{ label: 'Dashboard', to: '/customer/dashboard' }];
    case 'profile':
      return [...crumbs, { label: 'My Profile', to: '/customer/my-profile' }];
    case 'accountDetails':
      return [...crumbs, { label: 'Account Details', to: '/customer/account-details' }];
    case 'purchases':
      return [...crumbs, { label: 'My Purchases', to: '/customer/purchases' }];
    case 'purchaseDetail':
      return [...crumbs, { label: 'My Purchases', to: '/customer/purchases' }, { label: invoiceLabel, to: `/customer/purchases/${params.invoiceId}` }];
    case 'balances':
      return [...crumbs, { label: 'Outstanding Balances', to: '/customer/balances' }];
    case 'purchaseRequests':
      return [...crumbs, { label: 'Sales Agent Referral', to: '/customer/purchase-requests' }];
    case 'paymentSchedule':
      return [...crumbs, { label: 'Payment Schedule', to: '/customer/payment-schedule' }];
    case 'paymentHistory':
      return [...crumbs, { label: 'Payment History', to: '/customer/payment-history' }];
    case 'salesHistory':
      return [...crumbs, { label: 'Sales History', to: '/customer/sales-history' }];
    case 'receipts':
      return [...crumbs, { label: 'Payment History', to: '/customer/payment-history' }, { label: 'Receipts', to: '/customer/receipts' }];
    case 'receiptDetail':
      return [...crumbs, { label: 'Payment History', to: '/customer/payment-history' }, { label: receiptLabel, to: `/customer/receipts/${params.receiptId}` }];
    case 'statements':
      return [...crumbs, { label: 'Statements', to: '/customer/statements' }];
    case 'statementDetail':
      return [...crumbs, { label: 'Statements', to: '/customer/statements' }, { label: 'Statement', to: `/customer/statements/${params.statementId}` }];
    case 'notifications':
      return [...crumbs, { label: 'Notifications', to: '/customer/notifications' }];
    case 'accountSettings':
      return [...crumbs, { label: 'Account Settings', to: '/customer/account-settings' }];
    case 'settings':
      return [...crumbs, { label: 'Settings', to: '/customer/settings' }];
    default:
      return crumbs;
  }
}

export function resolveCustomerPage(pathname) {
  const match = matchCustomerRoute(pathname);
  if (!match) return null;

  const titles = {
    login: 'Customer Login',
    dashboard: 'Dashboard',
    profile: 'My Profile',
    accountDetails: 'Account Details',
    purchases: 'My Purchases',
    purchaseDetail: 'Invoice Details',
    balances: 'Outstanding Balances',
    purchaseRequests: 'Sales Agent Referral',
    paymentSchedule: 'Payment Schedule',
    paymentHistory: 'Payment History',
    salesHistory: 'Sales History',
    receipts: 'Payment Receipts',
    receiptDetail: 'Receipt Detail',
    statements: 'Statements',
    statementDetail: 'Statement Detail',
    notifications: 'Notifications',
    accountSettings: 'Account Settings',
    settings: 'Settings',
  };

  const descriptions = {
    login: 'Sign in with your account number and password.',
    dashboard: 'Account standing, purchases, payments, and recent activity.',
    profile: 'Your customer record and account status.',
    accountDetails: 'View and update your account information.',
    purchases: 'Invoices, products, and payment status.',
    purchaseDetail: 'Products, quantities, and amounts on this invoice.',
    balances: 'Unpaid, partially paid, and overdue invoices.',
    purchaseRequests: 'Refer or request help from your sales agent and track request status.',
    paymentSchedule: 'Monthly installment amounts, due dates, and settlement status.',
    paymentHistory: 'Payments, the invoices they covered, and receipts.',
    salesHistory: 'Products and invoices from your previous purchases.',
    receipts: 'Digital receipts for confirmed payments.',
    statements: 'Monthly account statements and summaries.',
    notifications: 'Payment, invoice, due date, and account updates.',
    accountSettings: 'Password, contact details, notifications, and sign out.',
    settings: 'Accessibility, appearance, and notification preferences for this device.',
  };

  return {
    pageType: match.pageType,
    params: match.params,
    breadcrumbs: buildCustomerBreadcrumbs(match.pageType, match.params),
    title: titles[match.pageType] ?? 'Customer Portal',
    description: descriptions[match.pageType],
    badge: 'Customer portal',
  };
}

export function isCustomerNavActive(fullPath, navTo) {
  const pathname = fullPath.split('?')[0];
  if (navTo === '/customer/dashboard') {
    return pathname === '/customer/dashboard' || pathname === '/customer/home';
  }
  if (navTo === '/customer/my-profile') {
    return pathname === '/customer/my-profile' || pathname === '/customer/profile';
  }
  if (navTo === '/customer/account-details') {
    return pathname === '/customer/account-details';
  }
  if (navTo === '/customer/purchases') {
    return pathname.startsWith('/customer/purchases');
  }
  if (navTo === '/customer/purchase-requests') {
    return pathname.startsWith('/customer/purchase-requests');
  }
  if (navTo === '/customer/payment-history') {
    return pathname === '/customer/payment-history' || pathname.startsWith('/customer/receipts');
  }
  if (navTo === '/customer/account-settings') {
    return pathname === '/customer/account-settings';
  }
  if (navTo === '/customer/settings') {
    return pathname === '/customer/settings';
  }
  if (navTo === '/customer/receipts') {
    return pathname.startsWith('/customer/receipts');
  }
  if (navTo === '/customer/statements') {
    return pathname.startsWith('/customer/statements');
  }
  if (navTo === '/customer/payment-schedule') {
    return pathname.startsWith('/customer/payment-schedule');
  }
  if (navTo === '/customer/sales-history') {
    return pathname.startsWith('/customer/sales-history');
  }
  return pathname === navTo;
}

export function isCustomerAuthPath(pathname) {
  return pathname === '/customer/login';
}