import { useEffect, useState } from 'react';
import {
  buildNotPresentProofStop,
  ensureLongOverdueNotPresentVisit,
  fetchAccounts,
  fetchAccountById,
  flagCustomerForCreditReview,
} from '../../api/collectorService';
import { VisitOutcomeDrawer } from './VisitOutcomeDrawer';
import { getCurrentUser, getUserAssignedLocation } from '../../api/authService.js';
import {
  formatCustomerDisplayId,
  formatCustomerFullName,
} from '../../utils/customerDisplay';
import { openExternalNavigation } from '../../utils/mapsNavigation';
import { LONG_OVERDUE_DAYS } from '../../utils/customerStanding.js';
import { formatCurrency, formatDisplayDate } from '../../utils/formatters.js';
import { useServerPagination, DEFAULT_PAGE_SIZE } from '../../hooks/usePagination';
import { EmptyState } from '../shared/EmptyState';
import { LoadingState } from '../shared/LoadingState';
import { CustomerListShell } from '../shared/CustomerListShell';
import { RowActionMenu } from '../shared/RowActionMenu';
import { StatusBadge } from '../StatusBadge';
import {
  CustomerDetailShell,
  OverviewPanel,
  MoneyPanel,
  ActivityPanel,
  LocationPanel,
} from '../shared/customerDetail';
import {
  CUSTOMER_DETAIL_ROLES,
  customerDaysOverdue,
  customerDeadlineDate,
  overdueTone,
} from '../../utils/customerDetailModel.js';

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
  const [standingFilter, setStandingFilter] = useState('Assigned Today');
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
      else if (standingFilter === 'Long Overdue') params.standing = 'long_overdue';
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
    setStandingFilter('Assigned Today');
  };

  return (
    <CustomerListShell
      title="Customers"
      count={totalRecords}
      loading={loading}
      loadingMessage="Loading customers..."
      hasRows={totalRecords > 0}
      pagination={pagination}
      emptyTitle="No customers found"
      emptyDescription="Adjust your search or filters."
      onEmptyAction={clearFilters}
      filters={(
        <>
          <input
            className="filter-input search"
            type="search"
            placeholder="Search name, phone, code, or address"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="Search customers"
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
            {['All Standing', 'Assigned Today', 'Overdue', 'Long Overdue', 'With Balance'].map((option) => (
              <option key={option} value={option}>{option}</option>
            ))}
          </select>
        </>
      )}
      tableHead={(
        <tr>
          <th>Customer</th>
          <th>Phone</th>
          <th>Area / Address</th>
          <th>Outstanding</th>
          <th>Deadline Date</th>
          <th>Standing</th>
          <th>Actions</th>
        </tr>
      )}
    >
      {customersData.map((customer) => {
        const code = formatCustomerDisplayId(customer);
        const canNavigate = hasValidCoords(customer) || Boolean(String(customer.address || '').trim());
        const detailPath = `/collector/customers/${customer.customer_id || customer.id}?from=accounts`;
        const displayName = formatCustomerFullName(customer) !== '—'
          ? formatCustomerFullName(customer)
          : customer.customerName;
        const deadline = customerDeadlineDate(customer);
        const days = customerDaysOverdue(customer);
        const tone = overdueTone(days);
        const standing = customer.paymentStanding
          || customer.delinquencyStatus
          || (money(customer.outstandingBalance ?? customer.activity?.outstanding_balance ?? 0) <= 0
            ? 'Current'
            : (days > 0 ? 'Overdue' : 'Has Balance'));
        return (
          <tr
            key={customer.customer_id || customer.id}
            className="clickable-row"
            onClick={() => navigate(detailPath)}
          >
            <td>
              <strong>{displayName}</strong>
              {code !== '—' ? (
                <div className="muted" style={{ fontSize: '0.78rem' }}>{code}</div>
              ) : null}
            </td>
            <td>{customer.contact_phone || customer.phone || '—'}</td>
            <td title={areaOrAddress(customer)}>{truncateText(areaOrAddress(customer), 56)}</td>
            <td>{formatCurrency(customer.outstandingBalance ?? customer.activity?.outstanding_balance ?? 0)}</td>
            <td>
              {deadline ? formatDisplayDate(deadline) : '—'}
              {days > 0 ? (
                <div className="muted" style={{ fontSize: '0.75rem', color: tone.color }}>
                  {tone.label}
                </div>
              ) : null}
            </td>
            <td><StatusBadge status={standing} /></td>
            <td className="table-actions" onClick={(e) => e.stopPropagation()}>
              <RowActionMenu
                label={`Actions for ${displayName}`}
                items={[
                  {
                    key: 'view',
                    label: 'View Details',
                    onSelect: () => navigate(detailPath),
                  },
                  canNavigate ? {
                    key: 'navigate',
                    label: 'Navigate',
                    onSelect: () => handleCustomerNavigate(customer, showToast),
                  } : null,
                ]}
              />
            </td>
          </tr>
        );
      })}
    </CustomerListShell>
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
  const [proofBusy, setProofBusy] = useState(false);
  const [proofStop, setProofStop] = useState(null);
  const isFromRoute = parentContext === 'route';

  async function loadCustomer() {
    setLoading(true);
    const res = await fetchAccountById(accountId);
    if (res.success && res.data) setCustomer(res.data);
    else setCustomer(null);
    setLoading(false);
  }

  useEffect(() => {
    let active = true;
    async function load() {
      setLoading(true);
      const res = await fetchAccountById(accountId);
      if (!active) return;
      if (res.success && res.data) setCustomer(res.data);
      else setCustomer(null);
      setLoading(false);
    }
    load();
    return () => { active = false; };
  }, [accountId]);

  const todayVisit = customer?.todayVisit || null;
  const onRouteToday = Boolean(todayVisit);
  const visitClosed = String(todayVisit?.status || '') === 'Completed';
  const canCollect = isFromRoute && onRouteToday && !visitClosed;
  const closedOutcome = String(todayVisit?.visit_outcome || todayVisit?.visitOutcome || '').trim()
    || 'Completed';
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

  const daysOverdue = customerDaysOverdue(customer);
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
    daysOverdue >= LONG_OVERDUE_DAYS && !visitClosed
      ? {
        key: 'na-proof',
        label: proofBusy ? 'Opening…' : 'Not-present proof',
        variant: 'secondary',
        disabled: proofBusy,
        onClick: async () => {
          if (proofBusy) return;
          setProofBusy(true);
          let visitId = todayVisit?.visit_id || null;
          if (!visitId) {
            const result = await ensureLongOverdueNotPresentVisit(customerId);
            if (!result.success) {
              setProofBusy(false);
              showToast?.(result.message || 'Could not open not-present proof.', 'error');
              return;
            }
            visitId = result.data?.visit_id || null;
          }
          setProofBusy(false);
          if (!visitId) {
            showToast?.('Could not open a visit for not-present proof.', 'error');
            return;
          }
          setProofStop(buildNotPresentProofStop({ account: customer, visitId }));
        },
      }
      : null,
  ].filter(Boolean);

  const closedBanner = isFromRoute && visitClosed ? (
    <div
      role="status"
      style={{
        marginBottom: 12,
        padding: '12px 14px',
        borderRadius: 8,
        border: '1px solid var(--success)',
        background: 'var(--green-soft)',
        fontWeight: 600,
      }}
    >
      Stop closed · {closedOutcome}
      <div className="muted" style={{ marginTop: 4, fontWeight: 400, fontSize: '0.85rem' }}>
        Collect / Log Collection / No Payment are hidden for this stop. Open Visit Outcomes to review the record.
      </div>
    </div>
  ) : null;

  return (
    <>
    <CustomerDetailShell
      role={CUSTOMER_DETAIL_ROLES.collector}
      customer={customer}
      backLabel={backLabel}
      onBack={() => navigate(backTo)}
      primaryActions={primaryActions}
      banner={closedBanner}
      footerExtra={canCollect ? (
        <button
          className="button ghost"
          type="button"
          style={{ minHeight: 44 }}
          onClick={() => navigate(
            `/collector/field-reports?customer=${customerId}${
              todayVisit?.visit_id ? `&visitId=${todayVisit.visit_id}` : ''
            }&from=route`
          )}
        >
            Report an incident
        </button>
      ) : (isFromRoute && visitClosed ? (
        <button
          className="button ghost"
          type="button"
          style={{ minHeight: 44 }}
          onClick={() => navigate(
            todayVisit?.visit_id
              ? `/collector/field-reports/visit/${todayVisit.visit_id}`
              : '/collector/field-reports'
          )}
        >
          View visit outcome
        </button>
      ) : null)}
      overview={(
        <OverviewPanel
          role={CUSTOMER_DETAIL_ROLES.collector}
          customer={customer}
          todayVisit={isFromRoute ? todayVisit : null}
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
      {proofStop ? (
        <VisitOutcomeDrawer
          stop={proofStop}
          lockOutcome="not_available"
          initialCard="not_available"
          showToast={showToast}
          onClose={() => setProofStop(null)}
          onSaved={async ({ reportId, visitId } = {}) => {
            setProofStop(null);
            await loadCustomer();
            if (reportId) navigate(`/collector/field-reports/${reportId}`);
            else if (visitId) navigate(`/collector/field-reports/visit/${visitId}`);
          }}
        />
      ) : null}
    </>
  );
}
