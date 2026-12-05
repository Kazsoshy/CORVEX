import { useEffect, useState } from 'react';
import { fetchAccounts, fetchAccountById, flagCustomerForCreditReview } from '../../api/collectorService';
import { getCurrentUser, getUserAssignedLocation } from '../../api/authService.js';
import {
  formatCustomerDisplayId,
  formatCustomerFullName,
} from '../../utils/customerDisplay';
import { openExternalNavigation } from '../../utils/mapsNavigation';
import { formatCurrency } from '../../utils/formatters.js';
import { useServerPagination, DEFAULT_PAGE_SIZE } from '../../hooks/usePagination';
import { EmptyState } from '../shared/EmptyState';
import { LoadingState } from '../shared/LoadingState';
import { Pagination } from '../shared/Pagination';
import { StatusBadge } from '../StatusBadge';
import { NavIcon } from '../../navIcons';
import {
  CustomerDetailShell,
  OverviewPanel,
  MoneyPanel,
  ActivityPanel,
  LocationPanel,
  customerDetailPath,
} from '../shared/customerDetail';
import { CUSTOMER_DETAIL_ROLES } from '../../utils/customerDetailModel.js';

function money(value) {
  return Math.round(Number(value || 0) * 100) / 100;
}

function hasValidCoords(customer) {
  const lat = Number(customer?.latitude);
  const lng = Number(customer?.longitude);
  return Number.isFinite(lat) && Number.isFinite(lng);
}

function truncateText(value, max = 48) {
  const text = String(value || '').trim();
  if (!text) return '—';
  if (text.length <= max) return text;
  return `${text.slice(0, max - 1)}…`;
}

function areaOrAddress(customer) {
  const city = String(customer?.address_city || '').trim();
  const barangay = String(customer?.address_barangay || '').trim();
  const address = String(customer?.address || '').trim();
  if (barangay && city) return `${barangay}, ${city}`;
  if (city) return city;
  return address || '—';
}

function daysOverdueValue(customer) {
  if (Number.isFinite(Number(customer?.daysOverdue))) return Number(customer.daysOverdue);
  const outstanding = money(customer?.activity?.outstanding_balance ?? customer?.outstandingBalance ?? 0);
  const earliest = customer?.earliestDueDate;
  if (outstanding <= 0 || !earliest) return 0;
  const manilaToday = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(new Date());
  const asOf = new Date(`${manilaToday}T12:00:00`);
  const due = new Date(earliest);
  return Math.max(0, Math.floor((asOf - due) / 86400000));
}

function handleCustomerNavigate(customer, showToast) {
  if (!hasValidCoords(customer) && !String(customer?.address || '').trim()) {
    showToast?.('No location pin or address is set for navigation.', 'error');
    return;
  }
  const ok = openExternalNavigation({
    latitude: hasValidCoords(customer) ? customer.latitude : undefined,
    longitude: hasValidCoords(customer) ? customer.longitude : undefined,
    address: customer.address,
  });
  if (!ok) showToast?.('Add an address or map pin to navigate.', 'error');
}

export function AccountsPage({ navigate, showToast }) {
  const currentUser = getCurrentUser();
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('Active');
  const [standingFilter, setStandingFilter] = useState('All Standing');
  const [loading, setLoading] = useState(true);
  const [customersData, setCustomersData] = useState([]);
  const [totalRecords, setTotalRecords] = useState(0);
  const filterResetKey = `${search}|${statusFilter}|${standingFilter}`;
  const pagination = useServerPagination({
    totalRecords,
    pageSize: DEFAULT_PAGE_SIZE,
    resetKey: filterResetKey,
  });

  useEffect(() => {
    let active = true;
    async function load() {
      setLoading(true);
      const params = {
        page: pagination.currentPage,
        limit: DEFAULT_PAGE_SIZE,
      };
      if (search.trim()) params.search = search.trim();
      if (statusFilter === 'Active') params.status = 'Active';
      else if (statusFilter === 'Inactive') params.status = 'Inactive';
      if (standingFilter === 'Assigned Today') params.standing = 'assigned_today';
      else if (standingFilter === 'Overdue') params.standing = 'overdue';
      else if (standingFilter === 'With Balance') params.standing = 'with_balance';

      const res = await fetchAccounts(params);
      if (!active) return;
      if (res.success) {
        setCustomersData(res.data || []);
        setTotalRecords(Number(res.pagination?.total) || (res.data || []).length);
      } else {
        setCustomersData([]);
        setTotalRecords(0);
        showToast?.(res.message || 'Failed to load customers.', 'error');
      }
      setLoading(false);
    }
    load();
    return () => { active = false; };
  }, [pagination.currentPage, search, statusFilter, standingFilter, showToast]);

  const clearFilters = () => {
    setSearch('');
    setStatusFilter('Active');
    setStandingFilter('All Standing');
  };

  if (loading) return <LoadingState message="Loading customers..." />;

  return (
    <div className="page">
      <section className="panel content-panel relative overflow-hidden">
        <div className="list-section-header">
          <h3>Customers <span className="text-ink/70">({totalRecords})</span></h3>
          <p className="muted" style={{ margin: '4px 0 0' }}>
            Accounts assigned to your branch in {getUserAssignedLocation(currentUser)} — check balance and standing before visiting or logging a collection.
          </p>
        </div>
        <div className="list-section-toolbar">
          <div className="list-section-controls">
            <input
              className="filter-input search"
              type="search"
              placeholder="Search name, phone, code, or address"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <select
              className="filter-select"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              aria-label="Customer account status"
            >
              {['Active', 'Inactive', 'All'].map((option) => (
                <option key={option} value={option}>{option === 'All' ? 'All Customers' : option}</option>
              ))}
            </select>
            <select
              className="filter-select"
              value={standingFilter}
              onChange={(e) => setStandingFilter(e.target.value)}
              aria-label="Collection standing"
            >
              {['All Standing', 'Assigned Today', 'Overdue', 'With Balance'].map((option) => (
                <option key={option} value={option}>{option}</option>
              ))}
            </select>
          </div>
        </div>

        {totalRecords ? (
          <>
            <div className="corvex-table-wrapper">
              <table className="corvex-table">
                <thead>
                  <tr>
                    <th>Customer</th>
                    <th>Phone</th>
                    <th>Area / Address</th>
                    <th>Outstanding</th>
                    <th>Days Overdue</th>
                    <th>Status</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {customersData.map((customer) => {
                    const code = formatCustomerDisplayId(customer);
                    const canNavigate = hasValidCoords(customer) || Boolean(String(customer.address || '').trim());
                    const detailPath = `/collector/customers/${customer.customer_id || customer.id}?from=accounts`;
                    return (
                      <tr
                        key={customer.customer_id || customer.id}
                        className="clickable-row"
                        onClick={() => navigate(detailPath)}
                      >
                        <td>
                          <strong>{formatCustomerFullName(customer) !== '—' ? formatCustomerFullName(customer) : customer.customerName}</strong>
                          {code !== '—' ? (
                            <div className="muted" style={{ fontSize: '0.78rem' }}>{code}</div>
                          ) : null}
                        </td>
                        <td>{customer.contact_phone || customer.phone || '—'}</td>
                        <td title={areaOrAddress(customer)}>{truncateText(areaOrAddress(customer), 56)}</td>
                        <td>{formatCurrency(customer.outstandingBalance ?? customer.activity?.outstanding_balance ?? 0)}</td>
                        <td>{daysOverdueValue(customer)}</td>
                        <td><StatusBadge status={customer.status || 'Active'} /></td>
                        <td className="table-actions" onClick={(e) => e.stopPropagation()}>
                          <button
                            className="icon-action-button"
                            type="button"
                            title="View"
                            onClick={() => navigate(detailPath)}
                          >
                            <NavIcon name="view" />
                          </button>
                          {canNavigate ? (
                            <button
                              className="icon-action-button"
                              type="button"
                              title="Navigate"
                              onClick={() => handleCustomerNavigate(customer, showToast)}
                            >
                              <NavIcon name="map" />
                            </button>
                          ) : null}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <Pagination {...pagination} />
          </>
        ) : (
          <EmptyState
            title="No customers found"
            description="Adjust your search or filters."
            actionLabel="Clear filters"
            onAction={clearFilters}
          />
        )}
      </section>
    </div>
  );
}

export function AccountDetailPage({
  accountId,
  parentContext,
  navigate,
  showToast,
}) {
  const [customer, setCustomer] = useState(null);
  const [loading, setLoading] = useState(true);
  const [flagReason, setFlagReason] = useState('');
  const [flagNote, setFlagNote] = useState('');
  const [flagging, setFlagging] = useState(false);
  const isFromRoute = parentContext === 'route';

  useEffect(() => {
    async function load() {
      setLoading(true);
      const res = await fetchAccountById(accountId);
      if (res.success && res.data) setCustomer(res.data);
      else setCustomer(null);
      setLoading(false);
    }
    load();
  }, [accountId]);

  const onRouteToday = Boolean(customer?.todayVisit);
  const canCollect = isFromRoute && onRouteToday;
  const backTo = isFromRoute ? '/collector/route' : '/collector/accounts';
  const backLabel = isFromRoute ? 'Back to Route' : 'Back to Customers';

  if (loading) return <LoadingState message="Loading customer details..." />;
  if (!customer) {
    return (
      <EmptyState
        title="Customer not found"
        actionLabel={backLabel}
        onAction={() => navigate(backTo)}
      />
    );
  }

  const outstanding = money(customer.activity?.outstanding_balance ?? customer.outstandingBalance ?? 0);
  const customerId = customer.customer_id || customer.id;
  const detailPath = (opts = {}) => customerDetailPath(
    CUSTOMER_DETAIL_ROLES.collector,
    customerId,
    { from: parentContext, ...opts }
  );

  const flagContent = (
    <div className="customer-detail-flag">
      <div>
        <h3 className="customer-detail-section__title">Flag for credit review</h3>
        <p className="muted" style={{ margin: 0 }}>
          Field observation only — does not create a formal CI or change the credit limit.
        </p>
      </div>
      <div className="form-group">
        <label htmlFor="ci-flag-reason">Reason</label>
        <select
          id="ci-flag-reason"
          className="filter-select"
          value={flagReason}
          onChange={(e) => setFlagReason(e.target.value)}
        >
          <option value="">Select reason</option>
          <option value="Customer frequently requests additional credit">Customer frequently requests additional credit</option>
          <option value="Customer has payment difficulties">Customer has payment difficulties</option>
          <option value="Customer reports a change in employment">Customer reports a change in employment</option>
          <option value="Customer requests a higher credit limit">Customer requests a higher credit limit</option>
          <option value="Possible account-risk concern">Possible account-risk concern</option>
        </select>
      </div>
      <div className="form-group">
        <label htmlFor="ci-flag-note">Supporting note</label>
        <textarea
          id="ci-flag-note"
          className="filter-input"
          rows={3}
          value={flagNote}
          onChange={(e) => setFlagNote(e.target.value)}
          placeholder="Optional field observation"
        />
      </div>
      <div>
        <button
          className="button secondary"
          type="button"
          style={{ minHeight: 44 }}
          disabled={flagging || !flagReason}
          onClick={async () => {
            setFlagging(true);
            const res = await flagCustomerForCreditReview({
              customer_id: customerId,
              reason: flagReason,
              observation: flagNote || null,
              note: flagNote || null,
            });
            setFlagging(false);
            if (!res.success) {
              showToast?.(res.message || 'Failed to flag customer.', 'error');
              return;
            }
            showToast?.(res.message || 'Customer flagged for credit review.', 'success');
            setFlagReason('');
            setFlagNote('');
          }}
        >
          {flagging ? 'Submitting…' : 'Submit Flag'}
        </button>
      </div>
    </div>
  );

  const routeBanner = !isFromRoute && onRouteToday ? (
    <div className="flex flex-wrap items-center justify-between gap-2" style={{ marginBottom: 12 }}>
      <div>
        <strong>On Today&apos;s Route</strong>
        <p className="muted" style={{ margin: '4px 0 0' }}>
          Directory view is read-only for collect actions. Open the stop from Today&apos;s Route to log.
        </p>
      </div>
      <button
        className="button"
        type="button"
        style={{ minHeight: 44 }}
        onClick={() => navigate(detailPath({ from: 'route' }))}
      >
        Open Stop
      </button>
    </div>
  ) : null;

  const primaryActions = [
    {
      key: 'navigate',
      label: 'Navigate',
      variant: 'secondary',
      disabled: !(hasValidCoords(customer) || Boolean(String(customer.address || '').trim())),
      onClick: () => handleCustomerNavigate(customer, showToast),
    },
    canCollect
      ? {
        key: 'collect',
        label: outstanding > 0 ? 'Log Collection' : 'No Balance',
        disabled: outstanding <= 0,
        onClick: () => navigate(`/collector/collection-log/${customerId}?from=route`),
      }
      : null,
  ].filter(Boolean);

  return (
    <CustomerDetailShell
      role={CUSTOMER_DETAIL_ROLES.collector}
      customer={customer}
      backLabel={backLabel}
      onBack={() => navigate(backTo)}
      primaryActions={primaryActions}
      banner={routeBanner}
      footerExtra={canCollect ? (
        <button
          className="button ghost"
          type="button"
          style={{ minHeight: 44 }}
          onClick={() => navigate(
            `/collector/field-reports?customer=${customerId}${
              customer.todayVisit?.visit_id ? `&visitId=${customer.todayVisit.visit_id}` : ''
            }&from=route`
          )}
        >
            Report an incident
        </button>
      ) : null}
      overview={(
        <OverviewPanel
          role={CUSTOMER_DETAIL_ROLES.collector}
          customer={customer}
          todayVisit={canCollect ? customer.todayVisit : null}
          flagContent={flagContent}
        />
      )}
      money={<MoneyPanel role={CUSTOMER_DETAIL_ROLES.collector} customer={customer} />}
      activity={<ActivityPanel role={CUSTOMER_DETAIL_ROLES.collector} customer={customer} />}
      location={(
        <LocationPanel
          role={CUSTOMER_DETAIL_ROLES.collector}
          customer={customer}
          onNavigate={() => handleCustomerNavigate(customer, showToast)}
        />
      )}
    />
  );
}
