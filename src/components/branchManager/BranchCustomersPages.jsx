import { useEffect, useMemo, useState } from 'react';
import {
  fetchCustomers,
  fetchCustomerById,
  updateCustomer,
  decideCustomerIdentityReview,
} from '../../api/salesService.js';
import { fetchTerritories } from '../../api/territoriesService.js';
import { getBranchStaff } from '../../api/branchManagerService.js';
import { EmptyState } from '../shared/EmptyState';
import { LoadingState } from '../shared/LoadingState';
import { Pagination } from '../shared/Pagination';
import { DetailRowsTable } from '../shared/DetailRowsTable';
import { RowActionMenu } from '../shared/RowActionMenu';
import { StatusBadge } from '../StatusBadge';
import { NavIcon } from '../../navIcons';
import LeafletMap from '../common/LeafletMap';
import { useServerPagination, DEFAULT_PAGE_SIZE } from '../../hooks/usePagination';
import { formatCurrency, formatDisplayDate } from '../../utils/formatters.js';
import {
  formatCustomerDisplayId,
  formatCustomerFullName,
  formatContactPersonName,
  formatSecondaryContactName,
} from '../../utils/customerDisplay';
import { paymentStanding } from '../../utils/customerStanding.js';

function staffDisplayName(user) {
  return [user?.first_name, user?.last_name].filter(Boolean).join(' ')
    || user?.email
    || (user?.id != null ? `#${user.id}` : '—');
}

function money(value) {
  return Math.round(Number(value || 0) * 100) / 100;
}

function hasValidCoords(customer) {
  const lat = Number(customer?.latitude);
  const lng = Number(customer?.longitude);
  return Number.isFinite(lat) && Number.isFinite(lng) && !(lat === 0 && lng === 0);
}

function customerCreditLimit(customer) {
  return money(
    customer?.creditInfo?.credit_limit
    ?? customer?.creditLimit
    ?? customer?.approved_credit_limit
    ?? 0
  );
}

/** Same Cash vs Installment rule as Sales Customers list. */
function accountEligibilityLabel(customer) {
  if (customerCreditLimit(customer) > 0) return 'Installment / Credit';
  return 'Cash / Spot Cash';
}

function daysOverdueOf(customer) {
  if (paymentStanding(customer) !== 'Overdue') return 0;
  const explicit = Number(customer?.daysOverdue);
  if (Number.isFinite(explicit) && explicit > 0) return explicit;
  const due = customer?.earliestDueDate;
  if (!due) return 0;
  const manilaToday = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(new Date());
  const diff = Math.floor(
    (new Date(`${manilaToday}T12:00:00`) - new Date(`${due}T12:00:00`)) / 86400000
  );
  return Math.max(0, diff);
}

function isTerritoryExceptionHold(customer) {
  if (String(customer?.status || '') !== 'Pending Identity Review') return false;
  const profile = customer?.registration_profile_json || {};
  return String(profile.hold_reason || '') === 'territory_exception'
    || Boolean(profile.territory_outside_review)
    || Boolean(customer?.territory_override_note);
}

function standingToApiFilter(value) {
  if (value === 'Current') return 'current';
  if (value === 'Has Balance') return 'has_balance';
  if (value === 'Overdue') return 'overdue';
  return undefined;
}

function buildReturnQuery({ search, statusFilter, paymentFilter, territoryFilter, agentFilter, page }) {
  const params = new URLSearchParams();
  if (search) params.set('q', search);
  if (statusFilter && statusFilter !== 'All') params.set('status', statusFilter);
  if (paymentFilter && paymentFilter !== 'All') params.set('standing', paymentFilter);
  if (territoryFilter && territoryFilter !== 'All') params.set('territory', territoryFilter);
  if (agentFilter) params.set('agent', agentFilter);
  if (page && page > 1) params.set('page', String(page));
  const qs = params.toString();
  return qs ? `?${qs}` : '';
}

export function BranchCustomersPage({ navigate, opsBase, showToast }) {
  const initial = typeof window !== 'undefined'
    ? new URLSearchParams(window.location.search)
    : new URLSearchParams();

  const [search, setSearch] = useState(initial.get('q') || '');
  const [statusFilter, setStatusFilter] = useState(initial.get('status') || 'All');
  const [paymentFilter, setPaymentFilter] = useState(initial.get('standing') || 'All');
  const [territoryFilter, setTerritoryFilter] = useState(initial.get('territory') || 'All');
  const [agentFilter, setAgentFilter] = useState(initial.get('agent') || '');
  const [agentLabel, setAgentLabel] = useState('');
  const [territories, setTerritories] = useState([]);
  const [customers, setCustomers] = useState([]);
  const [totalRecords, setTotalRecords] = useState(0);
  const [loading, setLoading] = useState(true);

  const filterResetKey = `${search}|${statusFilter}|${paymentFilter}|${territoryFilter}|${agentFilter}`;
  const pagination = useServerPagination({
    totalRecords,
    pageSize: DEFAULT_PAGE_SIZE,
    resetKey: filterResetKey,
  });

  useEffect(() => {
    let cancelled = false;
    fetchTerritories({ status: 'all' }).then((result) => {
      if (cancelled) return;
      if (result?.success) setTerritories(result.data || []);
    }).catch(() => {
      if (!cancelled) setTerritories([]);
    });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    let active = true;
    async function load() {
      setLoading(true);
      const params = {
        page: pagination.currentPage,
        limit: DEFAULT_PAGE_SIZE,
      };
      if (search.trim()) params.search = search.trim();
      if (
        statusFilter === 'Active'
        || statusFilter === 'Inactive'
        || statusFilter === 'Pending Identity Review'
      ) {
        params.status = statusFilter;
      }
      const standing = standingToApiFilter(paymentFilter);
      if (standing) params.standing = standing;
      if (territoryFilter === 'none') params.territory_id = 'none';
      else if (territoryFilter !== 'All') params.territory_id = territoryFilter;
      if (agentFilter) params.agent = agentFilter;

      const res = await fetchCustomers(params);
      if (!active) return;
      if (res.success) {
        setCustomers(res.data || []);
        setTotalRecords(Number(res.pagination?.total) || 0);
        if (agentFilter) {
          const named = (res.data || []).find((c) => c.assigned_sales_agent_name)?.assigned_sales_agent_name;
          if (named) setAgentLabel(named);
        } else {
          setAgentLabel('');
        }
      } else {
        setCustomers([]);
        setTotalRecords(0);
        showToast?.(res.message || 'Failed to load customers.', 'error');
      }
      setLoading(false);
    }
    load();
    return () => { active = false; };
  }, [pagination.currentPage, search, statusFilter, paymentFilter, territoryFilter, agentFilter, showToast]);

  const returnQuery = buildReturnQuery({
    search,
    statusFilter,
    paymentFilter,
    territoryFilter,
    agentFilter,
    page: pagination.currentPage,
  });

  if (loading && !customers.length) {
    return <LoadingState message="Loading branch customers..." />;
  }

  return (
    <div className="page">
      <section className="panel content-panel relative overflow-hidden">
        <div className="list-section-header">
          <div>
            <h3>Customers</h3>
            <p className="muted" style={{ marginTop: 4, marginBottom: 0 }}>
              Monitor and supervise customer accounts across your assigned branch.
              {agentFilter
                ? ` Showing permanent book for Sales Agent${agentLabel ? ` ${agentLabel}` : ''} (#${agentFilter}).`
                : ''}
            </p>
          </div>
          {agentFilter ? (
            <button
              className="button secondary"
              type="button"
              onClick={() => {
                setAgentFilter('');
                setAgentLabel('');
                navigate(`${opsBase}/customers`);
              }}
            >
              Clear Sales Agent filter
            </button>
          ) : null}
        </div>

        <div className="list-section-toolbar suppliers-toolbar audit-logs-toolbar">
          <div className="list-section-controls audit-logs-filters">
            <input
              className="filter-input search"
              type="search"
              placeholder="Search name, code, phone, or address"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              aria-label="Search customers"
            />
            <select
              className="filter-select"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              aria-label="Filter by status"
            >
              {['All', 'Active', 'Inactive', 'Pending Identity Review', 'Rejected'].map((s) => (
                <option key={s} value={s}>
                  {s === 'All' ? 'All Statuses' : (s === 'Rejected' ? 'Rejected (declined)' : s)}
                </option>
              ))}
            </select>
            <select
              className="filter-select"
              value={paymentFilter}
              onChange={(e) => setPaymentFilter(e.target.value)}
              aria-label="Filter by payment standing"
            >
              {['All', 'Current', 'Has Balance', 'Overdue'].map((s) => (
                <option key={s} value={s}>
                  {s === 'All' ? 'All Standing' : s === 'Has Balance' ? 'With Balance' : s}
                </option>
              ))}
            </select>
            <select
              className="filter-select"
              value={territoryFilter}
              onChange={(e) => setTerritoryFilter(e.target.value)}
              aria-label="Filter by territory"
            >
              <option value="All">All Territories</option>
              <option value="none">No Territory</option>
              {territories.map((t) => (
                <option key={t.territory_id} value={t.territory_id}>{t.territory_name}</option>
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
                    <th>Eligibility</th>
                    <th>Outstanding</th>
                    <th>Standing</th>
                    <th>Status</th>
                    <th>Sales Agent</th>
                    <th>Collector</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {customers.map((customer) => {
                    const standing = paymentStanding(customer);
                    const code = formatCustomerDisplayId(customer);
                    const detailPath = `${opsBase}/customers/${customer.customer_id}${returnQuery}`;
                    return (
                      <tr
                        key={customer.customer_id}
                        className="clickable-row"
                        onClick={() => navigate(detailPath)}
                      >
                        <td>
                          <strong>{formatCustomerFullName(customer)}</strong>
                          {code !== '—' ? (
                            <div className="muted" style={{ fontSize: '0.78rem' }}>{code}</div>
                          ) : null}
                          {customer.territory_name ? (
                            <div className="muted" style={{ fontSize: '0.75rem' }}>{customer.territory_name}</div>
                          ) : null}
                        </td>
                        <td>{customer.contact_phone || '—'}</td>
                        <td>{accountEligibilityLabel(customer)}</td>
                        <td>{formatCurrency(customer.outstandingBalance ?? customer.outstanding_balance ?? 0)}</td>
                        <td><StatusBadge status={standing} /></td>
                        <td><StatusBadge status={customer.status || 'Active'} /></td>
                        <td>{customer.assigned_sales_agent_name || '—'}</td>
                        <td>{customer.account_manager_name || '—'}</td>
                        <td className="table-actions" onClick={(e) => e.stopPropagation()}>
                          <RowActionMenu
                            label={`Actions for ${formatCustomerFullName(customer)}`}
                            items={[
                              {
                                key: 'view',
                                label: 'View',
                                onSelect: () => navigate(detailPath),
                              },
                              {
                                key: 'credit-reviews',
                                label: 'Credit Reviews',
                                onSelect: () => navigate(
                                  `${opsBase}/ci-approvals?customerId=${encodeURIComponent(customer.customer_id)}`
                                ),
                              },
                              {
                                key: 'payment-history',
                                label: 'Payment History',
                                onSelect: () => navigate(
                                  `${opsBase}/credit-history?customerId=${encodeURIComponent(customer.customer_id)}`
                                ),
                              },
                            ]}
                          />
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
            title="No customer accounts found for this branch."
            description="Adjust search or standing filters. Customer registration stays with Sales Agents."
            actionLabel="Clear filters"
            onAction={() => {
              setSearch('');
              setStatusFilter('All');
              setPaymentFilter('All');
              setTerritoryFilter('All');
            }}
          />
        )}
      </section>
    </div>
  );
}

export function BranchCustomerDetailPage({
  customerId,
  navigate,
  opsBase,
  showToast,
  branchName,
}) {
  const [customer, setCustomer] = useState(null);
  const [loading, setLoading] = useState(true);
  const [salesAgents, setSalesAgents] = useState([]);
  const [collectors, setCollectors] = useState([]);
  const [staffDraft, setStaffDraft] = useState({
    assigned_sales_agent_id: '',
    account_manager_id: '',
  });
  /** long_term = change Primary Collector; temporary = Dispatch handoff only (no ownership write). */
  const [coverageIntent, setCoverageIntent] = useState('long_term');
  const [staffConfirm, setStaffConfirm] = useState(null);
  const [staffBusy, setStaffBusy] = useState(false);
  const [reviewNote, setReviewNote] = useState('');
  const [reviewBusy, setReviewBusy] = useState(false);
  const [detailTab, setDetailTab] = useState('overview');
  const backQuery = typeof window !== 'undefined'
    ? window.location.search
    : '';

  const reloadCustomer = async () => {
    const res = await fetchCustomerById(customerId);
    if (res.success && res.data) {
      setCustomer(res.data);
      setStaffDraft({
        assigned_sales_agent_id: res.data.assigned_sales_agent_id
          ? String(res.data.assigned_sales_agent_id)
          : '',
        account_manager_id: res.data.account_manager_id
          ? String(res.data.account_manager_id)
          : '',
      });
      return res.data;
    }
    setCustomer(null);
    showToast?.(res.message || 'Customer not found.', 'error');
    return null;
  };

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      const res = await fetchCustomerById(customerId);
      if (cancelled) return;
      if (res.success && res.data) {
        setCustomer(res.data);
        setStaffDraft({
          assigned_sales_agent_id: res.data.assigned_sales_agent_id
            ? String(res.data.assigned_sales_agent_id)
            : '',
          account_manager_id: res.data.account_manager_id
            ? String(res.data.account_manager_id)
            : '',
        });
      } else {
        setCustomer(null);
        showToast?.(res.message || 'Customer not found.', 'error');
      }
      setLoading(false);
    }
    load();
    return () => { cancelled = true; };
  }, [customerId, showToast]);

  useEffect(() => {
    let cancelled = false;
    async function loadStaff() {
      const res = await getBranchStaff();
      if (cancelled) return;
      if (!res.success) {
        setSalesAgents([]);
        setCollectors([]);
        return;
      }
      const sales = (res.data?.salesAgents || []).filter(
        (u) => String(u.status || 'Active') === 'Active' || Number(u.id) === Number(customer?.assigned_sales_agent_id)
      );
      const cols = (res.data?.collectors || []).filter(
        (u) => String(u.status || 'Active') === 'Active' || Number(u.id) === Number(customer?.account_manager_id)
      );
      setSalesAgents(sales);
      setCollectors(cols);
    }
    loadStaff();
    return () => { cancelled = true; };
  }, [customer?.assigned_sales_agent_id, customer?.account_manager_id]);

  const customerTerritoryId = customer?.territory_id != null
    ? Number(customer.territory_id)
    : null;

  const collectorsForDropdown = useMemo(() => {
    const inZone = (u) => {
      const zones = u.territories || [];
      return zones.some((t) => Number(t.territory_id) === customerTerritoryId);
    };
    const sorted = [...collectors].sort((a, b) => {
      if (!customerTerritoryId) return 0;
      const aIn = inZone(a) ? 0 : 1;
      const bIn = inZone(b) ? 0 : 1;
      if (aIn !== bIn) return aIn - bIn;
      return staffDisplayName(a).localeCompare(staffDisplayName(b));
    });
    return sorted;
  }, [collectors, customerTerritoryId]);

  const collectorCoversCustomerTerritory = (collectorId) => {
    if (!customerTerritoryId || !collectorId) return true;
    const u = collectors.find((c) => Number(c.id) === Number(collectorId));
    if (!u) return true;
    const zones = u.territories || [];
    if (!zones.length) return false;
    return zones.some((t) => Number(t.territory_id) === customerTerritoryId);
  };

  const openStaffConfirm = () => {
    if (!customer) return;
    if (coverageIntent === 'temporary') {
      showToast?.('Temporary coverage does not change Primary Collector. Use Collector Dispatch for the covering collector.', 'error');
      return;
    }
    const nextSa = staffDraft.assigned_sales_agent_id
      ? Number(staffDraft.assigned_sales_agent_id)
      : null;
    const nextCollector = staffDraft.account_manager_id
      ? Number(staffDraft.account_manager_id)
      : null;
    const currentSa = customer.assigned_sales_agent_id
      ? Number(customer.assigned_sales_agent_id)
      : null;
    const currentCollector = customer.account_manager_id
      ? Number(customer.account_manager_id)
      : null;
    if (nextSa === currentSa && nextCollector === currentCollector) {
      showToast?.('No staffing changes to save.', 'error');
      return;
    }
    const saName = nextSa
      ? staffDisplayName(salesAgents.find((u) => Number(u.id) === nextSa))
      : 'Unassigned';
    const previousCollectorName = currentCollector
      ? staffDisplayName(collectors.find((u) => Number(u.id) === currentCollector))
        || customer.account_manager_name
        || 'Unassigned'
      : (customer.account_manager_name || 'Unassigned');
    const collectorName = nextCollector
      ? staffDisplayName(collectors.find((u) => Number(u.id) === nextCollector))
      : 'Unassigned';
    const crossZone = Boolean(
      nextCollector
      && customerTerritoryId
      && nextCollector !== currentCollector
      && !collectorCoversCustomerTerritory(nextCollector)
    );
    setStaffConfirm({
      assigned_sales_agent_id: nextSa,
      account_manager_id: nextCollector,
      saName,
      collectorName,
      previousCollectorName,
      collectorChanged: nextCollector !== currentCollector,
      saChanged: nextSa !== currentSa,
      crossZone,
      crossZoneAck: false,
    });
  };

  const saveStaffing = async () => {
    if (!staffConfirm || !customer) return;
    setStaffBusy(true);
    const result = await updateCustomer(customer.customer_id, {
      assigned_sales_agent_id: staffConfirm.assigned_sales_agent_id,
      account_manager_id: staffConfirm.account_manager_id,
    });
    setStaffBusy(false);
    if (result.success) {
      showToast?.(result.message || 'Field staffing updated.', 'success');
      setStaffConfirm(null);
      await reloadCustomer();
    } else {
      showToast?.(result.message || 'Could not update staffing.', 'error');
    }
  };

  const decideTerritoryHold = async (decision) => {
    if (!customer) return;
    setReviewBusy(true);
    const res = await decideCustomerIdentityReview(customer.customer_id, {
      decision,
      note: reviewNote.trim() || undefined,
    });
    setReviewBusy(false);
    if (res.success) {
      showToast?.(res.message || (decision === 'approve' ? 'Approved.' : 'Rejected.'), 'success');
      setReviewNote('');
      await reloadCustomer();
    } else {
      showToast?.(res.message || 'Could not record decision.', 'error');
    }
  };

  if (loading) return <LoadingState variant="detail" message="Loading customer..." />;
  if (!customer) {
    return (
      <EmptyState
        title="Customer not found"
        description="This customer may not belong to your branch or no longer exists."
        actionLabel="Back to Customers"
        onAction={() => navigate(`${opsBase}/customers${backQuery}`)}
      />
    );
  }

  const outstanding = money(customer.activity?.outstanding_balance ?? customer.outstandingBalance ?? 0);
  const creditLimit = money(customer.creditInfo?.credit_limit || 0);
  const remaining = Math.max(0, creditLimit - outstanding);
  const standing = paymentStanding(customer);
  const overdueDays = daysOverdueOf(customer);
  const name = formatCustomerFullName(customer);
  const code = formatCustomerDisplayId(customer);
  const primaryContact = formatContactPersonName(customer);
  const secondary = formatSecondaryContactName(customer);
  const pinOk = hasValidCoords(customer);
  const territoryHold = isTerritoryExceptionHold(customer);
  const activeInvoices = (customer.recentSales || []).filter((sale) => Number(sale.balance) > 0);
  const detailTabs = [
    { key: 'overview', label: 'Overview' },
    { key: 'invoices', label: `Active invoices (${activeInvoices.length})` },
    { key: 'credit', label: 'Credit' },
    { key: 'staffing', label: 'Field staffing' },
    { key: 'activity', label: 'History' },
  ];

  return (
    <div className="page account-detail-page">
      <section className="panel content-panel" style={{ marginBottom: 12 }}>
        <div className="panel-section-header" style={{ marginBottom: 12 }}>
          <div>
            <h3>{name}</h3>
            <p className="muted" style={{ marginTop: 4, marginBottom: 0 }}>
              {code}
              {' · '}
              {customer.branch_name || branchName || 'Branch'}
              {territoryHold
                ? ' — territory exception pending review'
                : ' — branch supervision (read-only profile; staffing editable)'}
            </p>
          </div>
          <StatusBadge status={standing} />
        </div>
        <div className="segmented-control" role="tablist" aria-label="Customer detail sections">
          {detailTabs.map((t) => (
            <button
              key={t.key}
              type="button"
              role="tab"
              aria-selected={detailTab === t.key}
              className={detailTab === t.key ? 'segment active' : 'segment'}
              onClick={() => setDetailTab(t.key)}
            >
              {t.label}
            </button>
          ))}
        </div>
      </section>

      {detailTab === 'overview' ? (
      <>
      <section className="panel content-panel">
        <div className="panel-section-header">
          <div>
            <h3>Profile</h3>
            <p className="muted" style={{ marginTop: 4 }}>
              {territoryHold
                ? 'Territory exception is pending — approve or reject below before sales can start.'
                : 'Core identity and contact facts for this account.'}
            </p>
          </div>
        </div>
        <DetailRowsTable
          rows={[
            { label: 'Full Name', value: name },
            { label: 'Customer Code', value: code },
            { label: 'Business / Mobile Phone', value: customer.contact_phone || '—' },
            { label: 'Portal Email', value: customer.portal_email || '—' },
            {
              label: 'Alternate Contact',
              value: primaryContact !== '—'
                ? `${primaryContact} · ${customer.contact_person_phone || '—'} · ${customer.contact_person_relationship || '—'}`
                : '—',
            },
            ...(secondary ? [{
              label: 'Secondary Contact',
              value: `${secondary} · ${customer.secondary_contact_phone || '—'} · ${customer.secondary_contact_relationship || '—'}`,
            }] : []),
            { label: 'Address', value: customer.address || '—' },
            { label: 'Account Status', value: <StatusBadge status={customer.status || '—'} /> },
            { label: 'ID / KYC Status', value: <StatusBadge status={customer.id_verification_status || 'Unverified'} /> },
            { label: 'Government ID', value: customer.id_type ? `${customer.id_type} · ${customer.id_number || '—'}` : '—' },
            { label: 'Branch', value: customer.branch_name || branchName || '—' },
            { label: 'Territory', value: customer.territory_name || '—' },
            ...(customer.territory_override_note
              ? [{
                label: 'Territory exception',
                value: territoryHold
                  ? `${customer.territory_override_note} · awaiting BM decision`
                  : customer.territory_override_note,
              }]
              : []),
            { label: 'Assigned Sales Agent', value: customer.assigned_sales_agent_name || '—' },
            { label: 'Primary Collector', value: customer.account_manager_name || '—' },
          ]}
        />
      </section>

      {territoryHold ? (
        <section className="panel content-panel">
          <div className="panel-section-header">
            <div>
              <h3>Territory exception review</h3>
              <p className="muted" style={{ marginTop: 4 }}>
                This registration is outside territory coverage. Approve to activate the account, or reject
                to decline it (Rejected). The Sales Agent can fix details and resubmit the same customer — do not create a duplicate.
              </p>
            </div>
            <StatusBadge status="Pending Identity Review" />
          </div>
          <DetailRowsTable
            rows={[
              { label: 'Address', value: customer.address || '—' },
              { label: 'Territory', value: customer.territory_name || '—' },
              { label: 'Exception note', value: customer.territory_override_note || '—' },
              {
                label: 'Map pin',
                value: pinOk
                  ? `${Number(customer.latitude).toFixed(5)}, ${Number(customer.longitude).toFixed(5)}`
                  : 'Not set',
              },
              { label: 'Sales Agent', value: customer.assigned_sales_agent_name || '—' },
            ]}
          />
          <div className="form-group" style={{ marginTop: 12 }}>
            <label htmlFor="bm-territory-review-note">Decision note</label>
            <textarea
              id="bm-territory-review-note"
              className="filter-input"
              rows={2}
              value={reviewNote}
              disabled={reviewBusy}
              onChange={(e) => setReviewNote(e.target.value)}
              placeholder="Optional reason for approve or reject"
            />
          </div>
          <div className="flex flex-wrap gap-2" style={{ marginTop: 12 }}>
            <button
              className="button"
              type="button"
              disabled={reviewBusy}
              onClick={() => decideTerritoryHold('approve')}
            >
              {reviewBusy ? 'Saving…' : 'Approve & activate'}
            </button>
            <button
              className="button secondary"
              type="button"
              disabled={reviewBusy}
              onClick={() => decideTerritoryHold('reject')}
            >
              Reject (declined)
            </button>
          </div>
        </section>
      ) : null}

      {!territoryHold ? (
      <section className="panel content-panel">
        <div className="panel-section-header">
          <h3>Money snapshot</h3>
        </div>
        <DetailRowsTable
          rows={[
            { label: 'Outstanding Balance', value: formatCurrency(outstanding) },
            { label: 'Credit Limit', value: formatCurrency(creditLimit) },
            { label: 'Remaining Credit', value: formatCurrency(remaining) },
            { label: 'Payment Standing', value: <StatusBadge status={standing} /> },
            { label: 'Days Overdue', value: standing === 'Overdue' ? String(overdueDays) : '—' },
            { label: 'Open Invoices', value: String(customer.unpaidInvoiceCount ?? activeInvoices.length) },
          ]}
        />
      </section>
      ) : null}

      <section className="panel content-panel">
        <div className="panel-section-header">
          <h3>Location</h3>
        </div>
        <DetailRowsTable
          rows={[
            { label: 'Address', value: customer.address || '—' },
            {
              label: 'Coordinates',
              value: pinOk
                ? `${Number(customer.latitude).toFixed(6)}, ${Number(customer.longitude).toFixed(6)}`
                : 'No map pin',
            },
          ]}
        />
        {pinOk ? (
          <div style={{ minHeight: 220, borderRadius: 8, overflow: 'hidden', marginTop: 12 }}>
            <LeafletMap
              center={[Number(customer.latitude), Number(customer.longitude)]}
              zoom={15}
              height={220}
              markers={[{
                id: customer.customer_id,
                position: [Number(customer.latitude), Number(customer.longitude)],
                label: name.substring(0, 2).toUpperCase(),
                color: standing === 'Overdue' ? '#dc2626' : standing === 'Has Balance' ? '#d97706' : '#153450',
                popup: name,
              }]}
            />
          </div>
        ) : (
          <p className="muted">No map pin is set for this customer.</p>
        )}
        <div className="flex flex-wrap gap-2" style={{ marginTop: 12 }}>
          <button
            className="button secondary"
            type="button"
            onClick={() => handleCustomerNavigate(customer, showToast)}
          >
            Navigate
          </button>
          <button
            className="button secondary"
            type="button"
            disabled={!pinOk}
            onClick={() => navigate(`${opsBase}/leaflet?customer=${encodeURIComponent(customer.customer_id)}`)}
          >
            Open on Field Map
          </button>
        </div>
      </section>
      </>
      ) : null}

      {detailTab === 'invoices' ? (
        <section className="panel content-panel">
          <div className="panel-section-header">
            <div>
              <h3>Active invoices</h3>
              <p className="muted" style={{ marginTop: 4 }}>
                Open Confirmed / Pending Review sales with remaining balance — due date and amount still to pay.
              </p>
            </div>
          </div>
          {activeInvoices.length ? (
            <div className="corvex-table-wrapper">
              <table className="corvex-table">
                <thead>
                  <tr>
                    <th>Invoice</th>
                    <th>Sale date</th>
                    <th>Due</th>
                    <th>Pay type</th>
                    <th>Monthly</th>
                    <th>Discount</th>
                    <th>Maturity</th>
                    <th>Balance due</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {activeInvoices.map((sale) => {
                    const bal = Number(sale.balance) || 0;
                    const monthly = Number(sale.monthly_amount);
                    const amountNow = String(sale.pay_type || '').toLowerCase().includes('install')
                      && Number.isFinite(monthly) && monthly > 0
                      ? Math.min(bal, monthly)
                      : bal;
                    return (
                      <tr key={sale.sales_invoices_id}>
                        <td>{sale.invoice_number || sale.sales_invoices_id}</td>
                        <td>{sale.invoices_date ? formatDisplayDate(sale.invoices_date) : '—'}</td>
                        <td>{sale.due_date ? formatDisplayDate(sale.due_date) : '—'}</td>
                        <td>{sale.pay_type || 'full'}</td>
                        <td>{Number.isFinite(monthly) && monthly > 0 ? formatCurrency(monthly) : '—'}</td>
                        <td>{Number(sale.discount_amount) > 0 ? formatCurrency(sale.discount_amount) : '—'}</td>
                        <td>{sale.original_maturity_date ? formatDisplayDate(sale.original_maturity_date) : '—'}</td>
                        <td title="Amount still owed on this invoice (installment: next installment capped by balance)">
                          {formatCurrency(amountNow)}
                          {amountNow !== bal ? (
                            <div className="muted" style={{ fontSize: '0.75rem' }}>
                              of {formatCurrency(bal)} remaining
                            </div>
                          ) : null}
                        </td>
                        <td><StatusBadge status={sale.status || '—'} /></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <EmptyState
              title="No active invoices"
              description="There are no open Confirmed / Pending Review invoices with a remaining balance."
            />
          )}
        </section>
      ) : null}

      {detailTab === 'staffing' && !territoryHold ? (
        <section className="panel content-panel">
          <div className="panel-section-header">
            <div>
              <h3>Field staffing</h3>
              <p className="muted" style={{ marginTop: 4 }}>
                Permanent ownership (Primary Collector) is separate from today&apos;s published route.
                Changing Primary Collector does not auto-build or rewrite today&apos;s Dispatch stops.
              </p>
            </div>
          </div>

          <div className="segmented-control mb-4" role="group" aria-label="Coverage type">
            <button
              type="button"
              className={coverageIntent === 'long_term' ? 'segment active' : 'segment'}
              disabled={staffBusy || Boolean(staffConfirm)}
              onClick={() => {
                setCoverageIntent('long_term');
                setStaffConfirm(null);
              }}
            >
              Long-term
            </button>
            <button
              type="button"
              className={coverageIntent === 'temporary' ? 'segment active' : 'segment'}
              disabled={staffBusy || Boolean(staffConfirm)}
              onClick={() => {
                setCoverageIntent('temporary');
                setStaffConfirm(null);
                setStaffDraft((prev) => ({
                  ...prev,
                  account_manager_id: customer.account_manager_id
                    ? String(customer.account_manager_id)
                    : '',
                }));
              }}
            >
              Temporary
            </button>
          </div>

          {coverageIntent === 'temporary' ? (
            <div className="panel" style={{ padding: 12, border: '1px solid var(--border-color, #ddd)' }}>
              <strong>Temporary whole-book cover</strong>
              <p className="muted" style={{ marginTop: 8, marginBottom: 8 }}>
                Primary Collector for this customer stays
                {' '}
                <strong>{customer.account_manager_name || 'Unassigned'}</strong>
                . Temporary cover is managed per collector book on Collector Dispatch:
                the collector requests from My Availability, you confirm, assign a covering
                collector for the date range, then publish that covering collector&apos;s route.
              </p>
              <ul className="muted" style={{ margin: '0 0 12px', paddingLeft: 18 }}>
                <li>Ownership: unchanged (no Primary Collector write on this screen)</li>
                <li>SAW: covering collector sees the unavailable Primary&apos;s eligible book for covered dates</li>
                <li>Today&apos;s route: only after BM publishes field visits</li>
              </ul>
              <div className="modal-actions" style={{ justifyContent: 'flex-start' }}>
                <button
                  className="button"
                  type="button"
                  onClick={() => navigate(`${opsBase}/field-operations/collectors`)}
                >
                  Open Collector Dispatch
                </button>
                <button
                  className="button secondary"
                  type="button"
                  onClick={() => setCoverageIntent('long_term')}
                >
                  Switch to Long-term
                </button>
              </div>
            </div>
          ) : (
            <>
              <div className="account-detail-grid two-up">
                <div className="form-group">
                  <label htmlFor="bm-assign-sa">Sales Agent</label>
                  <select
                    id="bm-assign-sa"
                    className="filter-select"
                    value={staffDraft.assigned_sales_agent_id}
                    disabled={staffBusy || Boolean(staffConfirm)}
                    onChange={(e) => setStaffDraft((prev) => ({
                      ...prev,
                      assigned_sales_agent_id: e.target.value,
                    }))}
                  >
                    <option value="">Unassigned</option>
                    {salesAgents.map((u) => (
                      <option key={u.id} value={u.id}>{staffDisplayName(u)}</option>
                    ))}
                  </select>
                </div>
                <div className="form-group">
                  <label htmlFor="bm-assign-collector">Primary Collector (permanent)</label>
                  <select
                    id="bm-assign-collector"
                    className="filter-select"
                    value={staffDraft.account_manager_id}
                    disabled={staffBusy || Boolean(staffConfirm)}
                    onChange={(e) => setStaffDraft((prev) => ({
                      ...prev,
                      account_manager_id: e.target.value,
                    }))}
                  >
                    <option value="">Unassigned</option>
                    {collectorsForDropdown.map((u) => {
                      const inZone = customerTerritoryId
                        && (u.territories || []).some((t) => Number(t.territory_id) === customerTerritoryId);
                      const zoneHint = customerTerritoryId
                        ? (inZone ? ' · covers this territory' : ' · other zone')
                        : '';
                      return (
                        <option key={u.id} value={u.id}>
                          {staffDisplayName(u)}
                          {zoneHint}
                        </option>
                      );
                    })}
                  </select>
                </div>
              </div>
              {staffConfirm ? (
                <div className="panel" style={{ padding: 12, marginTop: 12, border: '1px solid var(--border-color, #ddd)' }}>
                  <strong>Coverage impact preview</strong>
                  <p className="muted" style={{ margin: '6px 0 0' }}>
                    Coverage type:
                    {' '}
                    <strong>{staffConfirm.collectorChanged ? 'Long-term reassignment' : 'Staffing update'}</strong>
                    {staffConfirm.collectorChanged
                      ? ' — this customer moves to a new permanent collection book.'
                      : ' — Sales Agent only; Primary Collector unchanged.'}
                  </p>
                  <dl className="account-detail-grid two-up" style={{ margin: '8px 0 0' }}>
                    <div>
                      <dt className="muted">Sales Agent</dt>
                      <dd style={{ margin: 0 }}>{staffConfirm.saName}</dd>
                    </div>
                    <div>
                      <dt className="muted">Primary Collector</dt>
                      <dd style={{ margin: 0 }}>
                        {staffConfirm.collectorChanged
                          ? `${staffConfirm.previousCollectorName} → ${staffConfirm.collectorName}`
                          : staffConfirm.collectorName}
                      </dd>
                    </div>
                  </dl>
                  {staffConfirm.collectorChanged ? (
                    <ul className="muted" style={{ margin: '10px 0 0', paddingLeft: 18 }}>
                      <li>Ownership: this customer&apos;s Primary Collector is updated</li>
                      <li>SAW: leaves the previous collector&apos;s book and enters the new collector&apos;s book</li>
                      <li>Published routes: unchanged until BM republishes in Collector Dispatch</li>
                      <li>Collections: still require a published visit for the working collector</li>
                    </ul>
                  ) : null}
                  {staffConfirm.crossZone ? (
                    <div
                      style={{
                        marginTop: 12,
                        padding: 10,
                        border: '1px solid var(--warning, #b45309)',
                        background: 'rgba(245, 158, 11, 0.12)',
                        borderRadius: 8,
                      }}
                    >
                      <strong>Cross-zone Primary</strong>
                      <p className="muted" style={{ margin: '6px 0 8px' }}>
                        {staffConfirm.collectorName}
                        {' '}
                        is not assigned to this customer&apos;s territory
                        {customer.territory_name ? ` (${customer.territory_name})` : ''}
                        . You can still save for temporary or special cases.
                      </p>
                      <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
                        <input
                          type="checkbox"
                          checked={Boolean(staffConfirm.crossZoneAck)}
                          onChange={(e) => setStaffConfirm((prev) => (
                            prev ? { ...prev, crossZoneAck: e.target.checked } : prev
                          ))}
                        />
                        <span>I understand and want to assign this Primary Collector anyway.</span>
                      </label>
                    </div>
                  ) : null}
                  <div className="modal-actions" style={{ marginTop: 12 }}>
                    <button
                      className="button ghost"
                      type="button"
                      disabled={staffBusy}
                      onClick={() => setStaffConfirm(null)}
                    >
                      Cancel
                    </button>
                    <button
                      className="button"
                      type="button"
                      disabled={staffBusy || (staffConfirm.crossZone && !staffConfirm.crossZoneAck)}
                      onClick={saveStaffing}
                    >
                      {staffBusy ? 'Saving…' : 'Confirm Assignment'}
                    </button>
                  </div>
                </div>
              ) : (
                <div className="modal-actions" style={{ marginTop: 12, justifyContent: 'flex-start' }}>
                  <button className="button" type="button" onClick={openStaffConfirm}>
                    Review &amp; Save Staffing
                  </button>
                </div>
              )}
            </>
          )}
        </section>
      ) : null}

      {detailTab === 'activity' ? (
      <section className="panel content-panel">
        <div className="panel-section-header">
          <h3>Recent Activity</h3>
        </div>
        <h4 className="subsection-title">Recent Sales</h4>
        {(customer.recentSales || []).length ? (
          <div className="corvex-table-wrapper">
            <table className="corvex-table">
              <thead>
                <tr>
                  <th>Invoice</th>
                  <th>Date</th>
                  <th>Due</th>
                  <th>Total</th>
                  <th>Balance</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {customer.recentSales.map((sale) => (
                  <tr key={sale.sales_invoices_id}>
                    <td>{sale.invoice_number || sale.sales_invoices_id}</td>
                    <td>{sale.invoices_date ? formatDisplayDate(sale.invoices_date) : '—'}</td>
                    <td>{sale.due_date ? formatDisplayDate(sale.due_date) : '—'}</td>
                    <td>{formatCurrency(sale.total_amount || 0)}</td>
                    <td>{formatCurrency(sale.balance || 0)}</td>
                    <td><StatusBadge status={sale.status || '—'} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="muted">No recent sales on record.</p>
        )}

        <h4 className="subsection-title">Recent Payments</h4>
        {(customer.paymentHistory || []).length ? (
          <div className="corvex-table-wrapper">
            <table className="corvex-table">
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Amount</th>
                  <th>Method</th>
                  <th>Collector</th>
                  <th>Receipt</th>
                </tr>
              </thead>
              <tbody>
                {customer.paymentHistory.map((pay) => (
                  <tr key={pay.payment_id || `${pay.receipt_number}-${pay.payment_date}`}>
                    <td>{pay.payment_date ? formatDisplayDate(pay.payment_date) : '—'}</td>
                    <td>{formatCurrency(pay.amount || 0)}</td>
                    <td>{pay.payment_method || '—'}</td>
                    <td>{pay.collector_name || '—'}</td>
                    <td>{pay.receipt_number || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="muted">No recent payments on record.</p>
        )}
      </section>
      ) : null}

      {detailTab === 'credit' ? (
      <section className="panel content-panel">
        <div className="panel-section-header">
          <h3>Credit</h3>
        </div>
        {customer.creditInfo ? (
          <DetailRowsTable
            rows={[
              { label: 'Credit Limit', value: formatCurrency(creditLimit) },
              { label: 'Current Exposure', value: formatCurrency(outstanding) },
              { label: 'Remaining Credit', value: formatCurrency(remaining) },
              { label: 'Monthly Income', value: formatCurrency(Number(customer.creditInfo.monthly_income || 0)) },
              { label: 'Credit Score', value: customer.creditInfo.credit_score || '—' },
              { label: 'Employment Status', value: customer.creditInfo.employment_status || '—' },
              { label: 'Approved By', value: customer.creditInfo.approved_by_name || '—' },
              {
                label: 'Approved Date',
                value: customer.creditInfo.approved_date
                  ? formatDisplayDate(customer.creditInfo.approved_date)
                  : '—',
              },
            ]}
          />
        ) : (
          <EmptyState title="No credit information" description="This customer has no credit record on file." />
        )}
      </section>
      ) : null}

      <section className="panel content-panel">
        <div className="panel-section-header">
          <h3>Supervision Links</h3>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            className="button secondary"
            type="button"
            onClick={() => navigate(`${opsBase}/credit-history?customerId=${encodeURIComponent(customer.customer_id)}`)}
          >
            View Payment History
          </button>
          <button
            className="button secondary"
            type="button"
            onClick={() => navigate(`${opsBase}/ci-approvals?customerId=${encodeURIComponent(customer.customer_id)}`)}
          >
            Credit Reviews
          </button>
          <button
            className="button secondary"
            type="button"
            onClick={() => navigate(`${opsBase}/field-activity-reports?customer_id=${encodeURIComponent(customer.customer_id)}&scope=week`)}
          >
            Field Activity Reports
          </button>
        </div>
      </section>

      <div className="flex justify-end gap-2 mt-4">
        <button
          className="button ghost"
          type="button"
          onClick={() => navigate(`${opsBase}/customers${backQuery}`)}
        >
          Back to Customers
        </button>
      </div>
    </div>
  );
}
