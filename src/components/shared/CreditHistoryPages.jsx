import { Pagination } from '../shared/Pagination';
import { useServerPagination, DEFAULT_PAGE_SIZE } from '../../hooks/usePagination';
import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useLocation } from 'react-router-dom';
import {
  getCreditHistory,
  getCreditHistoryById,
  logPaymentProofAccess,
  requestPaymentVoidCorrection,
} from '../../api/reportsService';
import { EmptyState } from '../shared/EmptyState';
import { LoadingState } from '../shared/LoadingState';
import { StatusBadge } from '../StatusBadge';
import { RowActionMenu } from './RowActionMenu';
import { ProofLightbox } from './ProofLightbox';
import { formatCurrency, formatDisplayDate } from '../../utils/formatters.js';
import { downloadPdf } from '../../utils/dataExport.js';
import {
  copyText,
  invoiceDiscountLabel,
  parsePaymentRemarks,
  paymentSourceLabel,
  paymentStatus,
  paymentWhen,
  receivedByLabel,
  receivedByRole,
} from './paymentHistoryHelpers.js';
import { NavIcon } from '../../navIcons';

function dash(value) {
  return value == null || value === '' ? '—' : String(value);
}

function buildListQuery({
  customerFilterId,
  statusFilter,
  dateFrom,
  dateTo,
  search,
  methodFilter,
  sourceFilter,
  receivedBy,
  sort,
  sortDir,
  page,
  limit,
}) {
  const params = new URLSearchParams();
  if (customerFilterId) params.set('customerId', String(customerFilterId));
  if (statusFilter && statusFilter !== 'All') params.set('status', statusFilter);
  if (dateFrom) params.set('from', dateFrom);
  if (dateTo) params.set('to', dateTo);
  if (search.trim()) params.set('q', search.trim());
  if (methodFilter && methodFilter !== 'All') params.set('method', methodFilter);
  if (sourceFilter && sourceFilter !== 'All') params.set('source', sourceFilter);
  if (receivedBy?.trim()) params.set('received_by', receivedBy.trim());
  if (sort && sort !== 'date') params.set('sort', sort);
  if (sortDir && sortDir !== 'desc') params.set('sort_dir', sortDir);
  if (page && page > 1) params.set('page', String(page));
  if (limit && limit !== DEFAULT_PAGE_SIZE) params.set('limit', String(limit));
  const qs = params.toString();
  return qs ? `?${qs}` : '';
}

function RoleBadge({ role }) {
  if (!role) return null;
  return <span className="role-inline-badge">{role}</span>;
}

function CopyableStack({ primary, secondary }) {
  return (
    <div className="copyable-stack">
      <button
        type="button"
        className="button ghost copyable-stack__primary"
        title="Copy receipt"
        onClick={async (e) => {
          e.stopPropagation();
          if (primary) await copyText(primary);
        }}
      >
        {primary || '—'}
      </button>
      {secondary ? (
        <button
          type="button"
          className="button ghost copyable-stack__secondary muted"
          title="Copy invoice"
          onClick={async (e) => {
            e.stopPropagation();
            await copyText(secondary);
          }}
        >
          {secondary}
        </button>
      ) : null}
    </div>
  );
}

function buildPaymentHistoryPdfRows(record) {
  if (!record) return [];
  const remarks = parsePaymentRemarks(record);
  return [
    { Field: 'Customer', Value: dash(record.customer_name) },
    { Field: 'Customer Code', Value: dash(record.customer_code) },
    { Field: 'Branch', Value: dash(record.branch_name) },
    { Field: 'Receipt', Value: dash(record.receipt_number) },
    { Field: 'Invoice', Value: dash(record.invoice_number) },
    { Field: 'Original Invoice Amount', Value: formatCurrency(record.original_total_amount ?? record.invoice_amount) },
    { Field: 'Discount', Value: dash(invoiceDiscountLabel(record)) },
    { Field: 'Final / Invoice Amount', Value: formatCurrency(record.final_obligation ?? record.invoice_amount) },
    { Field: 'Previous Outstanding', Value: formatCurrency(record.previous_balance) },
    { Field: 'Amount Paid', Value: formatCurrency(record.payment_amount) },
    { Field: 'Remaining Balance', Value: formatCurrency(record.remaining_balance) },
    { Field: 'Payment Status', Value: dash(paymentStatus(record)) },
    { Field: 'Payment Date', Value: paymentWhen(record) },
    { Field: 'Payment Method', Value: dash(record.payment_method) },
    { Field: 'Source', Value: dash(paymentSourceLabel(record)) },
    { Field: 'Received By', Value: `${receivedByLabel(record)}${receivedByRole(record) ? ` (${receivedByRole(record)})` : ''}` },
    { Field: 'Reference', Value: dash(remarks.referenceNumber) },
    ...('collection_notes' in record
      ? [{ Field: 'Remarks', Value: dash(remarks.freeText || remarks.raw) }]
      : []),
  ];
}

function downloadPaymentHistoryPdf(record, showToast) {
  try {
    const rows = buildPaymentHistoryPdfRows(record);
    if (!rows.length) {
      showToast?.('Nothing to export.', 'error');
      return false;
    }
    const ref = record.receipt_number || record.invoice_number || record.credit_id || 'record';
    const ok = downloadPdf(rows, {
      filename: `payment-history-${ref}.pdf`,
      title: 'Payment History Record',
      subtitle: `${record.customer_name || 'Customer'}${record.receipt_number ? ` · ${record.receipt_number}` : ''}`,
    });
    if (ok) {
      showToast?.('Payment record exported as PDF.', 'success');
      return true;
    }
    showToast?.('Unable to generate PDF.', 'error');
    return false;
  } catch (err) {
    console.error('[PaymentHistory] PDF export failed:', err);
    showToast?.('Unable to generate PDF.', 'error');
    return false;
  }
}

function downloadPaymentReceiptPdf(record, showToast) {
  try {
    const rows = buildPaymentHistoryPdfRows(record);
    if (!rows.length) {
      showToast?.('Nothing to export.', 'error');
      return false;
    }
    const ref = record.receipt_number || record.invoice_number || record.credit_id || 'receipt';
    const ok = downloadPdf(rows, {
      filename: `receipt-${ref}.pdf`,
      title: 'Official Payment Receipt',
      subtitle: [record.receipt_number, record.customer_name].filter(Boolean).join(' · ') || undefined,
      columns: [
        { key: 'Field', label: 'Field' },
        { key: 'Value', label: 'Value' },
      ],
    });
    if (ok) {
      showToast?.('Receipt exported as PDF.', 'success');
      return true;
    }
    showToast?.('Unable to generate receipt PDF.', 'error');
    return false;
  } catch (err) {
    console.error('[PaymentHistory] Receipt PDF export failed:', err);
    showToast?.('Unable to generate receipt PDF.', 'error');
    return false;
  }
}

function downloadPaymentHistoryListPdf(records, showToast, { title, subtitle, hideCustomer = false } = {}) {
  try {
    if (!records?.length) {
      showToast?.('Nothing to export.', 'error');
      return false;
    }
    const rows = records.map((record) => ({
      ...(hideCustomer ? {} : {
        Customer: dash(record.customer_name),
        Code: dash(record.customer_code),
      }),
      Receipt: dash(record.receipt_number),
      Invoice: dash(record.invoice_number),
      Paid: formatCurrency(record.payment_amount),
      Remaining: formatCurrency(record.remaining_balance),
      Method: dash(record.payment_method),
      Source: dash(paymentSourceLabel(record)),
      'Received By': dash(receivedByLabel(record)),
      Role: dash(receivedByRole(record)),
      Status: dash(paymentStatus(record)),
      Date: paymentWhen(record),
    }));
    const ok = downloadPdf(rows, {
      filename: 'payment-history.pdf',
      title: title || 'Payment History',
      subtitle: subtitle || `${records.length} record(s)`,
    });
    if (ok) {
      showToast?.('Payment history exported as PDF.', 'success');
      return true;
    }
    showToast?.('Unable to generate PDF.', 'error');
    return false;
  } catch (err) {
    console.error('[PaymentHistory] list PDF export failed:', err);
    showToast?.('Unable to generate PDF.', 'error');
    return false;
  }
}

/**
 * Shared Payment History ledger for Sales, Branch Manager, and the customer portal.
 * Customer variant stays on the signed-in account and hides branch-wide actions.
 */
export function CreditHistoryListPage({
  navigate,
  basePath = '/branch-manager/credit-history',
  customerBasePath = null,
  showToast,
  variant = 'operations',
  fetchList = getCreditHistory,
  fetchDetail = getCreditHistoryById,
  // Embedded in a host page (OM Payments & Ledger tab): hide only this page's own title
  // block and keep the URL synced on `syncPath` (+ `syncParams`, e.g. tab=payments).
  embedded = false,
  syncPath = null,
  syncParams = null,
}) {
  const location = useLocation();
  const isSales = variant === 'sales';
  const isCustomer = variant === 'customer';
  const pageTitle = isCustomer || isSales ? 'Payment History' : 'Branch Payment History';
  const pageSubtitle = isCustomer
    ? 'Payments recorded on your account, including receipts, remaining balances, and who received them.'
    : isSales
      ? 'Payments recorded for customers assigned to you.'
      : 'Confirmed payments recorded for customers in this branch.';

  const resolvedCustomerBase = customerBasePath
    || (isSales ? '/sales/customers' : basePath.replace(/\/credit-history$/, '/customers'));

  const initial = useMemo(() => {
    const params = new URLSearchParams(location.search);
    return {
      customerId: isCustomer ? '' : (params.get('customerId') || params.get('customer_id') || ''),
      status: params.get('status') || 'All',
      from: params.get('from') || '',
      to: params.get('to') || '',
      q: params.get('q') || '',
      method: params.get('method') || 'All',
      source: params.get('source') || 'All',
      receivedBy: params.get('received_by') || '',
      sort: params.get('sort') || 'date',
      sortDir: params.get('sort_dir') || 'desc',
      limit: Number(params.get('limit')) || DEFAULT_PAGE_SIZE,
    };
  }, [location.search, isCustomer]);

  const [records, setRecords] = useState([]);
  const [summary, setSummary] = useState({
    total_collected: 0,
    total_outstanding: 0,
    overdue_count: 0,
    filtered_count: 0,
  });
  const [totalRecords, setTotalRecords] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [search, setSearch] = useState(initial.q);
  const [searchDraft, setSearchDraft] = useState(initial.q);
  const [statusFilter, setStatusFilter] = useState(initial.status);
  const [dateFrom, setDateFrom] = useState(initial.from);
  const [dateTo, setDateTo] = useState(initial.to);
  const [methodFilter, setMethodFilter] = useState(initial.method);
  const [sourceFilter, setSourceFilter] = useState(initial.source);
  const [receivedBy, setReceivedBy] = useState(initial.receivedBy);
  const [receivedByDraft, setReceivedByDraft] = useState(initial.receivedBy);
  const [sort, setSort] = useState(initial.sort);
  const [sortDir, setSortDir] = useState(initial.sortDir);
  const [pageSize, setPageSize] = useState(initial.limit);
  const [customerFilterId, setCustomerFilterId] = useState(initial.customerId);
  const [customerFilterName, setCustomerFilterName] = useState('');
  const [reloadToken, setReloadToken] = useState(0);
  const [activeModal, setActiveModal] = useState(null);

  useEffect(() => {
    setCustomerFilterId(isCustomer ? '' : initial.customerId);
    setStatusFilter(initial.status || 'All');
    setDateFrom(initial.from || '');
    setDateTo(initial.to || '');
    setSearch(initial.q || '');
    setSearchDraft(initial.q || '');
    setMethodFilter(initial.method || 'All');
    setSourceFilter(initial.source || 'All');
    setReceivedBy(initial.receivedBy || '');
    setReceivedByDraft(initial.receivedBy || '');
    setSort(initial.sort || 'date');
    setSortDir(initial.sortDir || 'desc');
    setPageSize(initial.limit || DEFAULT_PAGE_SIZE);
  }, [initial, isCustomer]);

  useEffect(() => {
    const timer = setTimeout(() => {
      if (searchDraft !== search) setSearch(searchDraft);
    }, 350);
    return () => clearTimeout(timer);
  }, [searchDraft, search]);

  useEffect(() => {
    const timer = setTimeout(() => {
      if (receivedByDraft !== receivedBy) setReceivedBy(receivedByDraft);
    }, 350);
    return () => clearTimeout(timer);
  }, [receivedByDraft, receivedBy]);

  const filterKey = `${customerFilterId}|${statusFilter}|${dateFrom}|${dateTo}|${search}|${methodFilter}|${sourceFilter}|${receivedBy}|${sort}|${sortDir}|${pageSize}|${reloadToken}`;
  const pagination = useServerPagination({
    totalRecords,
    pageSize,
    resetKey: filterKey,
  });

  const syncUrl = (next) => {
    const qs = buildListQuery(next);
    if (embedded && syncPath) {
      const merged = new URLSearchParams(syncParams || '');
      new URLSearchParams(qs).forEach((value, key) => merged.append(key, value));
      const mergedQs = merged.toString();
      navigate(`${syncPath}${mergedQs ? `?${mergedQs}` : ''}`, { replace: true });
      return;
    }
    navigate(`${basePath}${qs}`, { replace: true });
  };

  useEffect(() => {
    syncUrl({
      customerFilterId,
      statusFilter,
      dateFrom,
      dateTo,
      search,
      methodFilter,
      sourceFilter,
      receivedBy,
      sort,
      sortDir,
      page: pagination.currentPage,
      limit: pageSize,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- URL sync from filter state only
  }, [customerFilterId, statusFilter, dateFrom, dateTo, search, methodFilter, sourceFilter, receivedBy, sort, sortDir, pagination.currentPage, pageSize]);

  useEffect(() => {
    async function load() {
      setLoading(true);
      setError(null);
      const result = await fetchList({
        customer_id: isCustomer ? undefined : (customerFilterId || undefined),
        payment_status: statusFilter !== 'All' ? statusFilter : undefined,
        date_from: dateFrom || undefined,
        date_to: dateTo || undefined,
        q: search.trim() || undefined,
        payment_method: methodFilter !== 'All' ? methodFilter : undefined,
        payment_source: sourceFilter !== 'All' ? sourceFilter : undefined,
        received_by: receivedBy.trim() || undefined,
        sort,
        sort_dir: sortDir,
        page: pagination.currentPage,
        limit: pageSize,
      });
      if (result.success) {
        const nextRows = result.data || [];
        setRecords(nextRows);
        setTotalRecords(Number(result.pagination?.total) || nextRows.length || 0);
        setSummary({
          total_collected: Number(result.summary?.total_collected) || 0,
          total_outstanding: Number(result.summary?.total_outstanding) || 0,
          overdue_count: Number(result.summary?.overdue_count) || 0,
          filtered_count: Number(result.summary?.filtered_count ?? result.pagination?.total) || nextRows.length || 0,
        });
        if (customerFilterId && nextRows[0]?.customer_name) {
          setCustomerFilterName(nextRows[0].customer_name);
        } else if (!customerFilterId) {
          setCustomerFilterName('');
        }
      } else {
        setError(result.message || 'Failed to load payment history.');
        setRecords([]);
        setTotalRecords(0);
        showToast?.(result.message || 'Failed to load payment history', 'error');
      }
      setLoading(false);
    }
    load();
  }, [
    customerFilterId, statusFilter, dateFrom, dateTo, search, methodFilter, sourceFilter, receivedBy,
    sort, sortDir, pagination.currentPage, pageSize, reloadToken, showToast, fetchList, isCustomer,
  ]);

  const clearCustomerFilter = () => {
    setCustomerFilterId('');
    setCustomerFilterName('');
  };

  const resetFilters = () => {
    setCustomerFilterId('');
    setCustomerFilterName('');
    setStatusFilter('All');
    setDateFrom('');
    setDateTo('');
    setSearch('');
    setSearchDraft('');
    setMethodFilter('All');
    setSourceFilter('All');
    setReceivedBy('');
    setReceivedByDraft('');
    setSort('date');
    setSortDir('desc');
  };

  const openDetailsModal = (record) => {
    if (!record?.credit_id) return;
    setActiveModal({ type: 'details', record });
  };

  const openReceiptModal = (record) => {
    if (!record?.credit_id) return;
    setActiveModal({ type: 'receipt', record });
  };

  const closeActiveModal = () => setActiveModal(null);

  const openCustomer = (customerId) => {
    if (!customerId) return;
    if (isSales) {
      navigate(`${resolvedCustomerBase}/${customerId}?from=customers`);
      return;
    }
    navigate(`${resolvedCustomerBase}/${customerId}`);
  };

  const toggleSort = (key) => {
    if (sort === key) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSort(key);
      setSortDir(key === 'date' ? 'desc' : 'asc');
    }
  };

  const sortHint = (key) => (sort === key ? (sortDir === 'asc' ? ' ▲' : ' ▼') : '');

  const exportPaymentHistoryPdf = async () => {
    const baseParams = {
      customer_id: isCustomer ? undefined : (customerFilterId || undefined),
      payment_status: statusFilter !== 'All' ? statusFilter : undefined,
      date_from: dateFrom || undefined,
      date_to: dateTo || undefined,
      q: search.trim() || undefined,
      payment_method: methodFilter !== 'All' ? methodFilter : undefined,
      payment_source: sourceFilter !== 'All' ? sourceFilter : undefined,
      received_by: receivedBy.trim() || undefined,
      sort,
      sort_dir: sortDir,
      limit: 500,
    };
    // Walk every page so the PDF includes the full filtered set, not one screenful.
    const rows = [];
    let page = 1;
    let totalPages = 1;
    let usedFallback = false;
    while (page <= totalPages && page <= 200) {
      const exportRes = await fetchList({ ...baseParams, page });
      if (!exportRes.success) {
        usedFallback = true;
        break;
      }
      const batch = exportRes.data || [];
      rows.push(...batch);
      const reportedPages = Number(exportRes.pagination?.totalPages || exportRes.meta?.totalPages || 1);
      totalPages = Number.isFinite(reportedPages) && reportedPages > 0 ? reportedPages : 1;
      if (!batch.length) break;
      page += 1;
    }
    const exportRowsData = usedFallback || !rows.length ? records : rows;
    downloadPaymentHistoryListPdf(exportRowsData, showToast, {
      title: isCustomer || isSales ? 'Payment History' : 'Branch Payment History',
      subtitle: `Exports ${exportRowsData.length} filtered record${exportRowsData.length === 1 ? '' : 's'}`,
      hideCustomer: isCustomer,
    });
  };

  const [ledgerTabActionsEl, setLedgerTabActionsEl] = useState(null);
  useEffect(() => {
    if (!embedded) {
      setLedgerTabActionsEl(null);
      return undefined;
    }
    setLedgerTabActionsEl(document.getElementById('om-ledger-tab-actions'));
    return undefined;
  }, [embedded]);

  if (loading && !records.length && !error) return <LoadingState message="Loading payment history…" />;
  if (error && !records.length) {
    return (
      <EmptyState
        title="Unable to load payment history"
        description={error}
        actionLabel="Retry"
        onAction={() => setReloadToken((n) => n + 1)}
      />
    );
  }

  const exportPdfButton = (
    <button
      className="button secondary"
      type="button"
      disabled={!summary.filtered_count}
      onClick={exportPaymentHistoryPdf}
    >
      Export PDF
    </button>
  );

  return (
    <div className="page">
      <section className="panel content-panel relative overflow-hidden">
        {embedded && ledgerTabActionsEl
          ? createPortal(exportPdfButton, ledgerTabActionsEl)
          : null}

        {!embedded || customerFilterId ? (
          <div className="list-section-header payment-history-panel-header">
            <div>
              {!embedded ? (
                <>
                  <h3>
                    {pageTitle}
                    <span className="text-ink/70">
                      {' '}
                      (
                      {totalRecords}
                      )
                    </span>
                  </h3>
                  <p className="muted" style={{ marginTop: 4, marginBottom: 0 }}>{pageSubtitle}</p>
                  {isCustomer ? (
                    <p style={{ marginTop: 8, marginBottom: 0, display: 'flex', flexWrap: 'wrap', gap: '4px 16px' }}>
                      <span><span className="muted">Total paid</span> <strong className="tabular-nums">{formatCurrency(summary.total_collected)}</strong></span>
                      <span><span className="muted">Outstanding balance</span> <strong className="tabular-nums">{formatCurrency(summary.total_outstanding)}</strong></span>
                    </p>
                  ) : null}
                </>
              ) : null}
              {!isCustomer && customerFilterId ? (
                <p className="muted" style={{ marginTop: embedded ? 0 : 8, marginBottom: embedded ? 0 : undefined }}>
                  Filtered to {customerFilterName || `customer #${customerFilterId}`}
                  {' · '}
                  <button className="button ghost" type="button" style={{ padding: 0, minHeight: 0 }} onClick={clearCustomerFilter}>
                    Clear customer filter
                  </button>
                </p>
              ) : null}
            </div>
            {!embedded ? (
              <div className="list-section-actions payment-history-panel-actions">
                {exportPdfButton}
              </div>
            ) : null}
          </div>
        ) : null}

        <div className="list-section-toolbar payment-history-toolbar">
          <div className="list-section-controls payment-history-filters payment-history-filters--toolbar">
            <label className="filter-field payment-filter-search payment-filter-field--icon">
              <span className="sr-only">Search</span>
              <span className="payment-filter-search-control">
                <NavIcon name="search" className="nav-svg payment-filter-search-icon" />
                <input
                  className="filter-input search"
                  type="search"
                  placeholder={isCustomer ? 'Receipt, invoice, reference…' : 'Customer, receipt, invoice, reference…'}
                  value={searchDraft}
                  onChange={(e) => setSearchDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') setSearch(searchDraft);
                  }}
                />
              </span>
            </label>
            <label className="filter-field payment-filter-status payment-filter-field--icon">
              <span className="sr-only">Status</span>
              <select
                className="filter-select"
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
              >
                {['All', 'Paid', 'Partial', 'Overdue', 'Pending', 'Void'].map((status) => (
                  <option key={status} value={status}>{status === 'All' ? 'All statuses' : status}</option>
                ))}
              </select>
            </label>
            <label className="filter-field payment-filter-source payment-filter-field--icon">
              <span className="sr-only">Source</span>
              <select
                className="filter-select"
                value={sourceFilter}
                onChange={(e) => setSourceFilter(e.target.value)}
              >
                <option value="All">All sources</option>
                <option value="spot_cash">Spot Cash (at sale)</option>
                <option value="installment">Installment collection</option>
                <option value="field">Field collection</option>
              </select>
            </label>
            <label className="filter-field payment-filter-received">
              <input
                className="filter-input"
                type="search"
                placeholder="Received by…"
                value={receivedByDraft}
                onChange={(e) => setReceivedByDraft(e.target.value)}
              />
            </label>
            <label className="filter-field payment-filter-from payment-filter-field--inline">
              <span className="muted">From</span>
              <input
                className="filter-input"
                type="date"
                value={dateFrom}
                onChange={(e) => setDateFrom(e.target.value)}
              />
            </label>
            <label className="filter-field payment-filter-to payment-filter-field--inline">
              <span className="muted">To</span>
              <input
                className="filter-input"
                type="date"
                value={dateTo}
                onChange={(e) => setDateTo(e.target.value)}
              />
            </label>
            <div className="payment-history-filter-actions" role="group" aria-label="Filter actions">
              <button className="button secondary" type="button" onClick={() => setSearch(searchDraft)}>
                Search
              </button>
              <button className="button secondary" type="button" onClick={resetFilters}>
                Reset filters
              </button>
            </div>
          </div>
        </div>

        {loading ? <LoadingState message="Refreshing…" /> : null}

        {!loading && records.length ? (
          <>
            <div className="corvex-table-wrapper payment-history-table-wrap">
              <table className="corvex-table payment-history-table">
              <thead>
                <tr>
                  {isCustomer ? null : <th>Customer</th>}
                    <th>Receipt / Invoice</th>
                    <th className="is-money">
                      <button type="button" className="th-sort" onClick={() => toggleSort('paid')}>
                        Paid{sortHint('paid')}
                      </button>
                    </th>
                    <th className="is-money">
                      <button type="button" className="th-sort" onClick={() => toggleSort('remaining')}>
                        Remaining{sortHint('remaining')}
                      </button>
                    </th>
                    <th>Method</th>
                    <th>Source</th>
                    <th>Received by</th>
                    <th>
                      <button type="button" className="th-sort" onClick={() => toggleSort('status')}>
                        Status{sortHint('status')}
                      </button>
                    </th>
                    <th>
                      <button type="button" className="th-sort" onClick={() => toggleSort('date')}>
                        Payment date{sortHint('date')}
                      </button>
                    </th>
                    <th aria-label="Row actions" />
                  </tr>
                </thead>
                <tbody>
                  {records.map((record) => (
                    <tr
                      key={record.credit_id}
                      className="clickable-row"
                      onClick={() => openDetailsModal(record)}
                    >
                      {isCustomer ? null : (
                      <td>
                        <strong>{record.customer_name}</strong>
                        {record.customer_code ? (
                          <span className="muted" style={{ display: 'block', fontSize: '0.8rem' }}>
                            {record.customer_code}
                          </span>
                        ) : null}
                      </td>
                      )}
                      <td onClick={(e) => e.stopPropagation()}>
                        <CopyableStack
                          primary={record.receipt_number}
                          secondary={record.invoice_number}
                        />
                        {isCustomer && record.reference_number ? (
                          <span className="muted" style={{ display: 'block', fontSize: '0.75rem' }}>
                            Ref {record.reference_number}
                          </span>
                        ) : null}
                      </td>
                      <td className="is-money tabular-nums">{formatCurrency(record.payment_amount)}</td>
                      <td className={`is-money tabular-nums ${Number(record.remaining_balance) > 0 ? 'is-debt' : 'is-clear'}`}>
                        {formatCurrency(record.remaining_balance)}
                      </td>
                      <td>{record.payment_method || '—'}</td>
                      <td>{paymentSourceLabel(record)}</td>
                      <td>
                        <div className="received-by-cell">
                          <span>{receivedByLabel(record)}</span>
                          <RoleBadge role={receivedByRole(record)} />
                        </div>
                      </td>
                      <td>
                        <StatusBadge status={paymentStatus(record)} />
                        {paymentStatus(record) === 'Overdue' && record.days_overdue != null ? (
                          <div className="muted" style={{ fontSize: '0.75rem' }}>
                            {record.days_overdue} day{Number(record.days_overdue) === 1 ? '' : 's'} overdue
                          </div>
                        ) : null}
                      </td>
                      <td>{paymentWhen(record)}</td>
                      <td className="table-actions" onClick={(e) => e.stopPropagation()}>
                        <RowActionMenu
                          label="Row actions"
                          items={[
                            {
                              key: 'view',
                              label: 'View details',
                              onSelect: () => openDetailsModal(record),
                            },
                            {
                              key: 'receipt',
                              label: 'View receipt',
                              onSelect: () => openReceiptModal(record),
                            },
                            {
                              key: 'pdf',
                              label: 'Download PDF',
                              onSelect: () => downloadPaymentHistoryPdf(record, showToast),
                            },
                            !isCustomer && record.customer_id ? {
                              key: 'customer',
                              label: 'Open customer',
                              onSelect: () => openCustomer(record.customer_id),
                            } : null,
                          ]}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pagination {...pagination} />
          </>
        ) : null}

        {!loading && !records.length ? (
          <EmptyState
            title="No payments match your filters"
            description={isCustomer
              ? 'No payments on your account match the current filters.'
              : customerFilterId
                ? 'No confirmed payments for this customer with the current filters.'
                : 'Adjust or reset your filters to see payment records.'}
            actionLabel="Reset filters"
            onAction={resetFilters}
          />
        ) : null}
      </section>

      {activeModal?.type === 'details' ? (
        <PaymentDetailsModal
          creditId={activeModal.record.credit_id}
          initialRecord={activeModal.record}
          isSales={isSales}
          isCustomer={isCustomer}
          fetchDetail={fetchDetail}
          onClose={closeActiveModal}
          onOpenReceipt={(rec) => setActiveModal({ type: 'receipt', record: rec })}
          onOpenCustomer={isCustomer ? null : (customerId) => {
            closeActiveModal();
            openCustomer(customerId);
          }}
          showToast={showToast}
        />
      ) : null}

      {activeModal?.type === 'receipt' ? (
        <PaymentReceiptModal
          creditId={activeModal.record.credit_id}
          initialRecord={activeModal.record}
          fetchDetail={fetchDetail}
          onClose={closeActiveModal}
          onOpenDetails={(rec) => setActiveModal({ type: 'details', record: rec })}
          showToast={showToast}
        />
      ) : null}
    </div>
  );
}

function DetailSection({ title, children }) {
  return (
    <section className="panel content-panel payment-detail-section">
      <h4 className="subsection-title" style={{ marginTop: 0 }}>{title}</h4>
      {children}
    </section>
  );
}

function DetailGrid({ rows }) {
  return (
    <dl className="payment-detail-grid">
      {rows.filter(Boolean).map((row) => (
        <div key={row.label} className="payment-detail-grid__item">
          <dt className="muted">{row.label}</dt>
          <dd>{row.value}</dd>
        </div>
      ))}
    </dl>
  );
}

function usePaymentRecordDetail(creditId, initialRecord, fetchDetail = getCreditHistoryById) {
  const [record, setRecord] = useState(initialRecord || null);
  const [loading, setLoading] = useState(Boolean(creditId));
  const [error, setError] = useState(null);

  useEffect(() => {
    let active = true;
    setRecord(initialRecord || null);
    setError(null);
    if (!creditId) {
      setLoading(false);
      return () => { active = false; };
    }
    setLoading(true);
    fetchDetail(creditId).then((result) => {
      if (!active) return;
      if (result.success && result.data) {
        setRecord(result.data);
      } else if (!initialRecord) {
        setRecord(null);
        setError(result.message || 'Payment record not found.');
      }
      setLoading(false);
    });
    return () => { active = false; };
  }, [creditId, initialRecord, fetchDetail]);

  return { record, loading, error };
}

function PaymentDetailsModal({
  creditId,
  initialRecord,
  isSales,
  isCustomer = false,
  fetchDetail = getCreditHistoryById,
  onClose,
  onOpenReceipt,
  onOpenCustomer,
  showToast,
}) {
  const { record, loading, error } = usePaymentRecordDetail(creditId, initialRecord, fetchDetail);
  const [proofOpen, setProofOpen] = useState(false);
  const [proofError, setProofError] = useState(null);
  const [voidOpen, setVoidOpen] = useState(false);
  const [voidReason, setVoidReason] = useState('');
  const [voidBusy, setVoidBusy] = useState(false);

  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.key !== 'Escape') return;
      if (proofOpen || voidOpen || voidBusy) return;
      onClose?.();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, proofOpen, voidOpen, voidBusy]);

  const handleCopy = async (value, label) => {
    if (!value) return;
    const ok = await copyText(value);
    if (ok) showToast?.(`${label} copied.`, 'success');
  };

  const statusText = record ? paymentStatus(record) : '—';
  const remarks = record ? parsePaymentRemarks(record) : null;
  const discountLabel = record ? invoiceDiscountLabel(record) : null;
  const method = String(record?.payment_method || '').toLowerCase();
  const proofRequired = method.includes('gcash') || method.includes('bank');
  const hasProof = Boolean(record?.payment_proof_image);
  const expectingProof = Boolean(record?.has_payment_proof) && !hasProof && loading;
  const originalAmt = record?.original_total_amount ?? null;
  const finalAmt = record ? (record.final_obligation ?? record.invoice_amount) : null;
  const subtitleParts = record
    ? [record.receipt_number, record.invoice_number, paymentWhen(record)].filter(Boolean)
    : [];

  return createPortal(
    <>
      <div
        className="modal-overlay"
        role="dialog"
        aria-modal="true"
        aria-labelledby="payment-details-modal-title"
        onClick={() => !voidBusy && onClose?.()}
      >
        <div
          className="modal-content payment-modal-dialog"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="payment-modal-header">
            <div className="payment-modal-header__titles">
              <h3 id="payment-details-modal-title">Payment Details</h3>
              {subtitleParts.length ? (
                <p className="payment-modal-header__subtitle">{subtitleParts.join(' · ')}</p>
              ) : null}
            </div>
            <div className="payment-modal-header__right">
              {record ? <StatusBadge status={statusText} /> : null}
              <button
                type="button"
                className="payment-modal-close"
                aria-label="Close payment details"
                onClick={onClose}
              >
                ×
              </button>
            </div>
          </div>

          {!record && loading ? (
            <LoadingState message="Loading payment details…" />
          ) : !record || error ? (
            <EmptyState
              title="Record not found"
              description={error || 'This payment record does not exist or is outside your authorized scope.'}
            />
          ) : (
            <>
              <div className="payment-modal-kpis">
                <div className="payment-modal-kpi">
                  <span className="payment-modal-kpi__label">Previous Balance</span>
                  <span className="payment-modal-kpi__value kpi-money">{formatCurrency(record.previous_balance)}</span>
                </div>
                <div className="payment-modal-kpi payment-modal-kpi--highlight">
                  <span className="payment-modal-kpi__label">Amount Paid</span>
                  <span className="payment-modal-kpi__value kpi-money">{formatCurrency(record.payment_amount)}</span>
                </div>
                <div className="payment-modal-kpi">
                  <span className="payment-modal-kpi__label">Remaining Balance</span>
                  <span
                    className={`payment-modal-kpi__value kpi-money ${
                      Number(record.remaining_balance) > 0 ? 'is-debt' : 'is-clear'
                    }`}
                  >
                    {formatCurrency(record.remaining_balance)}
                  </span>
                </div>
              </div>

              <div className="payment-modal-sections">
                <section className="payment-modal-section">
                  <h4 className="payment-modal-section__title">Customer &amp; Branch</h4>
                  <DetailGrid
                    rows={[
                      {
                        label: 'Customer',
                        value: record.customer_id && onOpenCustomer ? (
                          <button
                            type="button"
                            className="payment-inline-action"
                            onClick={() => onOpenCustomer(record.customer_id)}
                          >
                            {record.customer_name || '—'}
                          </button>
                        ) : (record.customer_name || '—'),
                      },
                      { label: 'Customer code', value: record.customer_code || '—' },
                      { label: 'Phone', value: record.contact_phone || '—' },
                      { label: 'Branch', value: record.branch_name || '—' },
                    ]}
                  />
                </section>

                <section className="payment-modal-section">
                  <h4 className="payment-modal-section__title">Invoice &amp; Receipt</h4>
                  <DetailGrid
                    rows={[
                      {
                        label: 'Receipt no.',
                        value: record.receipt_number ? (
                          <button
                            type="button"
                            className="payment-inline-action is-mono"
                            title="Copy receipt number"
                            onClick={() => handleCopy(record.receipt_number, 'Receipt number')}
                          >
                            {record.receipt_number}
                          </button>
                        ) : '—',
                      },
                      {
                        label: 'Invoice no.',
                        value: record.invoice_number ? (
                          <button
                            type="button"
                            className="payment-inline-action is-mono"
                            title="Copy invoice number"
                            onClick={() => handleCopy(record.invoice_number, 'Invoice number')}
                          >
                            {record.invoice_number}
                          </button>
                        ) : '—',
                      },
                      {
                        label: 'Original invoice amount',
                        value: originalAmt != null ? formatCurrency(originalAmt) : formatCurrency(record.invoice_amount),
                      },
                      discountLabel ? { label: 'Discount applied', value: discountLabel } : null,
                      {
                        label: 'Final invoice amount',
                        value: formatCurrency(finalAmt),
                      },
                    ]}
                  />
                  {originalAmt != null && Number(finalAmt) !== Number(originalAmt) ? (
                    <p className="payment-modal-note">
                      Paid amount reflects the discounted cash price (
                      {formatCurrency(originalAmt)} − {formatCurrency(record.discount_amount || 0)} = {formatCurrency(finalAmt)}
                      ).
                    </p>
                  ) : null}
                </section>

                <section className="payment-modal-section">
                  <h4 className="payment-modal-section__title">Payment Information</h4>
                  <DetailGrid
                    rows={[
                      {
                        label: 'Status',
                        value: (
                          <span className="inline-flex flex-wrap items-center gap-2">
                            <StatusBadge status={statusText} />
                            {statusText === 'Overdue' && record.days_overdue != null ? (
                              <span className="muted" style={{ fontSize: '0.8rem' }}>
                                {record.days_overdue} day{Number(record.days_overdue) === 1 ? '' : 's'} overdue
                              </span>
                            ) : null}
                          </span>
                        ),
                      },
                      { label: 'Payment date & time', value: paymentWhen(record) },
                      { label: 'Payment method', value: record.payment_method || '—' },
                      { label: 'Payment source', value: remarks?.paymentType || '—' },
                      {
                        label: 'Reference number',
                        value: remarks?.referenceNumber ? (
                          <button
                            type="button"
                            className="payment-inline-action is-mono"
                            title="Copy reference number"
                            onClick={() => handleCopy(remarks.referenceNumber, 'Reference number')}
                          >
                            {remarks.referenceNumber}
                          </button>
                        ) : '—',
                      },
                      {
                        label: 'Received by',
                        value: (
                          <span className="received-by-cell">
                            <span>{receivedByLabel(record)}</span>
                            <RoleBadge role={receivedByRole(record)} />
                          </span>
                        ),
                      },
                      isCustomer ? null : {
                        label: 'Remarks',
                        value: remarks?.freeText || (remarks?.raw && !remarks?.referenceNumber ? remarks.raw : '—'),
                      },
                    ]}
                  />
                </section>

                <section className="payment-modal-section">
                  <h4 className="payment-modal-section__title">Proof of Payment</h4>
                  {expectingProof ? (
                    <p className="muted" style={{ margin: 0, fontSize: '0.85rem' }}>Loading proof image…</p>
                  ) : hasProof ? (
                    <div className="payment-proof-block">
                      <button
                        type="button"
                        className="payment-proof-thumb"
                        onClick={() => {
                          setProofError(null);
                          setProofOpen(true);
                        }}
                      >
                        <img
                          src={record.payment_proof_image}
                          alt="Payment proof"
                          onError={() => setProofError('Proof image failed to load.')}
                        />
                      </button>
                      <div>
                        <p className="muted" style={{ margin: 0, fontSize: '0.84rem' }}>
                          Click thumbnail to inspect full-size proof.
                        </p>
                        <p className="muted" style={{ margin: '4px 0 0', fontSize: '0.8rem' }}>
                          Received by {receivedByLabel(record)} · {paymentWhen(record)}
                        </p>
                        {proofError ? (
                          <p className="form-error" style={{ marginTop: 6 }}>
                            {proofError}{' '}
                            <button
                              className="payment-inline-action"
                              type="button"
                              onClick={() => {
                                setProofError(null);
                                setProofOpen(true);
                              }}
                            >
                              Retry
                            </button>
                          </p>
                        ) : null}
                      </div>
                    </div>
                  ) : proofRequired ? (
                    <EmptyState compact icon="proof" title="No proof uploaded." />
                  ) : (
                    <p className="muted" style={{ margin: 0, fontSize: '0.85rem' }}>
                      Not required for {record.payment_method || 'this payment method'}.
                    </p>
                  )}
                </section>
              </div>
            </>
          )}

          <div className="payment-modal-footer">
            <div className="payment-modal-footer__group">
              {record && !isSales && !isCustomer ? (
                <button
                  className="button ghost"
                  type="button"
                  onClick={() => {
                    setVoidReason('');
                    setVoidOpen(true);
                  }}
                >
                  Request void/correction
                </button>
              ) : null}
              {record && onOpenReceipt ? (
                <button
                  className="button secondary"
                  type="button"
                  onClick={() => onOpenReceipt(record)}
                >
                  View Receipt
                </button>
              ) : null}
            </div>
            <div className="payment-modal-footer__group payment-modal-footer__group--end">
              {record ? (
                <button
                  className="button secondary"
                  type="button"
                  onClick={() => downloadPaymentHistoryPdf(record, showToast)}
                >
                  Download PDF
                </button>
              ) : null}
              <button className="button" type="button" onClick={onClose}>
                Close
              </button>
            </div>
          </div>
        </div>
      </div>

      {record ? (
        <ProofLightbox
          open={proofOpen}
          src={record.payment_proof_image}
          title="Proof of payment"
          meta={`${receivedByLabel(record)}${receivedByRole(record) ? ` · ${receivedByRole(record)}` : ''} · ${paymentWhen(record)}`}
          error={proofError}
          onRetry={() => setProofError(null)}
          onDownload={isCustomer ? null : () => { logPaymentProofAccess(creditId, 'download'); }}
          onClose={() => setProofOpen(false)}
        />
      ) : null}

      {voidOpen && record ? (
        <div
          className="modal-overlay modal-overlay--elevated"
          role="dialog"
          aria-modal="true"
          aria-labelledby="modal-void-request-title"
          onClick={() => !voidBusy && setVoidOpen(false)}
        >
          <div className="modal-content" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3 id="modal-void-request-title">Request void/correction</h3>
            </div>
            <p className="muted">
              Payments are immutable here. This records a request with your reason in the audit trail;
              it does not change the payment.
            </p>
            <label className="filter-field" style={{ display: 'block' }}>
              <span className="muted">Reason (required)</span>
              <textarea
                className="filter-input"
                rows={3}
                value={voidReason}
                onChange={(e) => setVoidReason(e.target.value)}
                placeholder="Explain why this payment needs void or correction…"
                style={{ width: '100%', marginTop: 6 }}
              />
            </label>
            {voidReason.trim().length > 0 && voidReason.trim().length < 8 ? (
              <p className="form-error">Reason must be at least 8 characters.</p>
            ) : null}
            <div className="modal-actions">
              <button
                className="button secondary"
                type="button"
                disabled={voidBusy}
                onClick={() => setVoidOpen(false)}
              >
                Cancel
              </button>
              <button
                className="button"
                type="button"
                disabled={voidBusy || voidReason.trim().length < 8}
                onClick={async () => {
                  setVoidBusy(true);
                  const result = await requestPaymentVoidCorrection(creditId, voidReason.trim());
                  setVoidBusy(false);
                  if (result.success) {
                    showToast?.(result.message || 'Void/correction request recorded.', 'success');
                    setVoidOpen(false);
                  } else {
                    showToast?.(result.message || 'Request failed.', 'error');
                  }
                }}
              >
                {voidBusy ? 'Submitting…' : 'Submit request'}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </>,
    document.body
  );
}

function PaymentReceiptModal({
  creditId,
  initialRecord,
  fetchDetail = getCreditHistoryById,
  onClose,
  onOpenDetails,
  showToast,
}) {
  const { record, loading, error } = usePaymentRecordDetail(creditId, initialRecord, fetchDetail);

  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.key === 'Escape') onClose?.();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const handleCopy = async (value, label) => {
    if (!value) return;
    const ok = await copyText(value);
    if (ok) showToast?.(`${label} copied.`, 'success');
  };

  const statusText = record ? paymentStatus(record) : '—';
  const remarks = record ? parsePaymentRemarks(record) : null;
  const discountLabel = record ? invoiceDiscountLabel(record) : null;
  const originalAmt = record?.original_total_amount ?? null;
  const finalAmt = record ? (record.final_obligation ?? record.invoice_amount) : null;
  const notesText = remarks?.freeText || (remarks?.raw && !remarks?.referenceNumber ? remarks.raw : null);

  return createPortal(
    <div
      className="modal-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby="payment-receipt-modal-title"
      onClick={onClose}
    >
      <div
        className="modal-content payment-receipt-dialog"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="payment-modal-header">
          <div className="payment-modal-header__titles">
            <h3 id="payment-receipt-modal-title">Payment Receipt</h3>
            <p className="payment-modal-header__subtitle">
              {record?.receipt_number || 'Official payment voucher'}
            </p>
          </div>
          <div className="payment-modal-header__right">
            <button
              type="button"
              className="payment-modal-close"
              aria-label="Close payment receipt"
              onClick={onClose}
            >
              ×
            </button>
          </div>
        </div>

        {!record && loading ? (
          <LoadingState message="Loading receipt…" />
        ) : !record || error ? (
          <EmptyState
            title="Receipt unavailable"
            description={error || 'This payment receipt does not exist or is outside your authorized scope.'}
          />
        ) : (
          <div className="payment-receipt-voucher">
            <div className="payment-receipt-voucher__top">
              <div>
                <div className="payment-receipt-voucher__brand">CORVEX</div>
                <p className="payment-receipt-voucher__branch">{record.branch_name || 'Branch Payment Record'}</p>
                <p className="payment-receipt-voucher__doc">Official Digital Payment Receipt</p>
              </div>
              <StatusBadge status={statusText} />
            </div>

            <div className="payment-receipt-voucher__amount">
              <div className="payment-receipt-voucher__amount-label">Amount Paid</div>
              <p className="payment-receipt-voucher__amount-value">{formatCurrency(record.payment_amount)}</p>
              <p className="payment-receipt-voucher__amount-meta">
                {[record.payment_method, paymentSourceLabel(record), paymentWhen(record)].filter(Boolean).join(' · ')}
              </p>
            </div>

            <div className="payment-receipt-voucher__body">
              <div className="payment-receipt-group">
                <div className="payment-receipt-group__title">Receipt &amp; Transaction</div>
                <div className="payment-receipt-row">
                  <span className="payment-receipt-row__label">Receipt No.</span>
                  <span className="payment-receipt-row__value">
                    {record.receipt_number ? (
                      <button
                        type="button"
                        className="payment-inline-action is-mono"
                        title="Copy receipt number"
                        onClick={() => handleCopy(record.receipt_number, 'Receipt number')}
                      >
                        {record.receipt_number}
                      </button>
                    ) : '—'}
                  </span>
                </div>
                <div className="payment-receipt-row">
                  <span className="payment-receipt-row__label">Invoice No.</span>
                  <span className="payment-receipt-row__value">
                    {record.invoice_number ? (
                      <button
                        type="button"
                        className="payment-inline-action is-mono"
                        title="Copy invoice number"
                        onClick={() => handleCopy(record.invoice_number, 'Invoice number')}
                      >
                        {record.invoice_number}
                      </button>
                    ) : '—'}
                  </span>
                </div>
                <div className="payment-receipt-row">
                  <span className="payment-receipt-row__label">Payment Date</span>
                  <span className="payment-receipt-row__value">{paymentWhen(record)}</span>
                </div>
                <div className="payment-receipt-row">
                  <span className="payment-receipt-row__label">Payment Method</span>
                  <span className="payment-receipt-row__value">{record.payment_method || '—'}</span>
                </div>
                {remarks?.referenceNumber ? (
                  <div className="payment-receipt-row">
                    <span className="payment-receipt-row__label">Reference No.</span>
                    <span className="payment-receipt-row__value">
                      <button
                        type="button"
                        className="payment-inline-action is-mono"
                        title="Copy reference number"
                        onClick={() => handleCopy(remarks.referenceNumber, 'Reference number')}
                      >
                        {remarks.referenceNumber}
                      </button>
                    </span>
                  </div>
                ) : null}
              </div>

              <div className="payment-receipt-group">
                <div className="payment-receipt-group__title">Received From</div>
                <div className="payment-receipt-row">
                  <span className="payment-receipt-row__label">Customer</span>
                  <span className="payment-receipt-row__value">{record.customer_name || '—'}</span>
                </div>
                {record.customer_code ? (
                  <div className="payment-receipt-row">
                    <span className="payment-receipt-row__label">Customer Code</span>
                    <span className="payment-receipt-row__value">{record.customer_code}</span>
                  </div>
                ) : null}
                {record.contact_phone ? (
                  <div className="payment-receipt-row">
                    <span className="payment-receipt-row__label">Phone</span>
                    <span className="payment-receipt-row__value">{record.contact_phone}</span>
                  </div>
                ) : null}
              </div>

              <div className="payment-receipt-group">
                <div className="payment-receipt-group__title">Payment Breakdown</div>
                {originalAmt != null && Number(finalAmt) !== Number(originalAmt) ? (
                  <div className="payment-receipt-row">
                    <span className="payment-receipt-row__label">Original Invoice Amount</span>
                    <span className="payment-receipt-row__value">{formatCurrency(originalAmt)}</span>
                  </div>
                ) : null}
                {discountLabel ? (
                  <div className="payment-receipt-row">
                    <span className="payment-receipt-row__label">Discount Applied</span>
                    <span className="payment-receipt-row__value">{discountLabel}</span>
                  </div>
                ) : null}
                {finalAmt != null ? (
                  <div className="payment-receipt-row">
                    <span className="payment-receipt-row__label">Invoice Amount</span>
                    <span className="payment-receipt-row__value">{formatCurrency(finalAmt)}</span>
                  </div>
                ) : null}
                <div className="payment-receipt-row">
                  <span className="payment-receipt-row__label">Previous Balance</span>
                  <span className="payment-receipt-row__value">{formatCurrency(record.previous_balance)}</span>
                </div>
                <div className="payment-receipt-row payment-receipt-row--emphasis">
                  <span className="payment-receipt-row__label">Amount Paid</span>
                  <span className="payment-receipt-row__value">{formatCurrency(record.payment_amount)}</span>
                </div>
                <div className="payment-receipt-row">
                  <span className="payment-receipt-row__label">Remaining Balance</span>
                  <span className="payment-receipt-row__value">{formatCurrency(record.remaining_balance)}</span>
                </div>
              </div>

              <div className="payment-receipt-group">
                <div className="payment-receipt-group__title">Handled By</div>
                <div className="payment-receipt-row">
                  <span className="payment-receipt-row__label">Received By</span>
                  <span className="payment-receipt-row__value">
                    <span className="received-by-cell" style={{ justifyContent: 'flex-end' }}>
                      <span>{receivedByLabel(record)}</span>
                      <RoleBadge role={receivedByRole(record)} />
                    </span>
                  </span>
                </div>
                <div className="payment-receipt-row">
                  <span className="payment-receipt-row__label">Branch</span>
                  <span className="payment-receipt-row__value">{record.branch_name || '—'}</span>
                </div>
                {notesText ? (
                  <div className="payment-receipt-row">
                    <span className="payment-receipt-row__label">Remarks</span>
                    <span className="payment-receipt-row__value">{notesText}</span>
                  </div>
                ) : null}
              </div>
            </div>
          </div>
        )}

        <div className="payment-modal-footer">
          <div className="payment-modal-footer__group">
            {record && onOpenDetails ? (
              <button
                className="button ghost"
                type="button"
                onClick={() => onOpenDetails(record)}
              >
                View Details
              </button>
            ) : null}
          </div>
          <div className="payment-modal-footer__group payment-modal-footer__group--end">
            {record ? (
              <button
                className="button secondary"
                type="button"
                onClick={() => downloadPaymentReceiptPdf(record, showToast)}
              >
                Download PDF
              </button>
            ) : null}
            <button className="button" type="button" onClick={onClose}>
              Close
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}

export function CreditHistoryDetailPage({
  creditId,
  navigate,
  basePath = '/branch-manager/credit-history',
  customerBasePath = null,
  showToast,
  variant = 'operations',
}) {
  const location = useLocation();
  const isSales = variant === 'sales';
  const [record, setRecord] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [proofOpen, setProofOpen] = useState(false);
  const [proofError, setProofError] = useState(null);
  const [voidOpen, setVoidOpen] = useState(false);
  const [voidReason, setVoidReason] = useState('');
  const [voidBusy, setVoidBusy] = useState(false);

  const resolvedCustomerBase = customerBasePath
    || (isSales ? '/sales/customers' : basePath.replace(/\/credit-history$/, '/customers'));
  const listReturnPath = `${basePath}${location.search || ''}`;
  const invoiceBase = isSales
    ? '/sales/invoices'
    : basePath.replace(/\/credit-history$/, '/invoices');

  useEffect(() => {
    async function load() {
      setLoading(true);
      setError(null);
      const result = await getCreditHistoryById(creditId);
      if (result.success && result.data) {
        setRecord(result.data);
      } else {
        setRecord(null);
        setError(result.message || 'Payment record not found.');
      }
      setLoading(false);
    }
    load();
  }, [creditId]);

  if (loading) return <LoadingState message="Loading payment record…" />;
  if (error || !record) {
    return (
      <EmptyState
        title="Record not found"
        description={error || 'This payment record does not exist or is outside your authorized scope.'}
        actionLabel="Back to Payment History"
        onAction={() => navigate(listReturnPath)}
      />
    );
  }

  const remarks = parsePaymentRemarks(record);
  const discountLabel = invoiceDiscountLabel(record);
  const method = String(record.payment_method || '').toLowerCase();
  const proofRequired = method.includes('gcash') || method.includes('bank');
  const hasProof = Boolean(record.payment_proof_image);
  const originalAmt = record.original_total_amount ?? null;
  const finalAmt = record.final_obligation ?? record.invoice_amount;

  return (
    <div className="page">
      <div className="payment-detail-actionbar">
        <button className="button ghost" type="button" onClick={() => navigate(listReturnPath)}>
          ← Payment History
        </button>
        <div className="flex flex-wrap gap-2">
          <button
            className="button"
            type="button"
            onClick={() => downloadPaymentHistoryPdf(record, showToast)}
          >
            Download PDF
          </button>
          {record.customer_id ? (
            <button
              className="button secondary"
              type="button"
              onClick={() => {
                if (isSales) {
                  navigate(`${resolvedCustomerBase}/${record.customer_id}?from=customers`);
                } else {
                  navigate(`${resolvedCustomerBase}/${record.customer_id}`);
                }
              }}
            >
              Open Customer
            </button>
          ) : null}
          {!isSales ? (
            <button
              className="button ghost"
              type="button"
              onClick={() => {
                setVoidReason('');
                setVoidOpen(true);
              }}
            >
              Request void/correction
            </button>
          ) : null}
        </div>
      </div>

      <DetailSection title="Customer">
        <DetailGrid rows={[
          {
            label: 'Name',
            value: record.customer_id ? (
              <button
                type="button"
                className="button ghost"
                style={{ padding: 0, minHeight: 0 }}
                onClick={() => navigate(`${resolvedCustomerBase}/${record.customer_id}`)}
              >
                {record.customer_name || '—'}
              </button>
            ) : (record.customer_name || '—'),
          },
          { label: 'Customer code', value: record.customer_code || '—' },
          { label: 'Phone', value: record.contact_phone || '—' },
        ]}
        />
      </DetailSection>

      <DetailSection title="Invoice and receipt">
        <DetailGrid rows={[
          {
            label: 'Receipt no.',
            value: record.receipt_number ? (
              <button type="button" className="button ghost" style={{ padding: 0, minHeight: 0 }} onClick={() => copyText(record.receipt_number)}>
                {record.receipt_number}
              </button>
            ) : '—',
          },
          {
            label: 'Invoice no.',
            value: record.invoice_number ? (
              <button
                type="button"
                className="button ghost"
                style={{ padding: 0, minHeight: 0 }}
                onClick={() => navigate(`${invoiceBase}/${encodeURIComponent(record.invoice_number)}`)}
              >
                {record.invoice_number}
              </button>
            ) : '—',
          },
          {
            label: 'Original invoice amount',
            value: originalAmt != null ? formatCurrency(originalAmt) : formatCurrency(record.invoice_amount),
          },
          discountLabel ? { label: 'Discount applied', value: discountLabel } : null,
          {
            label: 'Final invoice amount',
            value: formatCurrency(finalAmt),
          },
        ]}
        />
        {originalAmt != null && Number(finalAmt) !== Number(originalAmt) ? (
          <p className="muted" style={{ marginTop: 8, fontSize: '0.85rem' }}>
            Paid amount uses the discounted final cash price
            ({formatCurrency(originalAmt)} − {formatCurrency(record.discount_amount || 0)} = {formatCurrency(finalAmt)}).
          </p>
        ) : null}
      </DetailSection>

      <DetailSection title="Payment">
        <DetailGrid rows={[
          { label: 'Previous balance', value: formatCurrency(record.previous_balance) },
          { label: 'Amount paid', value: <strong className="tabular-nums">{formatCurrency(record.payment_amount)}</strong> },
          { label: 'Remaining balance', value: <strong className="tabular-nums">{formatCurrency(record.remaining_balance)}</strong> },
          {
            label: 'Payment status',
            value: (
              <>
                <StatusBadge status={paymentStatus(record)} />
                {paymentStatus(record) === 'Overdue' && record.days_overdue != null ? (
                  <span className="muted" style={{ marginLeft: 8, fontSize: '0.8rem' }}>
                    {record.days_overdue} days overdue
                  </span>
                ) : null}
              </>
            ),
          },
          { label: 'Payment date/time', value: paymentWhen(record) },
          { label: 'Payment method', value: record.payment_method || '—' },
          { label: 'Payment type / source', value: remarks.paymentType },
          {
            label: 'Reference number',
            value: remarks.referenceNumber ? (
              <button type="button" className="button ghost" style={{ padding: 0, minHeight: 0 }} onClick={() => copyText(remarks.referenceNumber)}>
                {remarks.referenceNumber}
              </button>
            ) : '—',
          },
          { label: 'Remarks', value: remarks.freeText || (remarks.raw && !remarks.referenceNumber ? remarks.raw : '—') },
        ]}
        />
      </DetailSection>

      <DetailSection title="Proof of payment">
        {hasProof ? (
          <div className="payment-proof-block">
            <button type="button" className="payment-proof-thumb" onClick={() => { setProofError(null); setProofOpen(true); }}>
              <img
                src={record.payment_proof_image}
                alt="Payment proof"
                onError={() => setProofError('Proof image failed to load.')}
              />
            </button>
            <div>
              <p className="muted" style={{ margin: 0 }}>Click to open lightbox · uploaded with this payment</p>
              <p className="muted" style={{ margin: '4px 0 0', fontSize: '0.8rem' }}>
                Received by {receivedByLabel(record)} · {paymentWhen(record)}
              </p>
              {proofError ? (
                <p className="form-error">
                  {proofError}{' '}
                  <button className="button ghost" type="button" onClick={() => { setProofError(null); setProofOpen(true); }}>
                    Retry
                  </button>
                </p>
              ) : null}
            </div>
        </div>
        ) : proofRequired ? (
          <EmptyState compact icon="proof" title="No proof uploaded." />
        ) : (
          <p className="muted">Not required for {record.payment_method || 'this method'}.</p>
        )}
      </DetailSection>

      <DetailSection title="Handled by">
        <DetailGrid rows={[
          {
            label: 'Received by',
            value: (
              <span className="received-by-cell">
                {receivedByLabel(record)}
                <RoleBadge role={receivedByRole(record)} />
              </span>
            ),
          },
          { label: 'Branch', value: record.branch_name || '—' },
        ]}
        />
      </DetailSection>

      <ProofLightbox
        open={proofOpen}
        src={record.payment_proof_image}
        title="Proof of payment"
        meta={`${receivedByLabel(record)}${receivedByRole(record) ? ` · ${receivedByRole(record)}` : ''} · ${paymentWhen(record)}`}
        error={proofError}
        onRetry={() => setProofError(null)}
        onDownload={() => { logPaymentProofAccess(creditId, 'download'); }}
        onClose={() => setProofOpen(false)}
      />

      {voidOpen ? (
        <div
          className="modal-overlay modal-overlay--elevated"
          role="dialog"
          aria-modal="true"
          aria-labelledby="void-request-title"
          onClick={() => !voidBusy && setVoidOpen(false)}
        >
          <div className="modal-content" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3 id="void-request-title">Request void/correction</h3>
            </div>
            <p className="muted">
              Payments are immutable here. This records a request with your reason in the audit trail;
              it does not change the payment.
            </p>
            <label className="filter-field" style={{ display: 'block' }}>
              <span className="muted">Reason (required)</span>
              <textarea
                className="filter-input"
                rows={3}
                value={voidReason}
                onChange={(e) => setVoidReason(e.target.value)}
                placeholder="Explain why this payment needs void or correction…"
                style={{ width: '100%', marginTop: 6 }}
              />
            </label>
            {voidReason.trim().length > 0 && voidReason.trim().length < 8 ? (
              <p className="form-error">Reason must be at least 8 characters.</p>
            ) : null}
            <div className="modal-actions">
              <button className="button secondary" type="button" disabled={voidBusy} onClick={() => setVoidOpen(false)}>
                Cancel
              </button>
              <button
                className="button"
                type="button"
                disabled={voidBusy || voidReason.trim().length < 8}
                onClick={async () => {
                  setVoidBusy(true);
                  const result = await requestPaymentVoidCorrection(creditId, voidReason.trim());
                  setVoidBusy(false);
                  if (result.success) {
                    showToast?.(result.message || 'Void/correction request recorded.', 'success');
                    setVoidOpen(false);
                  } else {
                    showToast?.(result.message || 'Request failed.', 'error');
                  }
                }}
              >
                {voidBusy ? 'Submitting…' : 'Submit request'}
              </button>
            </div>
          </div>
        </div>
      ) : null}
      </div>
  );
}

/** Compatibility export for older call sites. */
export function PaymentDetailRows({ record }) {
  return (
    <DetailGrid rows={[
      { label: 'Customer', value: record.customer_name || '—' },
      { label: 'Amount Paid', value: formatCurrency(record.payment_amount) },
      { label: 'Status', value: <StatusBadge status={paymentStatus(record)} /> },
      { label: 'Payment Date', value: formatDisplayDate(record.transaction_date) },
    ]}
    />
  );
}
