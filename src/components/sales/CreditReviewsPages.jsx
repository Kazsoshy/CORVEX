import { useEffect, useMemo, useState } from 'react';
import { useLocation } from 'react-router-dom';
import {
  fetchCustomerById,
  fetchSalesCreditInvestigationById,
  fetchSalesCreditInvestigations,
  fetchSalesCreditRecommendations,
} from '../../api/salesService';
import { formatDisplayDate, formatDisplayDateTime } from '../../utils/formatters.js';
import { usePagination } from '../../hooks/usePagination';
import {
  SALES_CI_HISTORY_FILTERS,
  SALES_CI_OPEN_FILTERS,
  formatCreditAmount,
  formatEveryNthOfMonth,
  mapCreditReviewRow,
  missingInfoLabel,
} from '../../utils/creditReview';
import { EmptyState } from '../shared/EmptyState';
import { LoadingState } from '../shared/LoadingState';
import { Pagination } from '../shared/Pagination';
import { RowActionMenu } from '../shared/RowActionMenu';
import { StatusBadge } from '../StatusBadge';
import { CreditReviewRequestModal } from '../shared/CreditReviewRequestModal';
import { CreditInvestigationDetailPage } from '../branchManager/CreditInvestigationPages.jsx';

const REC_REASON_MAP = {
  'First Limit': 'First installment',
  'Limit Increase': 'Need higher limit',
  Delinquency: 'Customer over limit but wants another sale',
  'Initial CI': 'First installment',
  KYC: 'Other',
  Exposure: 'Customer over limit but wants another sale',
  'Collector Flag': 'Other',
};

function resolveSalesListApiStatus(mainTab, filter) {
  if (mainTab === 'history') {
    if (filter === 'Completed') return 'Completed';
    if (filter === 'Approved' || filter === 'Rejected') return filter;
    return 'Completed';
  }
  if (filter === 'Open') return 'Open';
  if (filter === 'Needs BM') return 'Pending';
  if (filter === 'Needs More Info') return 'Revision Requested';
  return 'Open';
}

function parseSalesListState(search) {
  const params = new URLSearchParams(search || '');
  const tabRaw = String(params.get('tab') || 'open').toLowerCase();
  const mainTab = tabRaw === 'history'
    ? 'history'
    : tabRaw === 'recommended' || tabRaw === 'recommendations'
      ? 'recommended'
      : 'open';
  if (mainTab === 'recommended') {
    return { mainTab, filter: 'Recommended' };
  }
  const filterOptions = mainTab === 'history' ? SALES_CI_HISTORY_FILTERS : SALES_CI_OPEN_FILTERS;
  const filterRaw = decodeURIComponent(params.get('filter') || '').replace(/\+/g, ' ').trim();
  const matched = filterOptions.find((f) => f.value === filterRaw || f.label === filterRaw);
  return {
    mainTab,
    filter: matched?.value || filterOptions[0].value,
  };
}

function truncateText(value, max = 72) {
  if (value == null || value === '') return missingInfoLabel('not_provided');
  const text = String(value);
  if (text.length <= max) return text;
  return `${text.slice(0, max - 1)}…`;
}

export function SalesCreditReviewsPage({ navigate, showToast }) {
  const location = useLocation();
  const initial = useMemo(() => parseSalesListState(location.search), []);
  const [mainTab, setMainTab] = useState(initial.mainTab);
  const [filter, setFilter] = useState(initial.filter);
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(() => initial.mainTab !== 'recommended');
  const [recommendations, setRecommendations] = useState([]);
  const [recLoading, setRecLoading] = useState(() => initial.mainTab === 'recommended');
  const [requestCustomer, setRequestCustomer] = useState(null);
  const [requestReason, setRequestReason] = useState('');
  const [convertingId, setConvertingId] = useState(null);

  const isHistory = mainTab === 'history';
  const isRecommended = mainTab === 'recommended';
  const filterOptions = isRecommended
    ? []
    : isHistory
      ? SALES_CI_HISTORY_FILTERS
      : SALES_CI_OPEN_FILTERS;

  function syncListUrl(nextTab, nextFilter, { replace = true } = {}) {
    const params = new URLSearchParams(location.search || '');
    params.set('tab', nextTab);
    if (nextTab === 'recommended') params.delete('filter');
    else params.set('filter', nextFilter);
    params.delete('customerId');
    const next = params.toString();
    navigate(
      next ? `/sales/credit-investigations?${next}` : '/sales/credit-investigations',
      { replace }
    );
  }

  function switchTab(nextTab) {
    const nextFilter = nextTab === 'recommended'
      ? 'Recommended'
      : (nextTab === 'history' ? SALES_CI_HISTORY_FILTERS : SALES_CI_OPEN_FILTERS)[0].value;
    setMainTab(nextTab);
    setFilter(nextFilter);
    syncListUrl(nextTab, nextFilter);
  }

  function changeFilter(nextFilter) {
    setFilter(nextFilter);
    syncListUrl(mainTab, nextFilter);
  }

  useEffect(() => {
    const parsed = parseSalesListState(location.search);
    setMainTab(parsed.mainTab);
    setFilter(parsed.filter);
  }, [location.search]);

  // Apply for Credit from customers / Log Sale: /sales/credit-investigations?customerId=
  useEffect(() => {
    const params = new URLSearchParams(location.search || '');
    const rawId = params.get('customerId');
    if (!rawId) return;
    const customerId = Number(rawId);
    if (!Number.isFinite(customerId)) return;

    let cancelled = false;
    (async () => {
      const customerRes = await fetchCustomerById(customerId);
      if (cancelled) return;
      if (!customerRes.success || !customerRes.data) {
        showToast?.(customerRes.message || 'Customer not found for credit application.', 'error');
        return;
      }
      const limit = Number(
        customerRes.data.creditInfo?.credit_limit
        ?? customerRes.data.credit_info?.credit_limit
        ?? customerRes.data.credit_limit
        ?? 0
      );
      setRequestReason(limit > 0 ? 'Need higher limit' : 'First installment');
      setRequestCustomer(customerRes.data);
      params.delete('customerId');
      if (!params.get('tab')) params.set('tab', mainTab);
      if (!params.get('filter')) params.set('filter', filter);
      const next = params.toString();
      navigate(
        next ? `/sales/credit-investigations?${next}` : '/sales/credit-investigations',
        { replace: true }
      );
    })();

    return () => { cancelled = true; };
  }, [location.search, navigate, showToast]);

  const reload = async () => {
    if (mainTab === 'recommended') {
      setLoading(false);
      return;
    }
    setLoading(true);
    const apiStatus = resolveSalesListApiStatus(mainTab, filter);
    // Aggregate buckets: fetch all of this agent's reviews, then filter client-side.
    // Avoids empty lists when an older API treats "Open"/"Completed" as literal statuses.
    const useClientBucket = apiStatus === 'Open' || apiStatus === 'Completed';
    const res = await fetchSalesCreditInvestigations(
      useClientBucket ? {} : { status: apiStatus }
    );
    if (res.success) {
      let mapped = (res.data || []).map(mapCreditReviewRow);
      if (apiStatus === 'Open') {
        mapped = mapped.filter((row) => row.status === 'Pending' || row.status === 'Revision Requested');
      } else if (apiStatus === 'Completed') {
        mapped = mapped.filter((row) => row.status === 'Approved' || row.status === 'Rejected');
      }
      setItems(mapped);
    } else {
      showToast?.(res.message || 'Failed to load credit reviews.', 'error');
      setItems([]);
    }
    setLoading(false);
  };

  const reloadRecommendations = async () => {
    setRecLoading(true);
    const res = await fetchSalesCreditRecommendations({ status: 'New', limit: 50 });
    if (res.success) setRecommendations(res.data || []);
    else setRecommendations([]);
    setRecLoading(false);
  };

  useEffect(() => {
    reloadRecommendations();
  }, []);

  useEffect(() => {
    if (mainTab === 'recommended') {
      reloadRecommendations();
      return;
    }
    reload();
  }, [mainTab, filter]);

  const listSource = isRecommended ? recommendations : items;
  const pagination = usePagination(listSource);
  const rows = pagination.paginatedData;
  const listLoading = isRecommended ? recLoading : loading;

  async function openRequestFromRecommendation(row) {
    setConvertingId(row.recommendation_id);
    const customerRes = await fetchCustomerById(row.customer_id);
    setConvertingId(null);
    if (!customerRes.success || !customerRes.data) {
      showToast?.(customerRes.message || 'Customer not found.', 'error');
      return;
    }
    setRequestReason(REC_REASON_MAP[row.recommendation_type] || 'Other');
    setRequestCustomer({
      ...customerRes.data,
      _recommendationId: row.recommendation_id,
      _recommendationTrigger: row.trigger_reason,
    });
  }

  if (listLoading && !listSource.length) {
    return (
      <LoadingState
        message={
          isRecommended
            ? 'Loading recommendations…'
            : isHistory
              ? 'Loading review history…'
              : 'Loading open credit reviews…'
        }
      />
    );
  }

  return (
    <div className="page">
      <section className="panel content-panel">
        <p className="muted" style={{ marginTop: 0, marginBottom: 12 }}>
          {isRecommended
            ? 'Flagged customers that may need a credit review. Apply when you are ready — these are not formal applications yet.'
            : 'Open applications waiting on Branch Manager, and your past Approved / Rejected outcomes.'}
        </p>
        <div className="list-section-toolbar" style={{ marginBottom: 12, gap: 12, flexWrap: 'wrap' }}>
          <div className="segmented-control" style={{ flexWrap: 'wrap' }}>
            <button
              type="button"
              className={mainTab === 'open' ? 'segment active' : 'segment'}
              onClick={() => switchTab('open')}
            >
              Open
            </button>
            <button
              type="button"
              className={isRecommended ? 'segment active' : 'segment'}
              onClick={() => switchTab('recommended')}
            >
              Recommended{recommendations.length ? ` (${recommendations.length})` : ''}
            </button>
            <button
              type="button"
              className={mainTab === 'history' ? 'segment active' : 'segment'}
              onClick={() => switchTab('history')}
            >
              History
            </button>
          </div>
          {!isRecommended && filterOptions.length ? (
            <div className="segmented-control" style={{ flexWrap: 'wrap' }}>
              {filterOptions.map((option) => (
                <button
                  key={option.value}
                  className={filter === option.value ? 'segment active' : 'segment'}
                  type="button"
                  onClick={() => changeFilter(option.value)}
                >
                  {option.label}
                </button>
              ))}
            </div>
          ) : null}
        </div>

        {listLoading ? (
          <LoadingState
            message={
              isRecommended
                ? 'Loading recommendations…'
                : isHistory
                  ? 'Loading review history…'
                  : 'Loading open credit reviews…'
            }
          />
        ) : listSource.length ? (
          <>
            <div className="corvex-table-wrapper">
              <table className="corvex-table">
                <thead>
                  {isRecommended ? (
                    <tr>
                      <th>Customer</th>
                      <th>Recommendation</th>
                      <th>Trigger</th>
                      <th className="is-money">Credit limit</th>
                      <th className="is-money">Outstanding</th>
                      <th>Suggested action</th>
                      <th>Status</th>
                      <th aria-label="Row actions" />
                    </tr>
                  ) : isHistory ? (
                    <tr>
                      <th>Customer</th>
                      <th>Reason</th>
                      <th>Preferred due day</th>
                      <th className="is-money">Requested</th>
                      <th className="is-money">Approved limit</th>
                      <th>Decision</th>
                      <th>Remarks</th>
                      <th>Decided</th>
                      <th aria-label="Row actions" />
                    </tr>
                  ) : (
                    <tr>
                      <th>Customer</th>
                      <th>Reason</th>
                      <th>Preferred due day</th>
                      <th className="is-money">Requested</th>
                      <th>Risk</th>
                      <th>Status</th>
                      <th>Updated</th>
                      <th aria-label="Row actions" />
                    </tr>
                  )}
                </thead>
                <tbody>
                  {isRecommended
                    ? rows.map((row) => (
                      <tr key={row.recommendation_id}>
                        <td>
                          <div>{row.customer_name}</div>
                          {row.customer_code ? <div className="muted">{row.customer_code}</div> : null}
                        </td>
                        <td>{row.recommendation_type}</td>
                        <td>{row.trigger_reason || '—'}</td>
                        <td className="is-money tabular-nums">{formatCreditAmount(row.credit_limit)}</td>
                        <td className="is-money tabular-nums">
                          {formatCreditAmount(row.outstanding_balance, { emptyLabel: 'No records available' })}
                        </td>
                        <td>{row.suggested_action || '—'}</td>
                        <td><StatusBadge status={row.status} /></td>
                        <td className="table-actions">
                          <button
                            className="button"
                            type="button"
                            disabled={convertingId === row.recommendation_id}
                            onClick={() => openRequestFromRecommendation(row)}
                          >
                            {convertingId === row.recommendation_id ? 'Loading…' : 'Apply for Credit'}
                          </button>
                        </td>
                      </tr>
                    ))
                    : rows.map((review) => (
                      <tr
                        key={review.id}
                        className="clickable-row"
                        onClick={() => navigate(`/sales/credit-investigations/${review.ciId}`)}
                      >
                        <td>
                          <div>{review.customerName}</div>
                          {review.customerCode ? <div className="muted">{review.customerCode}</div> : null}
                        </td>
                        <td>{review.reason || missingInfoLabel('not_provided')}</td>
                        <td>{formatEveryNthOfMonth(review.requestedPaymentDueDay)}</td>
                        <td className="is-money tabular-nums">
                          {formatCreditAmount(review.requestedLimit, { emptyLabel: missingInfoLabel('not_provided') })}
                        </td>
                        {isHistory ? (
                          <>
                            <td className="is-money tabular-nums">{formatCreditAmount(review.approvedLimit)}</td>
                            <td><StatusBadge status={review.displayStatus} /></td>
                            <td style={{ maxWidth: 220 }}>
                              {truncateText(review.decisionRemarks || review.rejectionReason, 72)}
                            </td>
                            <td>
                              {review.decidedAt
                                ? formatDisplayDateTime(review.decidedAt)
                                : formatDisplayDate(review.updatedAt || review.submissionDate)}
                            </td>
                          </>
                        ) : (
                          <>
                            <td><StatusBadge status={review.riskLevel || '—'} /></td>
                            <td><StatusBadge status={review.displayStatus} /></td>
                            <td>{formatDisplayDate(review.updatedAt || review.submissionDate)}</td>
                          </>
                        )}
                        <td className="table-actions" onClick={(e) => e.stopPropagation()}>
                          <RowActionMenu
                            label="Row actions"
                            items={[
                              {
                                key: 'view',
                                label: 'View details',
                                onSelect: () => navigate(`/sales/credit-investigations/${review.ciId}`),
                              },
                              !isHistory && review.status === 'Revision Requested' ? {
                                key: 'revise',
                                label: 'Revise and resubmit',
                                onSelect: () => navigate(`/sales/credit-investigations/${review.ciId}?revise=1`),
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
        ) : (
          <EmptyState
            title={
              isRecommended
                ? 'No recommendations'
                : isHistory
                  ? 'No completed reviews'
                  : 'No open credit reviews'
            }
            description={
              isRecommended
                ? 'When utilization, delinquency, KYC, or collector flags apply to your customers, they appear here.'
                : isHistory
                  ? 'Approved and rejected reviews you submitted appear here.'
                  : 'No open credit reviews — submit from Customers when a customer needs a first limit or increase.'
            }
            actionLabel={isHistory || isRecommended ? undefined : 'Browse customers'}
            onAction={isHistory || isRecommended ? undefined : () => navigate('/sales/customers')}
          />
        )}
      </section>

      <CreditReviewRequestModal
        customer={requestCustomer}
        open={Boolean(requestCustomer)}
        isFirstCredit={
          !requestCustomer?.creditInfo
          || Number(requestCustomer?.creditInfo?.credit_limit || 0) <= 0
        }
        defaultReason={requestReason}
        recommendationId={requestCustomer?._recommendationId || null}
        showToast={showToast}
        onClose={() => setRequestCustomer(null)}
        onSubmitted={(ciId) => {
          setRequestCustomer(null);
          reloadRecommendations();
          reload();
          if (ciId) navigate(`/sales/credit-investigations/${ciId}`);
        }}
      />
    </div>
  );
}

export function SalesCreditReviewDetailPage({ ciId, navigate, showToast }) {
  const location = useLocation();
  const [autoOpenRevise] = useState(
    () => new URLSearchParams(location.search || '').get('revise') === '1'
  );

  useEffect(() => {
    if (!autoOpenRevise) return;
    const params = new URLSearchParams(location.search || '');
    if (!params.has('revise')) return;
    params.delete('revise');
    const next = params.toString();
    navigate(
      next ? `/sales/credit-investigations/${ciId}?${next}` : `/sales/credit-investigations/${ciId}`,
      { replace: true }
    );
  }, [autoOpenRevise, location.search, ciId, navigate]);

  return (
    <CreditInvestigationDetailPage
      ciId={ciId}
      navigate={navigate}
      showToast={showToast}
      variant="sales"
      listPath="/sales/credit-investigations"
      fetchById={fetchSalesCreditInvestigationById}
      customerPath={(id) => `/sales/customers/${id}?from=customers`}
      autoOpenRevise={autoOpenRevise}
    />
  );
}

/** Replaces the old long CI form with a one-tap request page. */
export function SalesCreditReviewRequestPage({
  customerId,
  parentContext,
  navigate,
  showToast,
}) {
  const [open, setOpen] = useState(true);
  const [customer, setCustomer] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    async function load() {
      setLoading(true);
      const res = await fetchCustomerById(customerId);
      if (res.success && res.data) setCustomer(res.data);
      else setCustomer({ customer_id: Number(customerId) });
      setLoading(false);
    }
    load();
  }, [customerId]);

  if (loading) return <LoadingState message="Loading customer…" />;

  return (
    <div className="page">
      <section className="panel content-panel">
        <div className="panel-section-header">
          <h3>Request Credit Review</h3>
          <p className="muted">
            Provide a reason. The system prepares the financial case for Branch Manager.
          </p>
        </div>
        <p className="muted">
          You do not need to re-enter payment history already on the customer record.
        </p>
        <div className="flex flex-wrap gap-2" style={{ marginTop: 12 }}>
          <button
            className="button secondary"
            type="button"
            onClick={() => navigate(`/sales/customers/${customerId}?from=${parentContext || 'customers'}`)}
          >
            Cancel
          </button>
          <button className="button" type="button" onClick={() => setOpen(true)}>
            Continue
          </button>
        </div>
      </section>
      <CreditReviewRequestModal
        open={open}
        customer={customer}
        isFirstCredit={
          !customer?.creditInfo
          || Number(customer?.creditInfo?.credit_limit || 0) <= 0
        }
        defaultReason={
          !customer?.creditInfo || Number(customer?.creditInfo?.credit_limit || 0) <= 0
            ? 'First installment'
            : 'Need higher limit'
        }
        onClose={() => {
          setOpen(false);
          navigate(`/sales/customers/${customerId}?from=${parentContext || 'customers'}`);
        }}
        showToast={showToast}
        onSubmitted={(newId) => {
          if (newId) navigate(`/sales/credit-investigations/${newId}`);
          else navigate('/sales/credit-investigations');
        }}
      />
    </div>
  );
}
