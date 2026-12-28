import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  fetchCustomerById,
  fetchCustomers,
  fetchSalesCreditInvestigations,
  fetchBranchTransfers,
  resubmitBranchTransfer,
  updateCustomer,
} from '../../api/salesService';
import { createCustomerLoginAccount } from '../../api/customerPortalService.js';
import { getCurrentUser, getUserAssignedLocation } from '../../api/authService.js';
import { getUserBranchId } from '../branchManager/approvalCenterHelpers.js';
import {
  formatCustomerDisplayId,
  formatCustomerFullName,
} from '../../utils/customerDisplay';
import { openExternalNavigation } from '../../utils/mapsNavigation';
import { formatCurrency, formatDisplayDate } from '../../utils/formatters.js';
import { formatEveryNthOfMonth } from '../../utils/creditReview.js';
import { normalizePaymentDueDay } from '../../utils/calculateSale.js';
import { useServerPagination, DEFAULT_PAGE_SIZE } from '../../hooks/usePagination';
import { EmptyState } from '../shared/EmptyState';
import { LoadingState } from '../shared/LoadingState';
import { CustomerListShell } from '../shared/CustomerListShell';
import { useOverdueView } from '../shared/OverdueAccountsList';
import { DetailRowsTable } from '../shared/DetailRowsTable';
import { RowActionMenu } from '../shared/RowActionMenu';
import { StatusBadge } from '../StatusBadge';
import { CreditReviewRequestModal } from '../shared/CreditReviewRequestModal';
import {
  CustomerDetailShell,
  OverviewPanel,
  MoneyPanel,
  ActivityPanel,
  LocationPanel,
  CustomerCredentialNotice,
  TemporaryPortalPasswordModal,
} from '../shared/customerDetail';
import { CUSTOMER_DETAIL_ROLES } from '../../utils/customerDetailModel.js';
import { FindExistingCustomerModal } from './FindExistingCustomerModal';
import { customerPortalAccountStatus, customerPortalCanInvite } from '../../utils/customerPortalStatus.js';
import { BranchTransferRequestForm } from './BranchTransferRequestForm';
import {
  BranchTransferProgressModal,
  persistOpenTransferId,
} from './BranchTransferProgressModal';

function money(value) {
  return Math.round(Number(value || 0) * 100) / 100;
}

function SortableTh({ label, column, sortBy, sortDir, onSort }) {
  const active = sortBy === column;
  return (
    <th>
      <button
        type="button"
        className="button ghost"
        style={{ padding: 0, fontWeight: 600 }}
        onClick={() => onSort(column)}
      >
        {label}
        {active ? (sortDir === 'asc' ? ' ↑' : ' ↓') : ''}
      </button>
    </th>
  );
}

  function customerRowItems(customer, { navigate, showToast }) {
    const id = customer.customer_id;
    const active = customer.status === 'Active';
    const canNavigate = hasValidCoords(customer) || Boolean(String(customer.address || '').trim());
    const creditLimit = money(customer.creditLimit ?? customer.creditInfo?.credit_limit ?? 0);
    const openCiId = customer.openCiId || customer.open_ci_id || null;
    const openCiStatus = customer.openCiStatus || customer.open_ci_status || null;
    const pendingCi = openCiId && ['Pending', 'Revision', 'Needs Revision'].includes(String(openCiStatus || ''));

    return [
      {
        key: 'view',
        label: 'View',
        onSelect: () => navigate(`/sales/customers/${id}?from=customers`),
      },
      active ? {
        key: 'edit',
        label: 'Edit',
        onSelect: () => navigate(`/sales/customers/${id}/edit`),
      } : null,
      active ? {
        key: 'log-sale',
        label: 'Log Sale',
        onSelect: () => navigate(`/sales/log-sale/${id}`),
      } : null,
      pendingCi ? {
        key: 'view-ci',
        label: 'View pending CI',
        onSelect: () => navigate(`/sales/credit-investigations/${openCiId}`),
      } : active && creditLimit <= 0 ? {
        key: 'credit-review',
        label: 'Apply for Credit',
        onSelect: () => navigate(`/sales/credit-investigations?customerId=${id}`),
      } : null,
      canNavigate ? {
        key: 'navigate',
        label: 'Navigate',
        onSelect: () => handleCustomerNavigate(customer, showToast),
      } : null,
      customerPortalCanInvite(customer) ? {
        key: 'login',
        label: 'Create login account',
        onSelect: () => navigate(`/sales/customers/${id}?from=customers&invite=1`),
      } : {
        key: 'login-reset',
        label: 'Issue temporary password',
        onSelect: () => navigate(`/sales/customers/${id}?from=customers&reset=1`),
      },
    ];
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

  function customerCreditLimit(customer) {
    return money(
      customer?.creditInfo?.credit_limit
      ?? customer?.creditLimit
      ?? customer?.approved_credit_limit
      ?? 0
    );
  }

  function accountEligibilityLabel(customer) {
    if (customerCreditLimit(customer) > 0) return 'Installment / Credit';
    return 'Cash / Spot Cash';
  }

  function matchesEligibilityFilter(customer, eligibilityFilter) {
    const limit = customerCreditLimit(customer);
    if (eligibilityFilter === 'cash') return limit <= 0;
    if (eligibilityFilter === 'credit') return limit > 0;
    return true;
  }

  function portalStatusLabel(customer) {
    return customerPortalAccountStatus(customer);
}

function creditStatusLabel(customer) {
  const outstanding = money(customer?.activity?.outstanding_balance ?? customer?.outstandingBalance ?? 0);
  const hasCredit = Boolean(customer?.creditInfo);
  const limit = money(customer?.creditInfo?.credit_limit || 0);
  if (!hasCredit || limit <= 0) return 'No Credit';
  if (outstanding > limit) return 'Over Limit';
  return 'Has Limit';
}

function kycStatusLabel(customer) {
  return customer?.id_verification_status || 'Unverified';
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

export function CustomersPage({ navigate, showToast }) {
  const currentUser = getCurrentUser();
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('Active');
    const [eligibilityFilter, setEligibilityFilter] = useState('all');
    const [sortBy, setSortBy] = useState('created_at');
    const [sortDir, setSortDir] = useState('desc');
  const [loading, setLoading] = useState(true);
  const [customersData, setCustomersData] = useState([]);
  const [totalRecords, setTotalRecords] = useState(0);
    const [findModalOpen, setFindModalOpen] = useState(false);
    const [myTransfers, setMyTransfers] = useState([]);
    const [transfersLoading, setTransfersLoading] = useState(false);
    const [transfersPanelOpen, setTransfersPanelOpen] = useState(false);
    const [progressOpen, setProgressOpen] = useState(false);
    const [progressTransferId, setProgressTransferId] = useState(null);
    const [transferFormOpen, setTransferFormOpen] = useState(false);
    const [transferBusy, setTransferBusy] = useState(false);
    const [resubmitTransfer, setResubmitTransfer] = useState(null);
    const filterResetKey = `${search}|${filter}|${eligibilityFilter}|${sortBy}|${sortDir}`;
    const receivingBranchId = getUserBranchId(currentUser);
    const receivingBranchLabel = getUserAssignedLocation(currentUser)
      || currentUser?.branch?.name
      || currentUser?.branch_name
      || 'Assigned branch';
  const pagination = useServerPagination({
    totalRecords,
    pageSize: DEFAULT_PAGE_SIZE,
    resetKey: filterResetKey,
  });

    const openAddCustomer = () => {
      setFindModalOpen(true);
    };

    const loadMyTransfers = async () => {
      setTransfersLoading(true);
      const res = await fetchBranchTransfers({ mine: 1, limit: 30 });
      setTransfersLoading(false);
      if (!res.success) {
        setMyTransfers([]);
        return;
      }
      const rows = [...(res.data || [])].sort((a, b) => (
        new Date(b.updated_at || b.created_at || 0) - new Date(a.updated_at || a.created_at || 0)
      ));
      setMyTransfers(rows);
    };

    const openTransferProgress = (transferId) => {
      if (!transferId) return;
      persistOpenTransferId(transferId);
      setProgressTransferId(Number(transferId));
      setProgressOpen(true);
    };

    const submitTransferResubmit = async (payload) => {
      if (!resubmitTransfer?.transfer_id) return;
      setTransferBusy(true);
      try {
        const res = await resubmitBranchTransfer(resubmitTransfer.transfer_id, payload);
        if (res.success) {
          showToast?.(res.message || 'Transfer resubmitted.', 'success');
          setTransferFormOpen(false);
          openTransferProgress(res.data?.transfer_id || resubmitTransfer.transfer_id);
          loadMyTransfers();
          return;
        }
        showToast?.(res.message || 'Could not resubmit transfer.', 'error');
      } finally {
        setTransferBusy(false);
      }
    };

    const isOpenTransfer = (t) => !['Approved', 'Rejected', 'Cancelled'].includes(String(t.status || ''));
    const openTransfers = myTransfers.filter(isOpenTransfer);
    const openTransferCount = openTransfers.length;

    const toggleSort = (column) => {
      if (sortBy === column) {
        setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
      } else {
        setSortBy(column);
        setSortDir(column === 'name' || column === 'code' || column === 'territory' || column === 'status' ? 'asc' : 'desc');
      }
    };

  useEffect(() => {
    let active = true;
    async function load() {
      setLoading(true);
      const params = {
        page: pagination.currentPage,
        limit: DEFAULT_PAGE_SIZE,
          sort_by: sortBy,
          sort_dir: sortDir,
      };
      if (search.trim()) params.search = search.trim();
      if (filter === 'Active') params.status = 'Active';
      else if (filter === 'Inactive') params.status = 'Inactive';
        else if (filter === 'Pending Identity Review') params.status = 'Pending Identity Review';
        else if (filter === 'Rejected') params.status = 'Rejected';
        if (eligibilityFilter === 'cash' || eligibilityFilter === 'credit') {
          params.eligibility = eligibilityFilter;
        }
      const res = await fetchCustomers(params);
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
    }, [pagination.currentPage, search, filter, eligibilityFilter, sortBy, sortDir, showToast]);

    useEffect(() => {
      loadMyTransfers();
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const visibleCustomers = useMemo(
      () => customersData.filter((customer) => matchesEligibilityFilter(customer, eligibilityFilter)),
      [customersData, eligibilityFilter]
    );
    const displayTotal = eligibilityFilter === 'all'
      ? totalRecords
      : (visibleCustomers.length < customersData.length
        ? visibleCustomers.length
        : totalRecords);

  const overdue = useOverdueView({
    subtitle: 'Overdue accounts assigned to you.',
    showCollector: true,
    onOpen: (row) => navigate(`/sales/customers/${row.customer_id}?from=customers`),
  });
  if (overdue.view) return overdue.view;

  return (
      <CustomerListShell
        title="Customers"
        count={displayTotal}
        headerActions={overdue.toggle}
        subtitle={`People and accounts you sell to in ${getUserAssignedLocation(currentUser)} — add new finds from the field, open a profile before logging a sale.`}
        loading={loading}
        loadingMessage="Loading customers..."
        hasRows={visibleCustomers.length > 0}
        pagination={pagination}
        emptyTitle="No customers found"
        emptyDescription="Adjust your search or filters, or add someone you met in the field."
        onEmptyAction={() => {
          setSearch('');
          setFilter('Active');
          setEligibilityFilter('all');
        }}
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
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              aria-label="Filter by status"
            >
              {[
                ['Active', 'Active'],
                ['Inactive', 'Inactive'],
                ['Pending Identity Review', 'Pending review'],
                ['Rejected', 'Rejected'],
                ['All', 'All statuses'],
              ].map(([value, label]) => (
                <option key={value} value={value}>{label}</option>
              ))}
            </select>
            <select
              className="filter-select"
              value={eligibilityFilter}
              onChange={(e) => setEligibilityFilter(e.target.value)}
              title="Account eligibility"
              aria-label="Filter by eligibility"
            >
              <option value="all">All eligibility</option>
              <option value="cash">Cash / Spot Cash</option>
              <option value="credit">Installment / Credit</option>
            </select>
          </>
        )}
        toolbarActions={(
          <>
            <button className="button" type="button" onClick={openAddCustomer}>
              Add Customer
            </button>
            <button
              className="button secondary"
              type="button"
              onClick={async () => {
                const next = !transfersPanelOpen;
                setTransfersPanelOpen(next);
                if (next) await loadMyTransfers();
              }}
              disabled={transfersLoading}
              title="Show or hide open branch transfer requests you submitted"
            >
              {transfersLoading
                ? 'Loading transfers…'
                : transfersPanelOpen
                  ? 'Hide branch transfers'
                  : `My branch transfers${openTransferCount ? ` (${openTransferCount})` : ''}`}
            </button>
          </>
        )}
        extras={(
          <>
            <FindExistingCustomerModal
              open={findModalOpen}
              onClose={() => {
                setFindModalOpen(false);
                loadMyTransfers();
              }}
              navigate={navigate}
              showToast={showToast}
            />
            <BranchTransferProgressModal
              open={progressOpen}
              transferId={progressTransferId}
              showToast={showToast}
              onClose={() => {
                persistOpenTransferId(null);
                setProgressOpen(false);
                loadMyTransfers();
              }}
              onOpenProfile={(customerId) => {
                persistOpenTransferId(null);
                setProgressOpen(false);
                navigate(`/sales/customers/${customerId}?from=customers`);
              }}
              onCorrectLocation={(transfer) => {
                setResubmitTransfer(transfer);
                setProgressOpen(false);
                setTransferFormOpen(true);
              }}
            />
            <BranchTransferRequestForm
              open={transferFormOpen}
              match={{
                customer_id: resubmitTransfer?.customer_id,
                customer_code: resubmitTransfer?.customer_code,
                first_name: resubmitTransfer?.first_name,
                last_name: resubmitTransfer?.last_name,
                branch_name: resubmitTransfer?.source_branch_name,
              }}
              receivingBranchId={receivingBranchId}
              receivingBranchLabel={receivingBranchLabel}
              mode="resubmit"
              busy={transferBusy}
              initialReason={resubmitTransfer?.reason || ''}
              initialLocation={resubmitTransfer ? {
                address_region: resubmitTransfer.address_region,
                address_province: resubmitTransfer.address_province,
                address_city: resubmitTransfer.address_city,
                address_barangay: resubmitTransfer.address_barangay,
                address_street: resubmitTransfer.address_street,
                latitude: resubmitTransfer.latitude,
                longitude: resubmitTransfer.longitude,
              } : null}
              showToast={showToast}
              onClose={() => setTransferFormOpen(false)}
              onSubmit={submitTransferResubmit}
            />
          </>
        )}
        aboveTable={transfersPanelOpen ? (
          <div className="panel" style={{ margin: '0 0 12px', padding: 12 }}>
            <div className="flex flex-wrap justify-between gap-2 items-center" style={{ marginBottom: 8 }}>
              <strong>My open branch transfers</strong>
              <button
                className="button ghost"
                type="button"
                style={{ padding: '2px 8px' }}
                onClick={loadMyTransfers}
                disabled={transfersLoading}
              >
                Refresh
              </button>
            </div>
            {openTransfers.length ? (
            <div className="corvex-table-wrapper">
              <table className="corvex-table">
                <thead>
                  <tr>
                      <th>Reference</th>
                    <th>Customer</th>
                      <th>From → To</th>
                    <th>Status</th>
                      <th>Updated</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                    {openTransfers.map((t) => {
                      const name = [t.first_name, t.last_name].filter(Boolean).join(' ')
                        || t.customer_code
                        || `Customer #${t.customer_id}`;
                      const ref = t.progress?.transfer_ref || `CBT-${t.transfer_id}`;
                      return (
                        <tr key={t.transfer_id}>
                          <td>{ref}</td>
                          <td>
                            <strong>{name}</strong>
                            {t.customer_code ? (
                              <div className="muted" style={{ fontSize: '0.75rem' }}>{t.customer_code}</div>
                            ) : null}
                          </td>
                          <td>
                            {(t.source_branch_name || '—')}
                            {' → '}
                            {(t.target_branch_name || '—')}
                          </td>
                          <td><StatusBadge status={t.status} /></td>
                          <td>{formatDisplayDate(t.updated_at || t.created_at)}</td>
                          <td className="table-actions">
                            <RowActionMenu
                              label={`Actions for ${ref}`}
                              items={[
                                {
                                  key: 'status',
                                  label: 'View status',
                                  onSelect: () => openTransferProgress(t.transfer_id),
                                },
                                ['Returned to SA', 'Needs Revision'].includes(String(t.status)) ? {
                                  key: 'correct',
                                  label: 'Correct location',
                                  onSelect: () => {
                                    setResubmitTransfer(t);
                                    setTransferFormOpen(true);
                                  },
                                } : null,
                              ].filter(Boolean)}
                            />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <EmptyState
                title="No open transfers"
                description="Cross-branch requests you submit will appear here until they are approved or rejected."
              />
            )}
          </div>
        ) : null}
        tableHead={(
          <tr>
            <SortableTh label="Customer" column="name" sortBy={sortBy} sortDir={sortDir} onSort={toggleSort} />
            <SortableTh label="Code" column="code" sortBy={sortBy} sortDir={sortDir} onSort={toggleSort} />
            <SortableTh label="Territory" column="territory" sortBy={sortBy} sortDir={sortDir} onSort={toggleSort} />
            <SortableTh label="Outstanding" column="outstanding" sortBy={sortBy} sortDir={sortDir} onSort={toggleSort} />
            <SortableTh label="Credit Limit" column="credit_limit" sortBy={sortBy} sortDir={sortDir} onSort={toggleSort} />
            <th>Eligibility</th>
            <SortableTh label="Status" column="status" sortBy={sortBy} sortDir={sortDir} onSort={toggleSort} />
            <th>Login account</th>
            <th>Actions</th>
          </tr>
        )}
      >
        {visibleCustomers.map((customer) => {
                    const code = formatCustomerDisplayId(customer);
                    return (
                      <tr
                        key={customer.customer_id}
                        className="clickable-row"
              onClick={() => navigate(`/sales/customers/${customer.customer_id}?from=customers`)}
                      >
                        <td>
                          <strong>{formatCustomerFullName(customer)}</strong>
                          {customer.branch_name ? (
                            <div className="muted" style={{ fontSize: '0.75rem' }}>{customer.branch_name}</div>
                          ) : null}
                        </td>
              <td>{code}</td>
              <td>{customer.territory_name || areaOrAddress(customer)}</td>
                        <td>{formatCurrency(customer.outstandingBalance ?? customer.activity?.outstanding_balance ?? 0)}</td>
              <td>{formatCurrency(customerCreditLimit(customer))}</td>
              <td>{accountEligibilityLabel(customer)}</td>
                        <td><StatusBadge status={customer.status} /></td>
                        <td><StatusBadge status={portalStatusLabel(customer)} /></td>
                        <td className="table-actions" onClick={(e) => e.stopPropagation()}>
                <RowActionMenu
                  label={`Actions for ${formatCustomerFullName(customer)}`}
                  items={customerRowItems(customer, { navigate, showToast })}
                />
                        </td>
                      </tr>
                    );
                  })}
      </CustomerListShell>
  );
}

export function CustomerDetailPage({
  customerId,
  parentContext,
  navigate,
  showToast,
}) {
    const currentUser = getCurrentUser();
    const isSalesAgent = [
      currentUser?.roleSlug,
      currentUser?.role,
      currentUser?.role?.slug,
      currentUser?.role?.name,
    ].some((value) => ['sales_staff', 'Sales Agent'].includes(String(value || '')));
  const [customer, setCustomer] = useState(null);
  const [loading, setLoading] = useState(true);
  const [creditReviewOpen, setCreditReviewOpen] = useState(false);
    const [latestCi, setLatestCi] = useState(null);
    const [inviteOpen, setInviteOpen] = useState(false);
    const [inviteEmail, setInviteEmail] = useState('');
    const [portalBusy, setPortalBusy] = useState(false);
    const [createdCredential, setCreatedCredential] = useState(null);
    const [resetPasswordOpen, setResetPasswordOpen] = useState(false);
    const [searchParams] = useSearchParams();
    const openInviteFromQuery = searchParams.get('invite') === '1';
    const openResetFromQuery = searchParams.get('reset') === '1';

  useEffect(() => {
      let cancelled = false;
    async function load() {
      setLoading(true);
        setLatestCi(null);
        setInviteOpen(false);
        setInviteEmail('');
        setCreatedCredential(null);
        setResetPasswordOpen(false);
      const res = await fetchCustomerById(customerId);
        if (cancelled) return;
        if (res.success && res.data) {
          setCustomer(res.data);
          if (openInviteFromQuery && customerPortalCanInvite(res.data)) {
            setInviteEmail(res.data.portal_email || '');
            setInviteOpen(true);
          }
          if (openResetFromQuery && !customerPortalCanInvite(res.data)) {
            setResetPasswordOpen(true);
          }
        } else {
          setCustomer(null);
        }
      setLoading(false);
        // CI result is secondary: load without blocking the detail view.
        const ciRes = await fetchSalesCreditInvestigations({});
        if (cancelled) return;
        const rows = Array.isArray(ciRes?.data) ? ciRes.data : [];
        const forCustomer = rows.filter((row) => String(row.customer_id) === String(customerId));
        const open = forCustomer.find((row) => ['Pending', 'Revision Requested'].includes(row.status));
        setLatestCi(open || forCustomer[0] || null);
    }
    load();
      return () => { cancelled = true; };
  }, [customerId, openInviteFromQuery, openResetFromQuery]);

    if (loading || !customer) {
    return (
        <CustomerDetailShell
          role={CUSTOMER_DETAIL_ROLES.sales}
          customer={customer}
          loading={loading}
          notFound={!loading && !customer}
          backLabel="Back to Customers"
          onBack={() => navigate('/sales/customers')}
      />
    );
  }

  const outstanding = money(customer.activity?.outstanding_balance || 0);
  const hasCredit = Boolean(customer.creditInfo);
  const creditLimit = money(customer.creditInfo?.credit_limit || 0);

    const ciStatus = latestCi?.status
      || (hasCredit && creditLimit > 0 ? 'Approved' : null);
    const ciApprovedLimit = ciStatus === 'Approved'
      ? money(latestCi?.approved_credit_limit ?? creditLimit)
      : 0;
    const ciAvailable = Math.max(0, ciApprovedLimit - outstanding);
    const ciDecidedAt = latestCi?.decided_at || customer.creditInfo?.approved_date || null;
    const ciDecidedBy = latestCi?.approved_by_name || customer.creditInfo?.approved_by_name || null;
    const lastBmDecision = Array.isArray(latestCi?.revision_history)
      ? [...latestCi.revision_history].reverse().find((entry) => entry?.event === 'bm_decision' && entry?.remarks)
      : null;
    const ciRevisionInstructions = latestCi?.decision_remarks || lastBmDecision?.remarks || null;
    const ciRejectionReason = latestCi?.rejection_reason || latestCi?.decision_remarks || null;
    const portalAccountStatus = portalStatusLabel(customer);
    const portalActive = portalAccountStatus === 'Active';
    const registeredEmail = String(customer.portal_email || '').trim();
    const isFirstCredit = !(hasCredit && creditLimit > 0);

    const backTo = parentContext === 'schedule'
      ? '/sales/schedule'
      : parentContext === 'log-sale'
        ? '/sales/log-sale'
        : '/sales/customers';

    const portalContent = (
      <div className="portal-login-account">
        <h4 className="subsection-title" style={{ marginTop: 0 }}>Customer login account</h4>
        <p className="muted" style={{ marginTop: 0 }}>
          Create a Customer login with a unique @corvex.ph email. The temporary password is shown once. Cash sales can continue without a login.
        </p>
        <DetailRowsTable
          dense
          rows={[
            { label: 'Login email', value: registeredEmail || 'No email on file' },
            { label: 'Role', value: 'Customer' },
            { label: 'Login account', value: <StatusBadge status={portalAccountStatus} /> },
          ]}
        />
        {!portalActive ? (
          <div style={{ marginTop: 10 }}>
            {customer.status !== 'Active' ? (
              <p className="muted" style={{ marginBottom: 0 }}>
                Create the login after this customer record is Active.
              </p>
            ) : !inviteOpen ? (
              <button
                className="button secondary"
                type="button"
                style={{ minHeight: 44 }}
                disabled={portalBusy}
                onClick={() => {
                  setInviteEmail(registeredEmail);
                  setInviteOpen(true);
                }}
              >
                Create login account
              </button>
            ) : (
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label htmlFor="portal-invite-email">
                  Login email
                </label>
                <div className="flex flex-wrap gap-2">
                  <input
                    id="portal-invite-email"
                    type="email"
                    className="customer-reg-grow-input"
                    value={inviteEmail}
                    disabled={portalBusy || (Boolean(registeredEmail) && /^[^\s@]+@corvex\.ph$/i.test(registeredEmail))}
                    readOnly={Boolean(registeredEmail) && /^[^\s@]+@corvex\.ph$/i.test(registeredEmail)}
                    onChange={(e) => setInviteEmail(e.target.value)}
                    placeholder="name@corvex.ph"
                    autoComplete="off"
                  />
                  <button
                    className="button"
                    type="button"
                    style={{ minHeight: 44 }}
                    disabled={portalBusy || !String(inviteEmail || '').trim()}
                    onClick={async () => {
                      const email = String(inviteEmail || '').trim().toLowerCase();
                      if (!email) {
                        showToast?.('Enter a login email first.', 'error');
                        return;
                      }
                      if (!/^[^\s@]+@corvex\.ph$/.test(email)) {
                        showToast?.('Login email must end in @corvex.ph.', 'error');
                        return;
                      }
                      setPortalBusy(true);
                      if (!registeredEmail || registeredEmail.toLowerCase() !== email) {
                        const saveRes = await updateCustomer(customer.customer_id, { portal_email: email });
                        if (!saveRes.success) {
                          setPortalBusy(false);
                          showToast?.(saveRes.message || 'Could not save the login email.', 'error');
                          return;
                        }
                      }
                      const loginRes = await createCustomerLoginAccount(customer.customer_id, email);
                      setPortalBusy(false);
                      if (loginRes.success) {
                        showToast?.(loginRes.message || 'Customer login created.', 'success');
                        setInviteOpen(false);
                        setInviteEmail('');
                        setCreatedCredential({
                          customer: { ...customer, portal_email: loginRes.portal?.email || email },
                          credential: loginRes.initialCredential,
                        });
                        const refreshed = await fetchCustomerById(customerId);
                        if (refreshed.success && refreshed.data) setCustomer(refreshed.data);
                      } else {
                        showToast?.(loginRes.message || 'Could not create the login account.', 'error');
                        const refreshed = await fetchCustomerById(customerId);
                        if (refreshed.success && refreshed.data) setCustomer(refreshed.data);
                      }
                    }}
                  >
                    {portalBusy ? 'Creating…' : 'Create login account'}
                  </button>
                  <button
                    className="button secondary"
                    type="button"
                    style={{ minHeight: 44 }}
                    disabled={portalBusy}
                    onClick={() => {
                      setInviteOpen(false);
                      setInviteEmail('');
                    }}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </div>
        ) : (
          <div style={{ marginTop: 10 }}>
            <p className="muted" style={{ marginTop: 0 }}>
              This customer signs in with the login email and password. Issue a temporary password only if they cannot sign in.
            </p>
            <button
              className="button secondary"
              type="button"
              style={{ minHeight: 44 }}
              onClick={() => setResetPasswordOpen(true)}
            >
              Issue temporary password
            </button>
          </div>
        )}
        {customer.id_photo ? (
          <div style={{ marginTop: 12 }}>
            <p className="muted" style={{ marginBottom: 4, fontSize: 12 }}>ID Photo</p>
            <a href={customer.id_photo} target="_blank" rel="noreferrer">
              <img
                src={customer.id_photo}
                alt="Government ID"
                style={{ maxWidth: 200, maxHeight: 130, borderRadius: 6, border: '1px solid #E2E8F0' }}
              />
            </a>
          </div>
        ) : null}
        </div>
    );

    const creditExtra = (
      <div>
        <h4 className="subsection-title" style={{ marginTop: 0 }}>Credit Investigation</h4>
        <p className="muted" style={{ marginTop: 0 }}>Limits are set by Branch Manager.</p>
        <DetailRowsTable
          dense
          rows={[
            {
              label: 'CI Status',
              value: ciStatus ? <StatusBadge status={ciStatus} /> : 'No credit review on file',
            },
            ...(latestCi?.ci_id ? [
              { label: 'CI Reference', value: `CI #${latestCi.ci_id}` },
            ] : []),
            ...(ciStatus === 'Approved' ? [
              ...(ciDecidedAt ? [{ label: 'Approved On', value: formatDisplayDate(ciDecidedAt) }] : []),
              ...(ciDecidedBy ? [{ label: 'Approved By', value: ciDecidedBy }] : []),
            ] : []),
            ...(ciStatus === 'Rejected' ? [
              { label: 'Rejection Reason', value: ciRejectionReason || 'No reason recorded.' },
              ...(ciDecidedAt ? [{ label: 'Decided On', value: formatDisplayDate(ciDecidedAt) }] : []),
              ...(ciDecidedBy ? [{ label: 'Decided By', value: ciDecidedBy }] : []),
            ] : []),
            ...(ciStatus === 'Revision Requested' ? [
              { label: 'Revision Instructions', value: ciRevisionInstructions || 'No instructions provided.' },
            ] : []),
            ...(ciStatus === 'Pending' ? [
              { label: 'Next Step', value: 'Awaiting Branch Manager decision.' },
            ] : []),
            {
              label: 'Payment Due Day',
              value: (() => {
                const dueDay = normalizePaymentDueDay(
                  customer.creditInfo?.payment_due_day
                  ?? customer.payment_due_day
                  ?? customer.credit_info?.payment_due_day
                );
                if (dueDay != null) return formatEveryNthOfMonth(dueDay);
                if (customerCreditLimit(customer) > 0) {
                  return 'Not set — BM sets on CI approve';
                }
                return 'Not applicable';
              })(),
            },
          ]}
        />
        {latestCi?.ci_id && ['Pending', 'Revision Requested'].includes(ciStatus) ? (
          <div style={{ marginTop: 10 }}>
          <button
            className="button secondary"
            type="button"
              style={{ minHeight: 44 }}
              onClick={() => navigate(`/sales/credit-investigations/${latestCi.ci_id}`)}
          >
              {ciStatus === 'Revision Requested' ? 'Open CI to Revise' : 'View CI'}
          </button>
        </div>
        ) : null}
        </div>
    );

    const statusNotes = (
      <>
        {customer.status === 'Pending Identity Review' ? (
          <p className="muted" style={{ margin: '8px 0 0' }}>
            {(customer.registration_profile_json?.hold_reason === 'territory_exception'
              || customer.registration_profile_json?.territory_outside_review
              || customer.territory_override_note)
              ? 'Waiting for Branch Manager territory exception review — cash sales stay blocked until approved.'
              : 'Pending Identity Review — Branch Manager must approve before cash sales or credit requests.'}
          </p>
        ) : null}
        {customer.status === 'Rejected' ? (
          <div style={{ marginTop: 8 }}>
            <p className="muted" style={{ margin: '0 0 8px' }}>
              Registration declined (Rejected)
              {customer.identity_review_note ? ` — ${customer.identity_review_note}` : ''}.
              Fix address/territory and resubmit for Branch Manager review. Do not create a new customer.
            </p>
            <button
              className="button"
              type="button"
              style={{ minHeight: 44 }}
              onClick={() => navigate(`/sales/customers/${customer.customer_id}/edit?resubmitReview=1`)}
            >
              Fix &amp; resubmit for review
            </button>
            </div>
        ) : null}
      </>
    );

    const primaryActions = [
      {
        key: 'edit',
        label: 'Edit',
        variant: 'secondary',
        onClick: () => navigate(`/sales/customers/${customer.customer_id}/edit`),
      },
      customer.status === 'Active'
        ? {
          key: 'log-sale',
          label: 'Log a Sale',
          onClick: () => navigate(`/sales/log-sale/${customer.customer_id}`),
        }
        : null,
    ].filter(Boolean);

    return (
      <>
        <CustomerDetailShell
          role={CUSTOMER_DETAIL_ROLES.sales}
          customer={customer}
          backLabel="Back"
          onBack={() => navigate(backTo)}
          primaryActions={primaryActions}
          footerExtra={customer.status === 'Active' ? (
        <button
          className="button secondary"
          type="button"
              style={{ minHeight: 44 }}
              onClick={() => setCreditReviewOpen(true)}
        >
              {hasCredit && creditLimit > 0 ? 'Apply for higher credit' : 'Apply for Credit'}
        </button>
          ) : null}
          overview={(
            <>
              <OverviewPanel
                role={CUSTOMER_DETAIL_ROLES.sales}
                customer={customer}
                eligibilityLabel={accountEligibilityLabel(customer)}
                portalContent={portalContent}
              />
              {statusNotes}
            </>
          )}
          money={(
            <MoneyPanel
              role={CUSTOMER_DETAIL_ROLES.sales}
              customer={customer}
              creditExtra={creditExtra}
            />
          )}
          activity={(
            <ActivityPanel
              role={CUSTOMER_DETAIL_ROLES.sales}
              customer={customer}
              supervisionLinks={!isSalesAgent ? (
        <button
          className="button secondary"
          type="button"
                  style={{ minHeight: 44 }}
                  onClick={() => navigate(`/sales/payment-history?customerId=${customer.customer_id}`)}
        >
          View Payment History
        </button>
              ) : null}
            />
          )}
          location={(
            <LocationPanel
              role={CUSTOMER_DETAIL_ROLES.sales}
              customer={customer}
              showToast={showToast}
              onCustomerUpdated={(patch) => {
                setCustomer((prev) => (prev ? { ...prev, ...patch } : prev));
              }}
              onEditAddress={() => navigate(`/sales/customers/${customer.customer_id}/edit`)}
              onNavigate={() => handleCustomerNavigate(customer, showToast)}
            />
          )}
        />

      {createdCredential?.credential?.temporaryPassword ? (
        <CustomerCredentialNotice
          customer={createdCredential.customer}
          credential={createdCredential.credential}
          title="Customer Login Created"
          onClose={() => setCreatedCredential(null)}
        />
      ) : null}
      {resetPasswordOpen ? (
        <TemporaryPortalPasswordModal
          customer={customer}
          showToast={showToast}
          onClose={() => setResetPasswordOpen(false)}
        />
      ) : null}

      <CreditReviewRequestModal
        open={creditReviewOpen}
        customer={customer}
          isFirstCredit={isFirstCredit}
          defaultReason={isFirstCredit ? 'First installment' : 'Need higher limit'}
        onClose={() => setCreditReviewOpen(false)}
        showToast={showToast}
          onSubmitted={async (ciId) => {
          setCreditReviewOpen(false);
            const refreshed = await fetchCustomerById(customerId);
            if (refreshed.success && refreshed.data) setCustomer(refreshed.data);
          if (ciId) navigate(`/sales/credit-investigations/${ciId}`);
          else navigate('/sales/credit-investigations');
        }}
      />
      </>
  );
}
