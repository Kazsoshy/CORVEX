const menu = [
  { label: 'Dashboard', to: '/customer/dashboard' },
  { label: 'My Purchases', to: '/customer/purchases' },
  { label: 'Outstanding Balances', to: '/customer/balances' },
  { label: 'Account Details', to: '/customer/account-details' },
  { label: 'Sales Agent Referral', to: '/customer/purchase-requests' },
  { label: 'Payment Schedule', to: '/customer/payment-schedule' },
  { label: 'Payment History', to: '/customer/payment-history' },
  { label: 'Sales History', to: '/customer/sales-history' },
  { label: 'Digital Receipts', to: '/customer/receipts' },
  { label: 'Statements', to: '/customer/statements' },
  { label: 'Notifications', to: '/customer/notifications' },
];

const accountMenu = [
  { label: 'My Profile', to: '/customer/my-profile' },
  { label: 'Account Settings', to: '/customer/account-settings' },
  { label: 'Settings', to: '/customer/settings' },
  { label: 'Profile', to: '/customer/profile' },
];

export const customerRole = {
  key: 'customer',
  label: 'Customer',
  homePath: '/customer',
  entryPath: '/customer/dashboard',
  loginPath: '/customer/login',
  accent: 'Balances, purchases, and payments',
  navSections: [
    { title: 'Home', items: menu },
    { title: 'Account', items: accountMenu },
  ],
  navPages: [...menu, ...accountMenu],
  routes: {},
};