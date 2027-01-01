import { CUSTOMER_DETAIL_ROLES } from '../../../utils/customerDetailModel.js';

export const CUSTOMER_DETAIL_TAB_IDS = Object.freeze([
  'overview',
  'money',
  'activity',
  'location',
  'staffing',
]);

const TAB_META = {
  overview: { id: 'overview', label: 'Overview' },
  money: { id: 'money', label: 'Money' },
  activity: { id: 'activity', label: 'Activity' },
  location: { id: 'location', label: 'Location' },
  staffing: { id: 'staffing', label: 'Staffing' },
};

/** Tabs visible for each role (Staffing is BM-only; collector labels are field-oriented). */
export function tabsForRole(role) {
  if (role === CUSTOMER_DETAIL_ROLES.customer) {
    return [
      TAB_META.overview,
      { id: 'money', label: 'Payments' },
      { id: 'activity', label: 'Standing' },
      TAB_META.location,
    ];
  }
  if (role === CUSTOMER_DETAIL_ROLES.collector) {
    return [
      { id: 'overview', label: 'Overview' },
      { id: 'money', label: 'Account' },
      { id: 'activity', label: 'History' },
      { id: 'location', label: 'Location' },
    ];
  }
  const base = [
    TAB_META.overview,
    TAB_META.money,
    TAB_META.activity,
    TAB_META.location,
  ];
  if (role === CUSTOMER_DETAIL_ROLES.branch_manager) {
    return [...base, TAB_META.staffing];
  }
  return base;
}

export function normalizeCustomerDetailTab(raw, role) {
  const allowed = new Set(tabsForRole(role).map((t) => t.id));
  const value = String(raw || '').trim().toLowerCase();
  if (allowed.has(value)) return value;
  return 'overview';
}

export function customerDetailPath(role, customerId, { tab, from, extra } = {}) {
  const id = encodeURIComponent(String(customerId));
  const base = {
    [CUSTOMER_DETAIL_ROLES.collector]: `/collector/customers/${id}`,
    [CUSTOMER_DETAIL_ROLES.sales]: `/sales/customers/${id}`,
    [CUSTOMER_DETAIL_ROLES.branch_manager]: `/branch-manager/customers/${id}`,
    [CUSTOMER_DETAIL_ROLES.operating_manager]: `/operating-manager/customers/${id}`,
  }[role] || `/customers/${id}`;

  const params = new URLSearchParams();
  if (tab && tab !== 'overview') params.set('tab', tab);
  if (from) params.set('from', from);
  if (extra && typeof extra === 'object') {
    Object.entries(extra).forEach(([key, val]) => {
      if (val != null && val !== '') params.set(key, String(val));
    });
  }
  const qs = params.toString();
  return qs ? `${base}?${qs}` : base;
}
