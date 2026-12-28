import { useEffect, useMemo, useState } from 'react';
import {
  fetchCustomers,
  fetchCustomerById,
  updateCustomer,
  decideCustomerIdentityReview,
  setCustomerBlacklist,
} from '../../api/salesService.js';
import { fetchTerritories } from '../../api/territoriesService.js';
import { getBranchStaff } from '../../api/branchManagerService.js';
import { CustomerListShell } from '../shared/CustomerListShell';
import { useOverdueView } from '../shared/OverdueAccountsList';
import { RowActionMenu } from '../shared/RowActionMenu';
import { StatusBadge } from '../StatusBadge';
import {
  CustomerDetailShell,
  OverviewPanel,
  MoneyPanel,
  ActivityPanel,
  LocationPanel,
  TemporaryPortalPasswordModal,
} from '../shared/customerDetail';
import { useServerPagination, DEFAULT_PAGE_SIZE } from '../../hooks/usePagination';
import { formatCurrency } from '../../utils/formatters.js';
import {
  formatCustomerDisplayId,
  formatCustomerFullName,
} from '../../utils/customerDisplay';
import { paymentStanding } from '../../utils/customerStanding.js';
import { openExternalNavigation } from '../../utils/mapsNavigation';
import {
  CUSTOMER_DETAIL_ROLES,
  hasValidCoords,
  isTerritoryExceptionHold,
} from '../../utils/customerDetailModel.js';

function staffDisplayName(user) {
  return [user?.first_name, user?.last_name].filter(Boolean).join(' ')
    || user?.email
    || (user?.id != null ? `#${user.id}` : '—');
}

function money(value) {
  return Math.round(Number(value || 0) * 100) / 100;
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

function standingToApiFilter(value) {
  if (value === 'Current') return 'current';
  if (value === 'Has Balance') return 'has_balance';
  if (value === 'Overdue') return 'overdue';
  return undefined;
}

function buildReturnQuery({ search, statusFilter, paymentFilter, territoryFilter, agentFilter, sortBy, page }) {
  const params = new URLSearchParams();
  if (sortBy === 'rank') params.set('sort', 'rank');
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
  const [sortBy, setSortBy] = useState(initial.get('sort') === 'rank' ? 'rank' : 'newest');
  const [territories, setTerritories] = useState([]);
  const [customers, setCustomers] = useState([]);
  const [totalRecords, setTotalRecords] = useState(0);
  const [loading, setLoading] = useState(true);

  const filterResetKey = `${search}|${statusFilter}|${paymentFilter}|${territoryFilter}|${agentFilter}|${sortBy}`;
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
      if (sortBy === 'rank') {
        params.sort_by = 'saw_rank';
        params.sort_dir = 'asc';
      }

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
  }, [pagination.currentPage, search, statusFilter, paymentFilter, territoryFilter, agentFilter, sortBy, showToast]);

  const returnQuery = buildReturnQuery({
    search,
    statusFilter,
    paymentFilter,
    territoryFilter,
    agentFilter,
    sortBy,
    page: pagination.currentPage,
  });

  const overdue = useOverdueView({
    showCollector: true,
    onOpen: (row) => navigate(`${opsBase}/customers/${row.customer_id}`),
  });
  if (overdue.view) return overdue.view;

  return (
    <CustomerListShell
      title="Customers"
      count={totalRecords}
      subtitle={(
        <>
          Payment standing uses Current, With Balance, and Overdue from live installment records.
          Filter Overdue to identify accounts that need collection follow-up.
          Credit risk High / Medium / Low for formal reviews stays on Credit Investigations.
          {agentFilter
            ? ` Showing permanent book for Sales Agent${agentLabel ? ` ${agentLabel}` : ''} (#${agentFilter}).`
            : ''}
        </>
      )}
      headerActions={agentFilter ? (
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
      ) : overdue.toggle}
      loading={loading}
      loadingMessage="Loading branch customers..."
      hasRows={totalRecords > 0}
      pagination={pagination}
      emptyTitle="No customer accounts found for this branch."
      emptyDescription="Adjust search or standing filters. Customer registration stays with Sales Agents."
      onEmptyAction={() => {
        setSearch('');
        setStatusFilter('All');
        setPaymentFilter('All');
        setTerritoryFilter('All');
      }}
      filters={(
        <>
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
          <select
            className="filter-select"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value)}
            aria-label="Sort customers"
          >
            <option value="newest">Newest first</option>
            <option value="rank">SAW rank (top first)</option>
          </select>
        </>
      )}
      tableHead={(
        <tr>
          <th>Customer</th>
          <th>Phone</th>
          <th>Eligibility</th>
          <th>Outstanding</th>
          <th title="Branch rank from SAW Results (same data as the SAW Results page)">SAW Rank</th>
          <th>Standing</th>
          <th>Status</th>
          <th>Sales Agent</th>
          <th>Collector</th>
          <th>Actions</th>
        </tr>
      )}
    >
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
            <td>
              {customer.sawRank ? (
                <>
                  <strong>#{customer.sawRank.rank}</strong>
                  <span className="muted"> of {customer.sawRank.total}</span>
                  {customer.sawRank.score != null ? (
                    <div className="muted" style={{ fontSize: '0.75rem' }}>
                      score {Number(customer.sawRank.score).toFixed(3)}
                    </div>
                  ) : null}
                </>
              ) : (
                <span className="muted" title="No SAW result (no outstanding balance)">—</span>
              )}
            </td>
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
                      `${opsBase}/payment-history?customerId=${encodeURIComponent(customer.customer_id)}`
                    ),
                  },
                ]}
              />
            </td>
          </tr>
        );
      })}
    </CustomerListShell>
  );
}

export function BranchCustomerDetailPage({
  customerId,
  navigate,
  opsBase,
  showToast,
  branchName: _branchName,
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
  const [blacklistBusy, setBlacklistBusy] = useState(false);
  const [portalPasswordOpen, setPortalPasswordOpen] = useState(false);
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
      ...(staffConfirm.crossZone && staffConfirm.crossZoneAck
        ? { allow_cross_zone_assignment: true }
        : {}),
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

  const handleBlacklistChange = async ({ blacklisted, reason }) => {
    if (!customer) return;
    setBlacklistBusy(true);
    const res = await setCustomerBlacklist(customer.customer_id, { blacklisted, reason });
    setBlacklistBusy(false);
    if (res.success) {
      showToast?.(res.message || (blacklisted ? 'Account blacklisted.' : 'Blacklist cleared.'), 'success');
      await reloadCustomer();
    } else {
      showToast?.(res.message || 'Could not update blacklist.', 'error');
    }
  };

  if (loading || !customer) {
    return (
      <CustomerDetailShell
        role={CUSTOMER_DETAIL_ROLES.branch_manager}
        customer={customer}
        loading={loading}
        notFound={!loading && !customer}
        backLabel="Back to Customers"
        onBack={() => navigate(`${opsBase}/customers${backQuery}`)}
      />
    );
  }

  const backTo = `${opsBase}/customers${backQuery}`;
  const territoryHold = isTerritoryExceptionHold(customer);
  const pinOk = hasValidCoords(customer);
  const portalActive = String(customer.portal_status || '').toLowerCase() === 'active';
  const portalRecoveryContent = portalActive ? (
    <div>
      <h3 className="customer-detail-section__title" style={{ marginTop: 0 }}>Portal password recovery</h3>
      <p className="muted" style={{ marginTop: 4 }}>
        If this customer forgot their portal password, issue a temporary password and hand it over securely
        (phone or in person). They must change it on next sign-in.
      </p>
      <button
        className="button secondary"
        type="button"
        style={{ minHeight: 44, marginTop: 12 }}
        onClick={() => setPortalPasswordOpen(true)}
      >
        Issue temporary portal password
      </button>
    </div>
  ) : null;

  const territoryHoldContent = territoryHold ? (
    <section className="panel content-panel" style={{ margin: 0, border: 'none', boxShadow: 'none', padding: 0 }}>
      <div className="panel-section-header">
        <div>
          <h3 style={{ marginTop: 0 }}>Territory exception review</h3>
          <p className="muted" style={{ marginTop: 4 }}>
            This registration is outside territory coverage. Approve to activate the account, or reject
            to decline it (Rejected). The Sales Agent can fix details and resubmit the same customer — do not create a duplicate.
          </p>
        </div>
        <StatusBadge status="Pending Identity Review" />
      </div>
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
          style={{ minHeight: 44 }}
          disabled={reviewBusy}
          onClick={() => decideTerritoryHold('approve')}
        >
          {reviewBusy ? 'Saving…' : 'Approve & activate'}
        </button>
        <button
          className="button secondary"
          type="button"
          style={{ minHeight: 44 }}
          disabled={reviewBusy}
          onClick={() => decideTerritoryHold('reject')}
        >
          Reject (declined)
        </button>
      </div>
    </section>
  ) : null;

  const staffingPanel = territoryHold ? (
    <section className="panel content-panel">
      <h3 style={{ marginTop: 0 }}>Field staffing</h3>
      <p className="muted">
        Resolve the territory exception on Overview before changing Primary Collector or Sales Agent.
      </p>
    </section>
  ) : (
    <section className="panel content-panel">
      <div className="panel-section-header">
        <div>
          <h3 style={{ marginTop: 0 }}>Field staffing</h3>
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
          style={{ minHeight: 44 }}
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
          style={{ minHeight: 44 }}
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
              style={{ minHeight: 44 }}
              onClick={() => navigate(`${opsBase}/field-operations/collectors`)}
            >
              Open Collector Dispatch
            </button>
            <button
              className="button secondary"
              type="button"
              style={{ minHeight: 44 }}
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
                  style={{ minHeight: 44 }}
                  disabled={staffBusy}
                  onClick={() => setStaffConfirm(null)}
                >
                  Cancel
                </button>
                <button
                  className="button"
                  type="button"
                  style={{ minHeight: 44 }}
                  disabled={staffBusy || (staffConfirm.crossZone && !staffConfirm.crossZoneAck)}
                  onClick={saveStaffing}
                >
                  {staffBusy ? 'Saving…' : 'Confirm Assignment'}
                </button>
              </div>
            </div>
          ) : (
            <div className="modal-actions" style={{ marginTop: 12, justifyContent: 'flex-start' }}>
              <button className="button" type="button" style={{ minHeight: 44 }} onClick={openStaffConfirm}>
                Review &amp; Save Staffing
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );

  const supervisionLinks = (
    <div>
      <h4 className="subsection-title" style={{ marginTop: 0 }}>Supervision</h4>
      <div className="flex flex-wrap gap-2">
        <button
          className="button secondary"
          type="button"
          style={{ minHeight: 44 }}
          onClick={() => navigate(`${opsBase}/payment-history?customerId=${encodeURIComponent(customer.customer_id)}`)}
        >
          View Payment History
        </button>
        <button
          className="button secondary"
          type="button"
          style={{ minHeight: 44 }}
          onClick={() => navigate(`${opsBase}/ci-approvals?customerId=${encodeURIComponent(customer.customer_id)}`)}
        >
          Credit Reviews
        </button>
        <button
          className="button secondary"
          type="button"
          style={{ minHeight: 44 }}
          onClick={() => navigate(`${opsBase}/field-activity-reports?customer_id=${encodeURIComponent(customer.customer_id)}&scope=week`)}
        >
          Field Activity Reports
        </button>
      </div>
    </div>
  );

  const primaryActions = [
    {
      key: 'navigate',
      label: 'Navigate',
      variant: 'secondary',
      disabled: !(pinOk || Boolean(String(customer.address || '').trim())),
      onClick: () => handleCustomerNavigate(customer, showToast),
    },
    !territoryHold
      ? {
        key: 'staffing',
        label: 'Staffing',
        variant: 'secondary',
        onClick: () => {
          const params = new URLSearchParams(typeof window !== 'undefined' ? window.location.search : '');
          params.set('tab', 'staffing');
          navigate(`${opsBase}/customers/${customer.customer_id}?${params.toString()}`);
        },
      }
      : null,
  ].filter(Boolean);

  return (
    <>
      <CustomerDetailShell
        role={CUSTOMER_DETAIL_ROLES.branch_manager}
        customer={customer}
        backLabel="Back to Customers"
        onBack={() => navigate(backTo)}
        primaryActions={primaryActions}
        overview={(
          <OverviewPanel
            role={CUSTOMER_DETAIL_ROLES.branch_manager}
            customer={customer}
            territoryHoldContent={territoryHoldContent}
            portalContent={portalRecoveryContent}
            eligibilityLabel={accountEligibilityLabel(customer)}
          />
        )}
        money={(
          <MoneyPanel
            role={CUSTOMER_DETAIL_ROLES.branch_manager}
            customer={customer}
            onBlacklistChange={handleBlacklistChange}
            blacklistBusy={blacklistBusy}
          />
        )}
        activity={(
          <ActivityPanel
            role={CUSTOMER_DETAIL_ROLES.branch_manager}
            customer={customer}
            supervisionLinks={supervisionLinks}
          />
        )}
        location={(
          <LocationPanel
            role={CUSTOMER_DETAIL_ROLES.branch_manager}
            customer={customer}
            showToast={showToast}
            onCustomerUpdated={(patch) => {
              setCustomer((prev) => (prev ? { ...prev, ...patch } : prev));
            }}
            onNavigate={() => handleCustomerNavigate(customer, showToast)}
            fieldMapAction={(
              <button
                className="button secondary"
                type="button"
                style={{ minHeight: 44 }}
                disabled={!pinOk}
                onClick={() => navigate(`${opsBase}/leaflet?customer=${encodeURIComponent(customer.customer_id)}`)}
              >
                Open on Field Map
              </button>
            )}
          />
        )}
        staffing={staffingPanel}
      />
      {portalPasswordOpen ? (
        <TemporaryPortalPasswordModal
          customer={customer}
          showToast={showToast}
          onClose={() => setPortalPasswordOpen(false)}
        />
      ) : null}
    </>
  );
}
