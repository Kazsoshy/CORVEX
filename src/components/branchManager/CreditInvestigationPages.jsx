import { useEffect, useMemo, useState } from 'react';
import { useLocation } from 'react-router-dom';
import {
  fetchCreditInvestigations,
  fetchCreditInvestigationById,
  fetchCiConsolidatedVerification,
  patchCreditInvestigation,
  evaluateCreditRecommendations,
  fetchCreditRecommendations,
  patchCreditRecommendation,
  convertCreditRecommendation,
} from '../../api/approvalsService.js';
import { creditProfileRows } from '../shared/customerDetail/CreditProfileSummary.jsx';
import { fetchCustomerById, fetchSalesCreditInvestigationById } from '../../api/salesService.js';
import { EmptyState } from '../shared/EmptyState';
import { LoadingState } from '../shared/LoadingState';
import { Pagination } from '../shared/Pagination';
import { DetailRowsTable } from '../shared/DetailRowsTable';
import { RowActionMenu } from '../shared/RowActionMenu';
import { InfoHint } from '../shared/InfoHint';
import { ConfirmModal } from '../shared/ConfirmModal';
import { CreditReviewRequestModal } from '../shared/CreditReviewRequestModal';
import { ConsolidatedObligationsPanel } from '../shared/ConsolidatedObligationsPanel.jsx';
import { StatusBadge } from '../StatusBadge';
import { useServerPagination, DEFAULT_PAGE_SIZE } from '../../hooks/usePagination';
import { formatCurrency, formatDisplayDate, formatDisplayDateTime } from '../../utils/formatters.js';
import {
  agingDaysManila,
  BM_CI_APPLICATION_FILTERS,
  BM_CI_HISTORY_FILTERS,
  formatCreditAmount,
  formatEveryNthOfMonth,
  isFirstInstallmentApplication,
  mapCreditReviewRow,
  missingInfoLabel,
  RECOMMENDATION_REASON_MAP,
  resolveCurrentCreditLimit,
  sanitizeBmSuggestionMessage,
  waitingLabelManila,
} from '../../utils/creditReview.js';

const DETAIL_TABS = [
  { key: 'overview', label: 'Overview' },
  { key: 'financials', label: 'Financials' },
  { key: 'risk', label: 'Risk & Eligibility' },
  { key: 'customer', label: 'Customer & Documents' },
  { key: 'history', label: 'History' },
];

function textOrMissing(value, kind = 'not_provided') {
  if (value == null || value === '' || value === '—') return missingInfoLabel(kind);
  return String(value);
}

function truncateText(value, max = 80) {
  if (value == null || value === '') return missingInfoLabel('not_provided');
  const text = String(value);
  if (text.length <= max) return text;
  return `${text.slice(0, max - 1)}…`;
}

function buildReviewConsiderations(review, { snapFin, liveFin, evCustomer, evEmployment }) {
  const findings = [];
  const kyc = evCustomer?.id_verification_status || snapFin?.id_verification_status;
  if (kyc && String(kyc).toLowerCase() !== 'verified') {
    findings.push({ key: 'kyc', text: `Identity verification is incomplete (${kyc}).` });
  }
  const payments = review.paymentHistory || snapFin?.payment_history || [];
  if (!payments.length) {
    findings.push({ key: 'payments', text: 'No payment history is available for this customer.' });
  }
  if (String(review.riskLevel || '') === 'High') {
    findings.push({ key: 'risk', text: 'Risk classification is High — review carefully before approving.' });
  }
  if (!(Number(review.requestedLimit) > 0)) {
    findings.push({ key: 'requested', text: 'No requested credit limit was provided by Sales.' });
  }

  const income = evEmployment?.monthly_income ?? snapFin?.monthly_income ?? liveFin?.monthly_income;
  const missingIncome = !(Number(income) > 0) && !(Number(review.currentLimit) > 0);
  const suggestionMissing = review.suggestion?.suggested_limit == null;
  const rawSuggestion = sanitizeBmSuggestionMessage(review.suggestion?.message);
  const suggestionIsIncomeGap = /income|revenue|evidence is incomplete|supporting evidence/i.test(rawSuggestion);

  if (missingIncome || (suggestionMissing && suggestionIsIncomeGap)) {
    findings.push({
      key: 'income-suggestion',
      text: 'No reliable system limit suggestion — income or revenue evidence is incomplete. Set the approved limit after review.',
    });
  } else if (suggestionMissing) {
    findings.push({
      key: 'suggestion',
      text: rawSuggestion || 'No system credit limit suggestion is available for this application.',
    });
  }

  const overdue = Number(liveFin?.overdue_count ?? snapFin?.overdue_count ?? 0);
  if (overdue > 0) {
    const days = Number(liveFin?.days_overdue ?? snapFin?.days_overdue ?? 0);
    findings.push({
      key: 'overdue',
      text: days > 0
        ? `${liveFin?.delinquency_status || snapFin?.delinquency_status}: ${days} days overdue on ${overdue} invoice(s). Confirm collection standing before increasing credit.`
        : `${overdue} overdue invoice(s) on file — confirm collection standing before increasing credit.`,
    });
  }
  return findings;
}

function resolveInitialQueueTab(searchParams) {
  const tab = (searchParams.get('tab') || '').toLowerCase();
  if (tab === 'history' || tab === 'investigation-history') return 'history';
  if (tab === 'recommendations') return 'recommendations';
  const raw = searchParams.get('filter') || searchParams.get('status') || '';
  const decoded = decodeURIComponent(raw).replace(/\+/g, ' ').trim();
  if (decoded === 'Completed' || decoded === 'Approved' || decoded === 'Rejected') return 'history';
  return 'applications';
}

function resolveInitialStatusFilter(searchParams, mainTab) {
  const raw = searchParams.get('filter') || searchParams.get('status') || '';
  const decoded = decodeURIComponent(raw).replace(/\+/g, ' ').trim();
  if (mainTab === 'history') {
    if (decoded === 'Approved' || decoded === 'Rejected' || decoded === 'Completed') return decoded;
    return 'Completed';
  }
  if (decoded === 'Needs BM' || decoded === 'Needs Decision' || !decoded) return 'Needs Decision';
  if (decoded === 'Needs More Info') return 'Revision Requested';
  if (BM_CI_APPLICATION_FILTERS.some((f) => f.value === decoded)) return decoded;
  return 'Needs Decision';
}

function CreditRecommendationsPanel({ navigate, opsBase, showToast }) {
  const [rows, setRows] = useState([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [conversion, setConversion] = useState(null);
  const [dismissal, setDismissal] = useState(null);
  const [dismissReason, setDismissReason] = useState('');
  const pagination = useServerPagination({ totalRecords: total, pageSize: DEFAULT_PAGE_SIZE, resetKey: 'recommendations' });

  useEffect(() => {
    let active = true;
    setLoading(true);
    fetchCreditRecommendations({ page: pagination.currentPage, limit: DEFAULT_PAGE_SIZE }).then((res) => {
      if (!active) return;
      setRows(res.success ? res.data || [] : []);
      setTotal(res.success ? Number(res.pagination?.total) || 0 : 0);
      if (!res.success) showToast?.(res.message, 'error');
      setLoading(false);
    });
    return () => { active = false; };
  }, [pagination.currentPage, reloadKey, showToast]);

  const evaluate = async () => {
    setBusy(true);
    const res = await evaluateCreditRecommendations();
    setBusy(false);
    if (!res.success) {
      showToast?.(res.message, 'error');
      return;
    }
    showToast?.(`Checked ${res.data.scanned} customers. ${res.data.created} new recommendation(s).`, 'success');
    setReloadKey((k) => k + 1);
  };

  const setStatus = async (row, body) => {
    setBusy(true);
    const res = await patchCreditRecommendation(row.recommendation_id, body);
    setBusy(false);
    if (!res.success) {
      showToast?.(res.message, 'error');
      return;
    }
    setDismissal(null);
    setReloadKey((k) => k + 1);
  };

  const openConversion = async (row) => {
    setBusy(true);
    const res = await fetchCustomerById(row.customer_id);
    setBusy(false);
    if (!res.success || !res.data) {
      showToast?.(res.message || 'Customer not found.', 'error');
      return;
    }
    setConversion({ row, customer: { ...res.data, credit_limit: row.credit_limit } });
  };

  return (
    <section className="panel content-panel">
      <div className="list-section-header" style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
        <p className="muted" style={{ margin: 0 }}>
          Customers whose credit standing may need a formal investigation.
        </p>
        <button type="button" className="button secondary" disabled={busy} onClick={evaluate}>
          {busy ? 'Working…' : 'Refresh recommendations'}
        </button>
      </div>
      {loading && !rows.length ? (
        <LoadingState message="Loading recommendations…" />
      ) : rows.length ? (
        <>
          <div className="corvex-table-wrapper">
            <table className="corvex-table">
              <thead>
                <tr>
                  <th>Customer</th>
                  <th>Type</th>
                  <th>Trigger</th>
                  <th>Outstanding</th>
                  <th>Risk</th>
                  <th>Status</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.recommendation_id}>
                    <td>
                      <strong>{row.customer_name}</strong>
                      <div className="muted" style={{ fontSize: '0.78rem' }}>{row.customer_code}</div>
                    </td>
                    <td>{row.recommendation_type}</td>
                    <td style={{ maxWidth: 320 }}>{row.trigger_reason}</td>
                    <td>{formatCurrency(row.outstanding_balance)}</td>
                    <td><StatusBadge status={row.risk_level || '—'} /></td>
                    <td><StatusBadge status={row.status} /></td>
                    <td className="table-actions">
                      <RowActionMenu
                        label={`Actions for ${row.customer_name}`}
                        items={[
                          { key: 'convert', label: 'Convert to investigation', disabled: busy, onSelect: () => openConversion(row) },
                          row.status !== 'Watching' && {
                            key: 'watch', label: 'Watch', disabled: busy, onSelect: () => setStatus(row, { status: 'Watching' }),
                          },
                          {
                            key: 'dismiss',
                            label: 'Dismiss',
                            disabled: busy,
                            onSelect: () => { setDismissReason(''); setDismissal(row); },
                          },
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
      ) : (
        <EmptyState
          title="No open recommendations"
          description="Refresh recommendations to check this branch's customers."
        />
      )}

      {conversion ? (
        <CreditReviewRequestModal
          open
          customer={conversion.customer}
          isFirstCredit={!(Number(conversion.row.credit_limit) > 0)}
          recommendationId={conversion.row.recommendation_id}
          defaultReason={RECOMMENDATION_REASON_MAP[conversion.row.recommendation_type] || 'Other'}
          defaultRequestedLimit={Number(conversion.row.credit_limit) > 0 ? conversion.row.credit_limit : ''}
          defaultRequestedPaymentDueDay={conversion.row.payment_due_day ?? ''}
          defaultRemarks={conversion.row.trigger_reason || ''}
          submitRequest={(body) => convertCreditRecommendation(conversion.row.recommendation_id, body)}
          showToast={showToast}
          onClose={() => setConversion(null)}
          onSubmitted={(ciId) => {
            setConversion(null);
            if (ciId) navigate(`${opsBase}/ci-approvals/${ciId}`);
            else setReloadKey((k) => k + 1);
          }}
        />
      ) : null}

      <ConfirmModal
        open={Boolean(dismissal)}
        title="Dismiss recommendation"
        description={dismissal ? `${dismissal.customer_name}: ${dismissal.recommendation_type}` : ''}
        confirmLabel="Dismiss"
        busy={busy}
        onCancel={() => setDismissal(null)}
        onConfirm={() => {
          if (!dismissReason.trim()) {
            showToast?.('Enter a dismissal reason.', 'error');
            return;
          }
          setStatus(dismissal, { status: 'Dismissed', dismissed_reason: dismissReason.trim() });
        }}
      >
        <label htmlFor="rec-dismiss-reason" style={{ display: 'grid', gap: 4 }}>
          <span className="muted">Reason</span>
          <textarea
            id="rec-dismiss-reason"
            className="input"
            rows={3}
            value={dismissReason}
            onChange={(e) => setDismissReason(e.target.value)}
          />
        </label>
      </ConfirmModal>
    </section>
  );
}

export function CreditInvestigationQueuePage({ navigate, opsBase, showToast, isOperatingManager = false }) {
  const location = useLocation();
  const searchParams = useMemo(() => new URLSearchParams(location.search || ''), [location.search]);

  const urlTab = resolveInitialQueueTab(searchParams);
  const urlCustomerId = (() => {
    const raw = searchParams.get('customerId');
    return raw && Number.isFinite(Number(raw)) ? String(raw) : '';
  })();
  const [mainTab, setMainTab] = useState(urlTab);
  const [statusFilter, setStatusFilter] = useState(() => resolveInitialStatusFilter(searchParams, urlTab));
  const [search, setSearch] = useState('');
  const [customerIdFilter, setCustomerIdFilter] = useState(urlCustomerId);
  const [riskFilter, setRiskFilter] = useState('All');
  const [sort, setSort] = useState(urlTab === 'history' ? 'newest' : 'oldest');
  const [items, setItems] = useState([]);
  const [totalRecords, setTotalRecords] = useState(0);
  const [loading, setLoading] = useState(true);

  // Keep queue aligned when deep-links change (?tab=history, ?status=, ?customerId=).
  const deepLinkKey = `${urlTab}|${searchParams.get('filter') || searchParams.get('status') || ''}|${urlCustomerId}`;
  const [lastDeepLink, setLastDeepLink] = useState(deepLinkKey);
  if (deepLinkKey !== lastDeepLink) {
    setLastDeepLink(deepLinkKey);
    setMainTab(urlTab);
    setStatusFilter(resolveInitialStatusFilter(searchParams, urlTab));
    setCustomerIdFilter(urlCustomerId);
    setSort(urlTab === 'history' ? 'newest' : 'oldest');
  }

  function switchTab(tab) {
    setMainTab(tab);
    if (tab === 'applications') {
      setStatusFilter('Needs Decision');
      setSort('oldest');
    } else {
      setStatusFilter('Completed');
      setSort('newest');
    }
  }

  const filterKey = `${mainTab}|${statusFilter}|${search}|${riskFilter}|${sort}|${customerIdFilter}`;
  const pagination = useServerPagination({
    totalRecords,
    pageSize: DEFAULT_PAGE_SIZE,
    resetKey: filterKey,
  });

  useEffect(() => {
    let active = true;
    async function load() {
      setLoading(true);
      const res = await fetchCreditInvestigations({
        status: statusFilter,
        search: search.trim() || undefined,
        risk_level: riskFilter !== 'All' ? riskFilter : undefined,
        customer_id: customerIdFilter || undefined,
        sort,
        page: pagination.currentPage,
        limit: DEFAULT_PAGE_SIZE,
      });
      if (!active) return;
      if (res.success) {
        setItems((res.data || []).map(mapCreditReviewRow));
        setTotalRecords(Number(res.pagination?.total) || 0);
      } else {
        setItems([]);
        setTotalRecords(0);
        showToast?.(res.message || 'Failed to load credit investigations.', 'error');
      }
      setLoading(false);
    }
    load();
    return () => { active = false; };
  }, [mainTab, statusFilter, search, riskFilter, sort, pagination.currentPage, customerIdFilter, showToast]);

  const isOmQueue = isOperatingManager || String(opsBase || '').includes('/operating-manager');
  // OM routine Applications desk is retired — escalations live in Approval Center.
  // Keep customer-scoped Investigation History reachable from Customer Records.
  useEffect(() => {
    if (!isOmQueue) return;
    if (urlCustomerId) {
      if (mainTab !== 'history') setMainTab('history');
      if (statusFilter === 'Needs Decision' || statusFilter === 'Pending' || statusFilter === 'Revision Requested') {
        setStatusFilter('Completed');
      }
      return;
    }
    navigate(`${opsBase}/approval-center?tab=ci`, { replace: true });
  }, [isOmQueue, urlCustomerId, mainTab, statusFilter, navigate, opsBase]);

  const statusOptions = mainTab === 'history' ? BM_CI_HISTORY_FILTERS : BM_CI_APPLICATION_FILTERS;
  const isHistory = mainTab === 'history';

  if (isOmQueue && !urlCustomerId) {
    return <LoadingState message="Opening Approval Center…" />;
  }

  return (
    <div className="page">
      <section className="panel content-panel mb-4">
        <div className="list-section-header">
          <div>
            <h3>{isOmQueue ? 'Credit Investigation History' : 'Credit Investigations'}</h3>
            <p className="muted" style={{ marginTop: 4, marginBottom: 0 }}>
              {isOmQueue
                ? 'Read-only investigation history for this customer. High-limit escalations are decided in Approval Center.'
                : 'Review credit applications and prior Branch Manager decisions for this branch. Risk High / Medium / Low is a system heuristic from payment standing, utilization, overdue invoices, and KYC — not an official company risk policy.'}
            </p>
          </div>
        </div>
        {isOmQueue ? null : (
          <div className="segmented-control" style={{ marginTop: 12 }}>
            <button
              type="button"
              className={mainTab === 'applications' ? 'segment active' : 'segment'}
              onClick={() => switchTab('applications')}
            >
              Applications
            </button>
            <button
              type="button"
              className={mainTab === 'history' ? 'segment active' : 'segment'}
              onClick={() => switchTab('history')}
            >
              Investigation History
            </button>
            <button
              type="button"
              className={mainTab === 'recommendations' ? 'segment active' : 'segment'}
              onClick={() => switchTab('recommendations')}
            >
              Recommendations
            </button>
          </div>
        )}
      </section>

      {mainTab === 'recommendations' && !isOmQueue ? (
        <CreditRecommendationsPanel navigate={navigate} opsBase={opsBase} showToast={showToast} />
      ) : (
      <section className="panel content-panel">
        <div className="list-section-toolbar suppliers-toolbar" style={{ marginBottom: 12 }}>
          <div className="list-section-controls" style={{ flexWrap: 'wrap', gap: 8 }}>
            <div className="ci-search-field">
              <span className="ci-search-field__icon" aria-hidden="true">⌕</span>
              <input
                className="filter-input search"
                type="search"
                placeholder="Search customer, code, or CI ID"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                aria-label="Search credit investigations"
              />
            </div>
            <select className="filter-select" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
              {statusOptions.map((f) => (
                <option key={f.value} value={f.value}>{f.label}</option>
              ))}
            </select>
            <select className="filter-select" value={riskFilter} onChange={(e) => setRiskFilter(e.target.value)}>
              {['All', 'High', 'Medium', 'Low'].map((s) => (
                <option key={s} value={s}>{s === 'All' ? 'All Risk Levels' : `${s} Risk`}</option>
              ))}
            </select>
            <select className="filter-select" value={sort} onChange={(e) => setSort(e.target.value)}>
              <option value="oldest">Oldest First</option>
              <option value="newest">Newest Submitted</option>
              <option value="risk">Highest Risk First</option>
              <option value="updated">Recently Updated</option>
            </select>
            {customerIdFilter ? (
              <button
                className="button ghost"
                type="button"
                onClick={() => {
                  setCustomerIdFilter('');
                  navigate(
                    isOmQueue
                      ? `${opsBase}/approval-center?tab=ci`
                      : `${opsBase}/ci-approvals`,
                    { replace: true }
                  );
                }}
              >
                Clear customer filter
              </button>
            ) : null}
          </div>
        </div>

            {loading && !items.length ? (
          <LoadingState message={isHistory ? 'Loading investigation history…' : 'Loading applications…'} />
            ) : items.length ? (
              <>
                <div className="corvex-table-wrapper">
              <table className="corvex-table ci-queue-table">
                    <thead>
                  {isHistory ? (
                      <tr>
                      <th>Customer / CI</th>
                        <th>Reason</th>
                      <th>Preferred due day</th>
                        <th>Requested</th>
                      <th>Approved Limit</th>
                      <th>Approved due day</th>
                      <th>Final Decision</th>
                      <th>Remarks</th>
                      <th>BM</th>
                      <th>Decided At</th>
                      <th>Actions</th>
                    </tr>
                  ) : (
                    <tr>
                      <th>Customer / CI</th>
                      <th>Reason</th>
                      <th>Preferred due day</th>
                      <th>Requested</th>
                      <th>Current Limit</th>
                        <th>Outstanding</th>
                      <th>Risk</th>
                        <th>Submitted</th>
                      <th>Status</th>
                      <th>Actions</th>
                    </tr>
                  )}
                    </thead>
                    <tbody>
                      {items.map((row) => {
                    const aging = agingDaysManila(row.submissionDate);
                        return (
                          <tr
                            key={row.ciId}
                        className="clickable-row ci-queue-row"
                            onClick={() => navigate(`${opsBase}/ci-approvals/${row.ciId}`)}
                          >
                            <td>
                              <strong>{row.customerName}</strong>
                          <div className="muted ci-id-cell" style={{ fontSize: '0.78rem' }}>
                            CI #{row.ciId}
                            {row.customerCode ? ` · ${row.customerCode}` : ''}
                          </div>
                            </td>
                        <td>{row.reason || missingInfoLabel('not_provided')}</td>
                        <td>{formatEveryNthOfMonth(row.requestedPaymentDueDay)}</td>
                        <td>{formatCreditAmount(row.requestedLimit, { emptyLabel: missingInfoLabel('not_provided') })}</td>
                        {isHistory ? (
                          <>
                            <td>{formatCreditAmount(row.approvedLimit)}</td>
                            <td>{formatEveryNthOfMonth(row.approvedPaymentDueDay, 'not_on_file')}</td>
                            <td><StatusBadge status={row.displayStatus} /></td>
                            <td style={{ maxWidth: 220 }}>
                              {truncateText(row.decisionRemarks || row.rejectionReason, 72)}
                            </td>
                            <td>{textOrMissing(row.approvedBy, 'not_on_file')}</td>
                            <td>
                              {row.decidedAt
                                ? formatDisplayDateTime(row.decidedAt)
                                : missingInfoLabel('not_on_file')}
                            </td>
                            <td className="table-actions" onClick={(e) => e.stopPropagation()}>
                              <RowActionMenu
                                label={`Actions for CI #${row.ciId}`}
                                items={[
                                  {
                                    key: 'open',
                                    label: 'Open',
                                    onSelect: () => navigate(`${opsBase}/ci-approvals/${row.ciId}`),
                                  },
                                ]}
                              />
                            </td>
                          </>
                        ) : (
                          <>
                            <td>{formatCreditAmount(row.currentLimit)}</td>
                            <td>{formatCreditAmount(row.outstandingBalance, { emptyLabel: missingInfoLabel('no_records') })}</td>
                            <td>
                              <StatusBadge status={row.riskLevel || '—'} />
                              {row.riskLevel ? (
                                <span className="sr-only">{row.riskLevel} risk</span>
                              ) : null}
                            </td>
                            <td>
                              {formatDisplayDate(row.submissionDate)}
                              <div className="muted" style={{ fontSize: '0.75rem' }}>
                                {waitingLabelManila(row.submissionDate) || `${aging}d open`}
                              </div>
                            </td>
                            <td><StatusBadge status={row.displayStatus} /></td>
                            <td className="table-actions" onClick={(e) => e.stopPropagation()}>
                              <RowActionMenu
                                label={`Actions for CI #${row.ciId}`}
                                items={[
                                  {
                                    key: 'review',
                                    label: 'Review',
                                    onSelect: () => navigate(`${opsBase}/ci-approvals/${row.ciId}`),
                                  },
                                ]}
                              />
                            </td>
                          </>
                        )}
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
            title={isHistory ? 'No completed investigations' : 'No applications in this filter'}
            description={
              isHistory
                ? 'Approved and rejected credit investigations will appear here.'
                : 'Formal credit applications from Sales appear here after submission.'
            }
              />
            )}
          </section>
      )}
    </div>
  );
}

function remarksCopyForHint(hint) {
  if (hint === 'Revision Requested') {
    return {
      label: 'Revision instructions',
      placeholder: 'Tell Sales what to correct or attach before resubmitting.',
    };
  }
  if (hint === 'Rejected') {
    return {
      label: 'Rejection reason',
      placeholder: 'Required — explain why this application is declined.',
    };
  }
  if (hint === 'Approved') {
    return {
      label: 'Approval remarks (optional)',
      placeholder: 'Optional notes for the decision record.',
    };
  }
  return {
    label: 'Decision remarks',
    placeholder: 'Required for Request Revision and Reject.',
  };
}

function DecisionPanel({
  canDecide,
  awaitingSalesRevision,
  review,
  allowRevision,
  approvedLimit,
  setApprovedLimit,
  paymentDueDay,
  setPaymentDueDay,
  remarks,
  setRemarks,
  deciding,
  decide,
  decisionHint,
  setDecisionHint,
  stickyClass,
}) {
  if (awaitingSalesRevision) {
    return (
      <section className={`panel content-panel ${stickyClass || ''}`.trim()}>
        <div className="panel-section-header">
          <h3>Awaiting Sales Revision</h3>
          <p className="muted" style={{ margin: '4px 0 0' }}>
            Revision was requested. Decision buttons reopen after Sales updates and resubmits this investigation.
          </p>
        </div>
        <DetailRowsTable
          dense
          rows={[
            { label: 'Status', value: <StatusBadge status={review.displayStatus || review.status} /> },
            {
              label: 'Revision Instructions',
              value: textOrMissing(review.decisionRemarks || review.rejectionReason, 'not_provided'),
            },
            {
              label: 'Requested By',
              value: textOrMissing(review.approvedBy, 'not_on_file'),
            },
            {
              label: 'Requested At',
              value: review.decidedAt
                ? formatDisplayDateTime(review.decidedAt)
                : missingInfoLabel('not_on_file'),
            },
          ]}
        />
      </section>
    );
  }

  if (!canDecide) {
    return (
      <section className={`panel content-panel ${stickyClass || ''}`.trim()}>
        <div className="panel-section-header"><h3>Decision Record</h3></div>
        <DetailRowsTable
          dense
          rows={[
            { label: 'Status', value: <StatusBadge status={review.status} /> },
            { label: 'Approved Limit', value: formatCreditAmount(review.approvedLimit) },
            {
              label: 'Payment Due Day',
              value: formatEveryNthOfMonth(review.approvedPaymentDueDay, 'not_on_file'),
            },
            { label: 'Decided By', value: textOrMissing(review.approvedBy, 'not_on_file') },
            { label: 'Decided At', value: review.decidedAt ? formatDisplayDateTime(review.decidedAt) : missingInfoLabel('not_on_file') },
            { label: 'Remarks', value: textOrMissing(review.decisionRemarks || review.rejectionReason, 'not_provided') },
          ]}
        />
      </section>
    );
  }

  const remarksCopy = remarksCopyForHint(decisionHint);

  return (
    <section className={`panel content-panel ci-decision-panel ${stickyClass || ''}`.trim()}>
      <div className="panel-section-header">
        <h3>Decision</h3>
        <p className="muted" style={{ margin: '4px 0 0' }}>
          {allowRevision
            ? 'Enter the authorized limit and monthly payment due day. Suggested and requested amounts are guidance only.'
            : 'Limit increase — set limit and payment due day, then approve or reject. Request Revision is only for first-installment applications.'}
        </p>
      </div>
      <div className="form-group">
        <label htmlFor="ci-approved-limit">Approved Credit Limit (₱)</label>
        <input
          id="ci-approved-limit"
          type="number"
          min="0"
          step="0.01"
          value={approvedLimit}
          onChange={(e) => setApprovedLimit(e.target.value)}
          onFocus={() => setDecisionHint?.('Approved')}
          placeholder="Enter authorized limit"
        />
        <p className="muted" style={{ fontSize: '0.78rem', marginTop: 4 }}>
          Requested: {formatCreditAmount(review.requestedLimit, { emptyLabel: 'not provided' })}
          {' · '}
          Suggested: {formatCreditAmount(review.suggestion?.suggested_limit, { emptyLabel: 'none' })}
        </p>
      </div>
      <div className="form-group">
        <label htmlFor="ci-payment-due-day">Payment due day (1–28)</label>
        <select
          id="ci-payment-due-day"
          className="filter-select"
          value={paymentDueDay || ''}
          onChange={(e) => setPaymentDueDay(e.target.value)}
          onFocus={() => setDecisionHint?.('Approved')}
        >
          <option value="">Select day of month</option>
          {Array.from({ length: 28 }, (_, i) => i + 1).map((day) => (
            <option key={day} value={day}>
              {day}
              {Number(review.requestedPaymentDueDay) === day ? ' (customer preferred)' : ''}
              {Number(review.livePaymentDueDay) === day && Number(review.requestedPaymentDueDay) !== day
                ? ' (on file)'
                : ''}
            </option>
              ))}
            </select>
        <p className="muted" style={{ fontSize: '0.78rem', marginTop: 4 }}>
          Customer preferred:{' '}
          {review.requestedPaymentDueDay != null
            ? formatEveryNthOfMonth(review.requestedPaymentDueDay).toLowerCase()
            : 'not provided — Sales sets this on apply'}
          {' · '}
          On file:{' '}
          {review.livePaymentDueDay != null
            ? formatEveryNthOfMonth(review.livePaymentDueDay).toLowerCase()
            : 'none'}
        </p>
        <p className="muted" style={{ fontSize: '0.78rem', marginTop: 2 }}>
          Installment schedules lock to this day each month (one collection day per customer).
        </p>
          </div>
      <div className="form-group">
        <label htmlFor="ci-remarks">{remarksCopy.label}</label>
        <textarea
          id="ci-remarks"
          rows={3}
          value={remarks}
          onChange={(e) => setRemarks(e.target.value)}
          placeholder={
            allowRevision
              ? remarksCopy.placeholder
              : (decisionHint === 'Rejected'
                ? remarksCopy.placeholder
                : 'Optional notes for approval, or required rejection reason.')
          }
        />
      </div>
      <div className="ci-decision-actions" style={{ marginTop: 12 }}>
                            <button
          className="button ci-decision-btn"
                              type="button"
          disabled={deciding}
          onClick={() => { setDecisionHint?.('Approved'); decide('Approved'); }}
                            >
          Approve Application
                            </button>
        {allowRevision ? (
          <button
            className="button secondary ci-decision-btn"
            type="button"
            disabled={deciding}
            onClick={() => { setDecisionHint?.('Revision Requested'); decide('Revision Requested'); }}
          >
            Request Revision
                                  </button>
                                ) : null}
        <button
          className="button ghost ci-decision-btn"
          type="button"
          disabled={deciding}
          onClick={() => { setDecisionHint?.('Rejected'); decide('Rejected'); }}
        >
          Reject Application
                                </button>
                          </div>
        </section>
  );
}

function LabelWithHint({ label, hint }) {
  return (
    <span className="ci-label-with-hint">
      {label}
      {hint}
    </span>
  );
}

export function CreditInvestigationDetailPage({
  ciId,
  navigate,
  opsBase,
  showToast,
  variant = 'bm',
  listPath = null,
  fetchById = null,
  customerPath = null,
  paymentHistoryPath = null,
  autoOpenRevise = false,
}) {
  const isSalesView = variant === 'sales';
  const resolvedListPath = listPath
    || (isSalesView ? '/sales/credit-investigations' : `${opsBase}/ci-approvals`);
  const resolveCustomerPath = customerPath
    || ((id) => (isSalesView
      ? `/sales/customers/${id}?from=customers`
      : `${opsBase}/customers/${id}`));
  const resolvePaymentHistoryPath = paymentHistoryPath
    || ((id) => `${opsBase}/payment-history?customerId=${id}`);
  const loadInvestigation = fetchById
    || (isSalesView ? fetchSalesCreditInvestigationById : fetchCreditInvestigationById);

  const [review, setReview] = useState(null);
  const [loading, setLoading] = useState(true);
  const [deciding, setDeciding] = useState(false);
  const [approvedLimit, setApprovedLimit] = useState('');
  const [paymentDueDay, setPaymentDueDay] = useState('');
  const [remarks, setRemarks] = useState('');
  const [decisionHint, setDecisionHint] = useState(null);
  const [activeTab, setActiveTab] = useState('overview');
  const [pendingDecision, setPendingDecision] = useState(null);
  const [requestOpen, setRequestOpen] = useState(false);
  const [modalCustomer, setModalCustomer] = useState(null);
  const [openingRequest, setOpeningRequest] = useState(false);
  const [reviseAutoOpened, setReviseAutoOpened] = useState(false);
  const [consolidated, setConsolidated] = useState(null);
  const [consolidatedLoading, setConsolidatedLoading] = useState(false);
  const [consolidatedError, setConsolidatedError] = useState('');
  const [crossBranchAck, setCrossBranchAck] = useState(false);

  async function reload() {
    const res = await loadInvestigation(ciId);
    if (res.success && res.data) {
      const mapped = mapCreditReviewRow(res.data);
      setReview({
        ...mapped,
        raw: res.data,
        assignedSalesAgent: res.data.assigned_sales_agent_name || null,
        accountManager: res.data.account_manager_name || null,
        contactPhone: res.data.contact_phone || null,
        liveOutstanding: res.data.outstanding_balance,
        liveLimit: res.data.live_credit_limit != null ? Number(res.data.live_credit_limit) : null,
        revisionHistory: res.data.revision_history || res.data.revisionHistory || [],
        live: res.data.live || mapped.live || null,
      });
      // Do not copy requested/suggested into the authorized limit — BM must enter it.
      setApprovedLimit('');
      // Prefill due day from customer/SA suggestion first, else live day on file.
      const duePrefill = mapped.requestedPaymentDueDay
        ?? mapped.livePaymentDueDay
        ?? mapped.approvedPaymentDueDay
        ?? res.data.live?.financial?.payment_due_day
        ?? '';
      setPaymentDueDay(duePrefill !== '' && duePrefill != null ? String(duePrefill) : '');

      if (!isSalesView) {
        setConsolidatedLoading(true);
        setConsolidatedError('');
        setCrossBranchAck(false);
        const cons = await fetchCiConsolidatedVerification(ciId);
        if (cons.success) {
          setConsolidated(cons.data || null);
        } else {
          setConsolidated(null);
          setConsolidatedError(cons.message || 'Failed to load consolidated verification.');
        }
        setConsolidatedLoading(false);
      } else {
        setConsolidated(null);
        setConsolidatedError('');
      }
    } else {
      setReview(null);
      setConsolidated(null);
      showToast?.(res.message || 'Credit investigation not found.', 'error');
    }
  }

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      await reload();
      if (!cancelled) setLoading(false);
    }
    load();
    return () => { cancelled = true; };
  }, [ciId]);

  function requestDecide(status) {
    if (status === 'Approved' && !(Number(approvedLimit) > 0)) {
      showToast?.('Enter the authorized credit limit before approving.', 'error');
      return;
    }
    const dueDayNum = Number(paymentDueDay);
    if (status === 'Approved' && (!(dueDayNum >= 1 && dueDayNum <= 28))) {
      showToast?.('Select a payment due day (1–28) before approving.', 'error');
      return;
    }
    if (
      status === 'Approved'
      && consolidated?.summary?.requires_acknowledgment
      && !crossBranchAck
    ) {
      showToast?.(
        'Acknowledge unsettled obligations on linked other-branch records before approving.',
        'error'
      );
      return;
    }
    if ((status === 'Rejected' || status === 'Revision Requested') && !remarks.trim()) {
      showToast?.(
        status === 'Rejected'
          ? 'A rejection reason is required.'
          : 'Revision instructions are required.',
        'error'
      );
      return;
    }
    setPendingDecision(status);
  }

  async function confirmPendingDecision() {
    const status = pendingDecision;
    if (!status) return;

    setDeciding(true);
    const res = await patchCreditInvestigation(ciId, {
      status,
      approved_credit_limit: status === 'Approved' ? Number(approvedLimit) : undefined,
      approved_payment_due_day: status === 'Approved' ? Number(paymentDueDay) : undefined,
      rejection_reason: status === 'Rejected' ? remarks.trim() : undefined,
      decision_remarks: remarks.trim() || undefined,
      cross_branch_obligations_acknowledged: status === 'Approved' ? Boolean(crossBranchAck) : undefined,
    });
    setDeciding(false);
    if (!res.success) {
      showToast?.(res.message || 'Decision failed.', 'error');
      if (res.code === 'CROSS_BRANCH_ACK_REQUIRED') {
        setCrossBranchAck(false);
      }
      return;
    }
    setPendingDecision(null);
    showToast?.(res.message || `Marked ${status}.`, 'success');
    await reload();
  }

  function decisionModalCopy(status) {
    if (status === 'Approved') {
      return {
        title: 'Approve credit investigation?',
        description: 'This will authorize the credit limit and monthly payment due day below, then close the investigation as Approved.',
        confirmLabel: 'Approve Application',
        confirmTone: 'primary',
      };
    }
    if (status === 'Revision Requested') {
      return {
        title: 'Request revision?',
        description: 'Sales will be asked to update this application using your revision instructions.',
        confirmLabel: 'Request Revision',
        confirmTone: 'secondary',
      };
    }
    return {
      title: 'Reject credit investigation?',
      description: 'This will decline the application and notify Sales with your rejection reason.',
      confirmLabel: 'Reject Application',
      confirmTone: 'danger',
    };
  }

  async function openRequestModal(current = review) {
    if (!current?.customerId) return;
    setOpeningRequest(true);
    const customerRes = await fetchCustomerById(current.customerId);
    setOpeningRequest(false);
    if (!customerRes.success || !customerRes.data) {
      showToast?.(customerRes.message || 'Could not load customer for revision.', 'error');
      return;
    }
    setModalCustomer(customerRes.data);
    setRequestOpen(true);
  }

  useEffect(() => {
    if (!isSalesView || !autoOpenRevise || reviseAutoOpened || !review) return;
    if (review.status !== 'Revision Requested') return;
    setReviseAutoOpened(true);
    openRequestModal(review);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isSalesView, autoOpenRevise, reviseAutoOpened, review?.status, review?.customerId]);

  if (loading) return <LoadingState variant="detail" message="Loading credit investigation…" />;
  if (!review) {
    return (
      <EmptyState
        title="Credit investigation not found"
        description={isSalesView
          ? 'This credit review is not on your account.'
          : 'It may belong to another branch or no longer exist.'}
        actionLabel={isSalesView ? 'Back to Credit Reviews' : 'Back to Queue'}
        onAction={() => navigate(resolvedListPath)}
      />
    );
  }

  const snap = review.snapshot || {};
  const snapFin = snap.financial || {};
  const live = review.raw?.live || review.live || null;
  const liveFin = live?.financial || {};
  const awaitingSalesRevision = review.status === 'Revision Requested';
  const canDecide = !isSalesView && review.status === 'Pending';
  const canRerequest = isSalesView && (review.status === 'Rejected' || review.status === 'Revision Requested');
  const isRevision = review.status === 'Revision Requested';
  const openInvoices = liveFin.open_invoices || snapFin.open_invoices || [];
  const previousDecisions = live?.previous_decisions || snap.previous_decisions || [];
  const revisionHistory = review.revisionHistory || [];
  const payments = (liveFin.payment_history || review.paymentHistory || snapFin.payment_history || []).slice(0, 8);

  const evCustomer = { ...(live?.customer || {}), ...(snap?.customer || {}) };
  const evProfile = (snap?.customer?.registration_profile && Object.keys(snap.customer.registration_profile).length
    ? snap.customer.registration_profile
    : live?.customer?.registration_profile) || {};
  const evEmployment = evProfile.employment || evCustomer.employment || live?.customer?.employment || {};
  const evClassification = evCustomer.classification || evProfile.classification || null;
  const addressParts = [
    evCustomer.address_street || evProfile.address_street,
    evCustomer.address_barangay || evProfile.address_barangay,
    evCustomer.address_city || evProfile.address_city,
    evCustomer.address_province || evProfile.address_province,
    evCustomer.address_zip || evProfile.address_zip,
  ].filter((part) => part && String(part).trim());
  const evAddress = addressParts.length ? addressParts.join(', ') : (evCustomer.address || evProfile.address || null);
  const employer = evEmployment.employer_or_occupation || evEmployment.employer_name || null;
  const hasDoc = Boolean(evProfile.business_document || evCustomer.has_business_document);
  const showBusinessBlock = Boolean(
    evProfile.business_type || evProfile.store_type
    || evProfile.years_of_operation != null || evProfile.business_document
    || evCustomer.customer_type === 'Business'
    || evCustomer.business_name,
  );

  const displayCurrentLimit = resolveCurrentCreditLimit({
    snapshotLimit: review.snapshotCreditLimit ?? review.currentLimit,
    liveLimit: liveFin.credit_limit ?? review.liveLimit ?? review.liveCreditLimit,
  });

  const allowRevision = isFirstInstallmentApplication({
    reason: review.reason,
    currentLimit: displayCurrentLimit,
    liveCreditLimit: liveFin.credit_limit ?? review.liveLimit ?? review.liveCreditLimit,
    snapshotCreditLimit: review.snapshotCreditLimit,
  });

  const findings = buildReviewConsiderations(review, { snapFin, liveFin, evCustomer, evEmployment });
  const waiting = waitingLabelManila(review.submissionDate);

  const civilStatus = evCustomer.civil_status || evProfile.civil_status || null;
  const maidenName = evCustomer.mothers_maiden_name || evProfile.mothers_maiden_name || null;
  const altF = evCustomer.contact_person_fname || evProfile.contact_person_fname || null;
  const altM = evCustomer.contact_person_mname || evProfile.contact_person_mname || null;
  const altL = evCustomer.contact_person_lname || evProfile.contact_person_lname || null;
  const altPhone = evCustomer.contact_person_phone || evProfile.contact_person_phone || null;
  const altRel = evCustomer.contact_person_relationship || evProfile.contact_person_relationship || null;
  const altName = [altF, altM, altL].filter(Boolean).join(' ') || null;
  const idType = evCustomer.id_type || evProfile.id_type || null;
  const idNumber = evCustomer.id_number || evProfile.id_number || null;
  const idPhoto = evCustomer.id_photo || evProfile.id_photo || null;

  const riskReasons = review.riskReasons || [];
  const suggestionMsg = sanitizeBmSuggestionMessage(review.suggestion?.message);

  const decisionProps = {
    canDecide,
    awaitingSalesRevision,
    review,
    allowRevision,
    approvedLimit,
    setApprovedLimit,
    paymentDueDay,
    setPaymentDueDay,
    remarks,
    setRemarks,
    deciding: deciding || Boolean(pendingDecision),
    decide: requestDecide,
    decisionHint,
    setDecisionHint,
  };

  const modalCopy = pendingDecision ? decisionModalCopy(pendingDecision) : null;
  const modalDetails = pendingDecision ? [
    { label: 'Customer', value: review.customerName },
    { label: 'CI', value: `#${review.ciId}${review.customerCode ? ` · ${review.customerCode}` : ''}` },
    { label: 'Decision', value: pendingDecision === 'Revision Requested' ? 'Request Revision' : pendingDecision },
    ...(pendingDecision === 'Approved'
      ? [
        { label: 'Approved Limit', value: formatCreditAmount(Number(approvedLimit)) },
        { label: 'Payment Due Day', value: formatEveryNthOfMonth(paymentDueDay) },
      ]
      : []),
    ...(remarks.trim()
      ? [{
        label: pendingDecision === 'Rejected'
          ? 'Rejection Reason'
          : pendingDecision === 'Revision Requested'
            ? 'Revision Instructions'
            : 'Remarks',
        value: remarks.trim(),
        fullWidth: true,
      }]
      : []),
  ] : [];

  const firstCredit = !(Number(displayCurrentLimit) > 0)
    && !(Number(modalCustomer?.creditInfo?.credit_limit || modalCustomer?.credit_limit) > 0);

  return (
    <div className="page ci-case-page">
      <section className="panel content-panel">
        <div className="panel-section-header" style={{ alignItems: 'flex-start' }}>
          <div>
            <button
              className="button ghost"
              type="button"
              style={{ paddingLeft: 0, marginBottom: 4 }}
              onClick={() => navigate(resolvedListPath)}
            >
              {isSalesView ? '← Back to Credit Reviews' : '← Back to queue'}
            </button>
            <h3 className="ci-case-title" style={{ margin: 0 }}>{review.customerName}</h3>
            <p className="ci-case-ref" style={{ marginTop: 6, marginBottom: 0 }}>
              <strong>CI #{review.ciId}</strong>
              {review.customerCode ? ` · ${review.customerCode}` : ''}
            </p>
            <p className="muted" style={{ marginTop: 4, marginBottom: 0 }}>
              {review.reason || missingInfoLabel('not_provided')}
              {' · '}
              Submitted {formatDisplayDateTime(review.submissionDate)}
              {waiting ? ` · ${waiting}` : ''}
            </p>
            <p className="muted" style={{ marginTop: 4, marginBottom: 0 }}>
              {review.raw?.branch_name || missingInfoLabel('not_on_file')}
              {' · Sales: '}
              {textOrMissing(review.assignedSalesAgent || review.submittedBy, 'not_on_file')}
            </p>
          </div>
          <StatusBadge status={review.displayStatus} />
        </div>

        <div className="ci-summary-strip">
          <div className="ci-summary-item">
            <span className="muted">Requested</span>
            <strong>{formatCreditAmount(review.requestedLimit, { emptyLabel: missingInfoLabel('not_provided') })}</strong>
          </div>
          <div className="ci-summary-item">
            <span className="muted">Preferred due day</span>
            <strong>{formatEveryNthOfMonth(review.requestedPaymentDueDay)}</strong>
          </div>
          <div className="ci-summary-item">
            <span className="muted">Suggested</span>
            <strong>{formatCreditAmount(review.suggestion?.suggested_limit)}</strong>
          </div>
          <div className="ci-summary-item">
            <span className="muted">Current Limit</span>
            <strong>{formatCreditAmount(displayCurrentLimit)}</strong>
          </div>
          <div className="ci-summary-item">
            <span className="muted">Outstanding</span>
            <strong>{formatCreditAmount(liveFin.outstanding_balance ?? review.liveOutstanding ?? review.outstandingBalance, { emptyLabel: missingInfoLabel('no_records') })}</strong>
          </div>
          <div className="ci-summary-item">
            <span className="muted">Risk</span>
            <strong><StatusBadge status={review.riskLevel || '—'} /></strong>
          </div>
          <div className="ci-summary-item">
            <span className="muted">KYC</span>
            <strong>{textOrMissing(evCustomer.id_verification_status, 'pending_verification')}</strong>
          </div>
        </div>

        <div className="ci-findings" role="region" aria-label="Review considerations">
          <h4 className="subsection-title" style={{ marginTop: 16 }}>Review Considerations</h4>
          {findings.length ? (
            <ul className="ci-findings-list">
              {findings.map((f) => (
                <li key={f.key}>{f.text}</li>
              ))}
            </ul>
          ) : (
            <EmptyState compact icon="success" title="No special concerns flagged for this application." />
          )}
        </div>

        <div className="flex flex-wrap gap-2" style={{ marginTop: 12 }}>
          {review.customerId ? (
            <>
          <button
            className="button secondary"
            type="button"
                onClick={() => navigate(resolveCustomerPath(review.customerId))}
          >
                {isSalesView ? 'Customer Details' : 'Open Customer'}
          </button>
              {!isSalesView ? (
          <button
            className="button secondary"
            type="button"
                  onClick={() => navigate(resolvePaymentHistoryPath(review.customerId))}
          >
                  Payment History
          </button>
              ) : null}
              {canRerequest ? (
                <button
                  className="button"
                  type="button"
                  disabled={openingRequest}
                  onClick={openRequestModal}
                >
                  {openingRequest
                    ? 'Loading…'
                    : (isRevision ? 'Revise and Resubmit' : 'Reapply for Credit')}
                </button>
              ) : null}
            </>
          ) : null}
        </div>
      </section>

      <div className={`ci-case-layout${isSalesView ? ' ci-case-layout--readonly' : ''}`}>
        <div className="ci-case-main">
          <div className="segmented-control" style={{ marginBottom: 12, flexWrap: 'wrap' }}>
            {DETAIL_TABS.map((tab) => (
              <button
                key={tab.key}
                type="button"
                className={activeTab === tab.key ? 'segment active' : 'segment'}
                onClick={() => setActiveTab(tab.key)}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {activeTab === 'overview' ? (
      <section className="panel content-panel">
        <DetailRowsTable
                dense
          rows={[
                  { label: 'Customer', value: review.customerName },
                  { label: 'Customer Code', value: textOrMissing(review.customerCode, 'not_on_file') },
                  { label: 'Contact', value: textOrMissing(review.contactPhone, 'not_on_file') },
                  { label: 'Application Reason', value: textOrMissing(review.reason, 'not_provided') },
                  {
                    label: 'Preferred Due Day',
                    value: formatEveryNthOfMonth(review.requestedPaymentDueDay),
                  },
                  { label: 'Sales Remarks', value: textOrMissing(review.requestRemarks, 'not_provided') },
                  {
                    label: 'Credit Data Consent',
                    value: review.creditConsentVersion
                      ? `${review.creditConsentVersion}${review.creditConsentAcknowledgedAt ? ` · ${new Date(review.creditConsentAcknowledgedAt).toLocaleString()}` : ''}`
                      : textOrMissing(null, 'not_on_file'),
                  },
                  { label: 'Assigned Sales Agent', value: textOrMissing(review.assignedSalesAgent, 'not_on_file') },
                  ...(review.accountManager
                    ? [{ label: 'Account Manager', value: review.accountManager }]
                    : []),
                  { label: 'Submitted By', value: textOrMissing(review.submittedBy, 'not_on_file') },
                  { label: 'Investigation Status', value: <StatusBadge status={review.displayStatus} /> },
          ]}
        />
      </section>
          ) : null}

          {activeTab === 'financials' ? (
            <>
      <section className="panel content-panel">
                <div className="panel-section-header">
                  <h3>Credit Position</h3>
                  <p className="muted">Live account figures since the application was submitted.</p>
                </div>
        <DetailRowsTable
                  dense
          rows={[
                    { label: 'Current Outstanding', value: formatCreditAmount(liveFin.outstanding_balance ?? review.liveOutstanding, { emptyLabel: missingInfoLabel('no_records') }) },
                    { label: 'Current Credit Limit', value: formatCreditAmount(displayCurrentLimit) },
                    { label: 'Remaining Credit', value: formatCreditAmount(liveFin.remaining_credit) },
                    { label: 'Current Utilization', value: liveFin.utilization_pct != null ? `${liveFin.utilization_pct}%` : missingInfoLabel('not_on_file') },
                    { label: 'Current Overdue Amount', value: formatCreditAmount(liveFin.overdue_amount, { emptyLabel: missingInfoLabel('no_records') }) },
                    ...(liveFin.days_overdue != null
                      ? creditProfileRows(liveFin).filter((row) => ['Days overdue', 'Delinquency status', 'Credit exposure'].includes(row.label))
                      : []),
                  ]}
                />
      </section>

      <section className="panel content-panel">
                <div className="panel-section-header">
                  <h3>Submitted Snapshot</h3>
                  <p className="muted">
                    Frozen at submission
                    {snap.captured_at ? ` · ${formatDisplayDateTime(snap.captured_at)}` : ''}
                  </p>
                </div>
        <DetailRowsTable
                  dense
          rows={[
                    { label: 'Outstanding Balance', value: formatCreditAmount(snapFin.outstanding_balance, { emptyLabel: missingInfoLabel('no_records') }) },
                    { label: 'Existing Credit Limit', value: formatCreditAmount(snapFin.credit_limit) },
                    {
                      label: 'Payment Due Day On File',
                      value: formatEveryNthOfMonth(
                        liveFin.payment_due_day ?? review.livePaymentDueDay,
                        'not_on_file',
                      ),
                    },
                    { label: 'Requested Credit Limit', value: formatCreditAmount(review.requestedLimit, { emptyLabel: missingInfoLabel('not_provided') }) },
                    {
                      label: 'Customer Preferred Due Day',
                      value: formatEveryNthOfMonth(review.requestedPaymentDueDay),
                    },
                    { label: 'Utilization', value: snapFin.utilization_pct != null ? `${snapFin.utilization_pct}%` : missingInfoLabel('not_on_file') },
                    { label: 'Overdue Invoices', value: snapFin.overdue_count != null ? String(snapFin.overdue_count) : missingInfoLabel('no_records') },
                    { label: 'Overdue Amount', value: formatCreditAmount(snapFin.overdue_amount, { emptyLabel: missingInfoLabel('no_records') }) },
                  ]}
                />
      </section>

      <section className="panel content-panel">
                <div className="panel-section-header"><h3>Payment Performance</h3></div>
                {payments.length ? (
                  <div className="corvex-table-wrapper">
                    <table className="corvex-table">
                      <thead>
                        <tr>
                          <th>Date</th>
                          <th>Amount</th>
                          <th>Remaining</th>
                          <th>Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {payments.map((payment, index) => (
                          <tr key={payment.credit_id || payment.collection_id || index}>
                            <td>{formatDisplayDate(payment.payment_date || payment.date)}</td>
                            <td>{formatCurrency(payment.amount || payment.amount_paid || 0)}</td>
                            <td>{payment.remaining_balance != null ? formatCurrency(payment.remaining_balance) : '—'}</td>
                            <td><StatusBadge status={payment.payment_status || payment.status || '—'} /></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <p className="muted">{missingInfoLabel('no_records')}</p>
                )}
              </section>

              <section className="panel content-panel">
                <div className="panel-section-header"><h3>Sales / Recent Activity</h3></div>
        <DetailRowsTable
                  dense
          rows={[
                    { label: 'Most Recent Payment', value: (liveFin.last_collection_date || snapFin.last_collection_date)
                      ? formatDisplayDate(liveFin.last_collection_date || snapFin.last_collection_date)
                      : missingInfoLabel('no_records') },
                    { label: 'Most Recent Sale', value: (liveFin.last_sales_visit || snapFin.last_sales_visit)
                      ? formatDisplayDate(liveFin.last_sales_visit || snapFin.last_sales_visit)
                      : missingInfoLabel('no_records') },
                    { label: 'Open Invoices', value: String(openInvoices.length) },
                  ]}
                />
        {openInvoices.length ? (
                  <div className="corvex-table-wrapper" style={{ marginTop: 12 }}>
            <table className="corvex-table">
              <thead>
                <tr>
                  <th>Invoice</th>
                          <th>Due</th>
                  <th>Remaining</th>
                  <th>Days Overdue</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                        {openInvoices.slice(0, 15).map((inv) => (
                  <tr key={inv.invoice_number || inv.sales_invoices_id || `${inv.due_date}-${inv.total_amount}`}>
                    <td>{inv.invoice_number || '—'}</td>
                    <td>{inv.due_date ? formatDisplayDate(inv.due_date) : '—'}</td>
                    <td>{formatCurrency(inv.remaining_balance != null ? inv.remaining_balance : inv.total_amount || 0)}</td>
                            <td>{inv.due_date ? agingDaysManila(inv.due_date) : '—'}</td>
                    <td><StatusBadge status={inv.status || '—'} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
                ) : null}
              </section>
            </>
          ) : null}

          {activeTab === 'risk' ? (
            <section className="panel content-panel">
              <div className="panel-section-header">
                <h3>Risk & Eligibility</h3>
                <p className="muted">
                  System heuristic from account evidence. Not an official company risk grade until credit policy confirms the thresholds.
                </p>
              </div>
              <DetailRowsTable
                dense
                rows={[
                  {
                    key: 'risk-classification',
                    label: (
                      <LabelWithHint
                        label="Risk classification (heuristic)"
                        hint={(
                          <InfoHint label="About risk classification">
                            {riskReasons.length
                              ? (
                                <>
                                  <p style={{ margin: '0 0 8px' }}>
                                    Heuristic only — High / Medium / Low cutoffs are system defaults, not approved BH policy.
                                  </p>
                                  <ul className="info-hint__list">
                                    {riskReasons.map((reason) => (
                                      <li key={reason}>{reason}</li>
                                    ))}
                                  </ul>
                                </>
                              )
                              : 'No risk findings were recorded for this assessment.'}
                          </InfoHint>
                        )}
                      />
                    ),
                    value: <StatusBadge status={review.riskLevel || '—'} />,
                  },
                  {
                    key: 'risk-score',
                    label: (
                      <LabelWithHint
                        label="Risk score (heuristic)"
                        hint={(
                          <InfoHint label="About risk score">
                            {review.riskScore != null
                              ? `Recorded heuristic score: ${review.riskScore}. Same assessment findings as Risk classification. Not an official company credit score.`
                              : 'No risk score is on file for this investigation.'}
                          </InfoHint>
                        )}
                      />
                    ),
                    value: review.riskScore != null ? String(review.riskScore) : missingInfoLabel('not_on_file'),
                  },
                  { key: 'bureau-score', label: 'Credit Score (bureau)', value: missingInfoLabel('not_on_file') },
                  {
                    key: 'suggested-limit',
                    label: (
                      <LabelWithHint
                        label="Suggested Limit"
                        hint={(
                          <InfoHint label="About suggested limit">
                            {suggestionMsg
                              || (review.suggestion?.suggested_limit != null
                                ? `System suggested ${formatCreditAmount(review.suggestion.suggested_limit)} from available income/revenue evidence.`
                                : 'No numeric suggestion is available from the current evidence.')}
                          </InfoHint>
                        )}
                      />
                    ),
                    value: formatCreditAmount(review.suggestion?.suggested_limit),
                  },
                  {
                    key: 'recommendation-notes',
                    label: 'Recommendation Notes',
                    value: textOrMissing(suggestionMsg, 'not_on_file'),
                  },
                  {
                    key: 'eligible-increase',
                    label: 'Eligible for Increase',
                    value: review.suggestion?.eligible === true
                      ? 'Yes'
                      : review.suggestion?.eligible === false
                        ? 'No / caution'
                        : missingInfoLabel('not_on_file'),
                  },
                ]}
              />
              {riskReasons.length ? (
                <>
                  <h4 className="subsection-title">Findings</h4>
                  <ul>
                    {riskReasons.map((reason) => (
                      <li key={reason}>{reason}</li>
                    ))}
                  </ul>
                </>
              ) : (
                <EmptyState compact icon="success" title="No risk findings recorded." />
        )}
      </section>
          ) : null}

          {activeTab === 'customer' ? (
            <>
              <section className="panel content-panel">
                <div className="panel-section-header"><h3>Customer Profile</h3></div>
                <DetailRowsTable
                  dense
                  rows={[
                    { label: 'Business Name', value: textOrMissing(evCustomer.business_name || snap?.customer?.business_name, 'not_on_file') },
                    ...(evClassification ? [{ label: 'Classification', value: evClassification }] : []),
                    { label: 'Civil Status', value: textOrMissing(civilStatus, 'not_provided') },
                    { label: "Mother's Maiden Name", value: textOrMissing(maidenName, 'not_provided') },
                    { label: 'Territory', value: textOrMissing(evCustomer.territory_name || snap?.customer?.territory_name, 'not_on_file') },
                    ...(evAddress ? [{ label: 'Address', value: evAddress }] : []),
                    { label: 'KYC / ID Status', value: textOrMissing(evCustomer.id_verification_status, 'pending_verification') },
                  ]}
                />
              </section>

              <section className="panel content-panel">
                <div className="panel-section-header"><h3>Alternate Contact</h3></div>
                <DetailRowsTable
                  dense
                  rows={[
                    { label: 'Contact Name', value: textOrMissing(altName, 'not_provided') },
                    { label: 'Relationship', value: textOrMissing(altRel, 'not_provided') },
                    { label: 'Phone', value: textOrMissing(altPhone, 'not_provided') },
                  ]}
                />
              </section>

              <section className="panel content-panel">
                <div className="panel-section-header"><h3>Employment & Income</h3></div>
                <DetailRowsTable
                  dense
                  rows={[
                    {
                      label: 'Employment Status',
                      value: textOrMissing(
                        evEmployment.employment_status || evEmployment.status || liveFin.employment_status || snapFin.employment_status,
                        'not_provided'
                      ),
                    },
                    ...(employer ? [{ label: 'Employer / Occupation', value: employer }] : []),
                    {
                      label: 'Monthly Income',
                      value: formatCreditAmount(
                        evEmployment.monthly_income ?? liveFin.monthly_income ?? snapFin.monthly_income,
                        { emptyLabel: missingInfoLabel('not_provided') }
                      ),
                    },
                  ]}
                />
              </section>

              <section className="panel content-panel">
                <div className="panel-section-header"><h3>Identity Document</h3></div>
                <DetailRowsTable
                  dense
                  rows={[
                    { label: 'ID Type', value: textOrMissing(idType, 'not_provided') },
                    { label: 'ID Number', value: textOrMissing(idNumber, 'not_provided') },
                    {
                      label: 'ID Photo',
                      value: idPhoto
                        ? (
                          <a href={idPhoto} target="_blank" rel="noreferrer" className="ci-id-photo-link">
                            View ID photo
                          </a>
                        )
                        : missingInfoLabel('not_provided'),
                    },
                  ]}
                />
                {idPhoto && (String(idPhoto).startsWith('data:image') || /\.(png|jpe?g|webp|gif)(\?|$)/i.test(String(idPhoto))) ? (
                  <div className="ci-id-photo-preview">
                    <img src={idPhoto} alt="Submitted ID" />
                  </div>
                ) : null}
              </section>

              {showBusinessBlock ? (
                <section className="panel content-panel">
                  <div className="panel-section-header"><h3>Business Evidence</h3></div>
                  <DetailRowsTable
                    dense
                    rows={[
                      { label: 'Business Type', value: textOrMissing(evProfile.business_type, 'not_provided') },
                      { label: 'Store Type', value: textOrMissing(evProfile.store_type, 'not_provided') },
                      {
                        label: 'Years of Operation',
                        value: evProfile.years_of_operation != null && evProfile.years_of_operation !== ''
                          ? String(evProfile.years_of_operation)
                          : missingInfoLabel('not_provided'),
                      },
                      { label: 'Business Document', value: hasDoc ? 'Attached at registration' : missingInfoLabel('not_provided') },
                      {
                        label: 'Est. Monthly Revenue',
                        value: formatCreditAmount(snapFin.estimated_monthly_revenue ?? liveFin.estimated_monthly_revenue, { emptyLabel: missingInfoLabel('not_provided') }),
                      },
                      {
                        label: 'Existing Obligations',
                        value: formatCreditAmount(snapFin.existing_obligations ?? liveFin.existing_obligations, { emptyLabel: missingInfoLabel('not_provided') }),
                      },
                    ]}
                  />
                </section>
              ) : null}
            </>
          ) : null}

          {activeTab === 'history' ? (
            <>
      <section className="panel content-panel">
        <div className="panel-section-header"><h3>Previous Credit Decisions</h3></div>
        {previousDecisions.length ? (
          <div className="corvex-table-wrapper">
            <table className="corvex-table">
              <thead>
                <tr>
                  <th>CI</th>
                  <th>Decision</th>
                  <th>Limit</th>
                  <th>By</th>
                  <th>Date</th>
                  <th>Notes</th>
                </tr>
              </thead>
              <tbody>
                {previousDecisions.map((d) => (
                  <tr key={d.ci_id}>
                    <td>#{d.ci_id}</td>
                    <td><StatusBadge status={d.status} /></td>
                            <td>{formatCreditAmount(d.approved_credit_limit ?? d.requested_credit_limit)}</td>
                            <td>{d.decided_by || d.decided_by_name || '—'}</td>
                    <td>{d.decided_at ? formatDisplayDateTime(d.decided_at) : '—'}</td>
                    <td>{d.decision_remarks || d.rejection_reason || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
                  <p className="muted">{missingInfoLabel('no_records')}</p>
        )}
              </section>

              <section className="panel content-panel">
                <div className="panel-section-header"><h3>Investigation Activity</h3></div>
        {revisionHistory.length ? (
            <ul>
              {revisionHistory.slice().reverse().map((event, index) => (
                <li key={`${event.at}-${index}`}>
                        {event.event} · {event.previous_status || '—'} → {event.new_status || 'Pending'}
                        {' · '}
                        {event.at ? formatDisplayDateTime(event.at) : '—'}
                  {event.remarks ? ` · ${event.remarks}` : ''}
                </li>
              ))}
            </ul>
                ) : (
                  <EmptyState compact icon="audit" title="No revision trail on this investigation yet." />
                )}
              </section>
          </>
        ) : null}

          {!isSalesView ? (
            <ConsolidatedObligationsPanel
              loading={consolidatedLoading}
              error={consolidatedError}
              data={consolidated}
              acknowledged={crossBranchAck}
              onAcknowledgeChange={setCrossBranchAck}
              showAcknowledge={canDecide}
            />
          ) : null}

          {!isSalesView ? (
            <div className="ci-decision-mobile">
              <DecisionPanel {...decisionProps} />
            </div>
          ) : null}

            </div>

        {!isSalesView ? (
          <aside className="ci-case-aside">
            <DecisionPanel {...decisionProps} stickyClass="ci-decision-sticky" />
          </aside>
        ) : null}
          </div>

      {!isSalesView ? (
        <ConfirmModal
          open={Boolean(pendingDecision)}
          title={modalCopy?.title || 'Confirm decision'}
          description={modalCopy?.description}
          details={modalDetails}
          confirmLabel={modalCopy?.confirmLabel || 'Confirm'}
          confirmTone={modalCopy?.confirmTone || 'primary'}
          cancelLabel="Cancel"
          busy={deciding}
          busyLabel="Submitting…"
          onCancel={() => {
            if (!deciding) setPendingDecision(null);
          }}
          onConfirm={confirmPendingDecision}
        />
      ) : (
        <CreditReviewRequestModal
          open={requestOpen}
          customer={modalCustomer}
          isFirstCredit={firstCredit}
          onClose={() => {
            setRequestOpen(false);
            setModalCustomer(null);
          }}
          showToast={showToast}
          defaultReason={review.reason || ''}
          defaultRequestedLimit={review.requestedLimit != null ? review.requestedLimit : ''}
          defaultRequestedPaymentDueDay={review.requestedPaymentDueDay != null ? review.requestedPaymentDueDay : ''}
          defaultRemarks={review.requestRemarks || ''}
          resubmitCiId={isRevision ? review.ciId : null}
          onSubmitted={async (newId) => {
            setRequestOpen(false);
            setModalCustomer(null);
            if (newId) {
              navigate(`/sales/credit-investigations/${newId}`);
              await reload();
            } else {
              navigate(resolvedListPath);
            }
          }}
        />
      )}
    </div>
  );
}
