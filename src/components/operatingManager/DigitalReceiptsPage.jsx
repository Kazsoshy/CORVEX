import { useEffect, useState } from 'react';
import { Pagination } from '../shared/Pagination';
import { usePagination } from '../../hooks/usePagination';
import { StatusBadge } from '../StatusBadge';
import { formatCurrency, formatDisplayDateTime } from '../../utils/formatters.js';
import apiClient from '../../api/apiClient';
import { EmptyState } from '../shared/EmptyState';
import { LoadingState } from '../shared/LoadingState';
import { NavIcon } from '../../navIcons';
import { fetchDigitalReceipts } from '../../api/digitalReceiptsService';
import { patchCollectionReview } from '../../api/approvalsService.js';

/**
 * Digital receipts list.
 * `lockedBranchId` hides the branch picker and always queries that branch
 * (Branch Manager). The API also refuses another branch for that role.
 */
export function DigitalReceiptsPage({
  showToast,
  embedded = false,
  lockedBranchId = null,
}) {
  const locked = lockedBranchId != null && String(lockedBranchId) !== '';
  const [receipts, setReceipts] = useState([]);
  const [branches, setBranches] = useState([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [branchId, setBranchId] = useState('');
  const [paymentStatus, setPaymentStatus] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  const [reviewModal, setReviewModal] = useState(null);
  const [reviewReason, setReviewReason] = useState('');
  const [reviewSubmitting, setReviewSubmitting] = useState(false);
  useEffect(() => {
    if (locked) return undefined;
    apiClient.get('/branches').then((res) => {
      if (res.data?.success) setBranches(res.data.data || []);
    }).catch(() => {});
    return undefined;
  }, [locked]);
  useEffect(() => {
    async function load() {
      setLoading(true);
      try {
        const params = {};
        if (search.trim()) params.search = search.trim();
        if (locked) params.branch_id = lockedBranchId;
        else if (branchId) params.branch_id = branchId;
        if (paymentStatus) params.payment_status = paymentStatus;
        const result = await fetchDigitalReceipts(params);
        if (result.success) setReceipts(result.data || []);
        else {
          setReceipts([]);
          showToast(result.message || 'Failed to load digital receipts.', 'error');
        }
      } catch {
        setReceipts([]);
        showToast('Failed to load digital receipts.', 'error');
      }
      setLoading(false);
    }
    const t = setTimeout(load, 300);
    return () => clearTimeout(t);
  }, [search, branchId, paymentStatus, reloadKey, locked, lockedBranchId, showToast]);
  const closeReviewModal = () => {
    if (reviewSubmitting) return;
    setReviewModal(null);
    setReviewReason('');
  };
  const openReviewModal = (collectionId, action, receipt) => {
    setReviewModal({
      collectionId,
      action,
      receiptNumber: receipt?.receipt_number || '',
      customerName: receipt?.customer_name || '',
      amount: receipt?.collection_amount,
    });
    setReviewReason('');
  };
  const reviewReceipt = async (collectionId, action, reviewNote) => {
    const result = await patchCollectionReview(collectionId, { action, review_note: reviewNote });
    if (result.success) {
      showToast(result.message || 'Collection updated.', 'success');
      setReloadKey((current) => current + 1);
      return true;
    }
    showToast(result.message || 'Update failed.', 'error');
    return false;
  };
  const confirmReceipt = (collectionId) => reviewReceipt(collectionId, 'confirm');
  const submitReviewModal = async (event) => {
    event.preventDefault();
    if (!reviewModal) return;
    const reason = reviewReason.trim();
    if (!reason) {
      showToast('Reason required.', 'error');
      return;
    }
    setReviewSubmitting(true);
    const ok = await reviewReceipt(reviewModal.collectionId, reviewModal.action, reason);
    setReviewSubmitting(false);
    if (ok) {
      setReviewModal(null);
      setReviewReason('');
    }
  };
  const pagination_receipts = usePagination(receipts, {
    resetKey: `${search}|${locked ? lockedBranchId : branchId}|${paymentStatus}`,
  });
  const paginated_receipts = pagination_receipts.paginatedData;
  const reviewIsReverse = reviewModal?.action === 'reverse';
  if (loading) return <LoadingState message="Loading digital receipts…" />;
  return (
    <div className="page">
      <section className="panel content-panel">
        {!embedded ? (
          <div className="list-section-header">
            <h3>Digital Receipts <span className="text-ink/70" style={{ fontWeight: 400, fontSize: '0.88rem' }}>({receipts.length})</span></h3>
          </div>
        ) : null}
        <div className="list-section-toolbar">
          <div className="list-section-controls">
            <div className="search-bar">
              <NavIcon name="search" />
              <input className="search-input" type="search" placeholder="Search by receipt # or name…" value={search} onChange={(e) => setSearch(e.target.value)} />
            </div>
            {locked ? null : (
              <select className="filter-select" value={branchId} onChange={(e) => setBranchId(e.target.value)} aria-label="Branch">
                <option value="">All branches</option>
                {branches.map((branch) => <option key={branch.branch_id} value={branch.branch_id}>{branch.branch_name}</option>)}
              </select>
            )}
            <select className="filter-select" value={paymentStatus} onChange={(e) => setPaymentStatus(e.target.value)} aria-label="Payment status">
              <option value="">All payment statuses</option>
              {['Pending', 'Completed', 'Cancelled'].map((status) => <option key={status} value={status}>{status}</option>)}
            </select>
          </div>
        </div>
        {receipts.length === 0 ? <EmptyState title="No receipts found" description="No digital receipts match your search." /> : (
          <>
            <div className="corvex-table-wrapper">
              <table className="corvex-table">
                <thead>
                  <tr>
                    <th>Receipt #</th>
                    <th>Customer</th>
                    {locked ? null : <th>Branch</th>}
                    <th>Amount</th>
                    <th>Payment Method</th>
                    <th>Payment Status</th>
                    <th>Generated By</th>
                    <th>Receipt Date</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {paginated_receipts.map((r) => (
                    <tr key={r.receipts_id}>
                      <td style={{ fontFamily: 'monospace' }}>{r.receipt_number}</td>
                      <td>{r.customer_name || '—'}</td>
                      {locked ? null : <td>{r.branch_name || '—'}</td>}
                      <td>{r.collection_amount ? formatCurrency(Number(r.collection_amount)) : '—'}</td>
                      <td>{r.payment_method || '—'}</td>
                      <td><StatusBadge status={r.payment_status || '—'} /></td>
                      <td>{r.generated_by_name || '—'}</td>
                      <td>{formatDisplayDateTime(r.receipt_date)}</td>
                      <td className="table-actions">
                        {r.payment_status === 'Pending' && r.collection_id ? (
                          <>
                            <button className="icon-action-button" type="button" title="Confirm" onClick={() => confirmReceipt(r.collection_id)}><NavIcon name="check" /></button>
                            <button className="icon-action-button danger" type="button" title="Reject" onClick={() => openReviewModal(r.collection_id, 'reject', r)}><NavIcon name="close" /></button>
                          </>
                        ) : null}
                        {r.payment_status === 'Completed' && r.collection_id ? <button className="button ghost" type="button" onClick={() => openReviewModal(r.collection_id, 'reverse', r)}>Reverse</button> : null}
                        {r.payment_status !== 'Pending' && r.payment_status !== 'Completed' ? <span className="muted">—</span> : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pagination {...pagination_receipts} />
          </>
        )}
      </section>

      {reviewModal ? (
        <div
          className="modal-overlay"
          role="dialog"
          aria-modal="true"
          aria-labelledby="receipt-review-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) closeReviewModal();
          }}
        >
          <div className="modal-content" style={{ maxWidth: 480 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3 id="receipt-review-title">{reviewIsReverse ? 'Reverse collection' : 'Reject collection'}</h3>
              <button className="icon-action-button" type="button" title="Close" disabled={reviewSubmitting} onClick={closeReviewModal}>
                <NavIcon name="close" />
              </button>
            </div>
            <p className="muted" style={{ margin: '0 0 14px', fontSize: '0.88rem' }}>
              {reviewIsReverse
                ? 'This restores the amount to the customer outstanding balance and cancels the completed collection.'
                : 'This rejects the pending collection. Provide a clear reason for the record.'}
            </p>
            {(reviewModal.receiptNumber || reviewModal.customerName) ? (
              <div className="panel" style={{ padding: '10px 12px', marginBottom: 14, boxShadow: 'none' }}>
                {reviewModal.receiptNumber ? (
                  <div style={{ fontFamily: 'monospace', fontWeight: 650 }}>{reviewModal.receiptNumber}</div>
                ) : null}
                <div className="muted" style={{ fontSize: '0.85rem', marginTop: 4 }}>
                  {[reviewModal.customerName, reviewModal.amount != null ? formatCurrency(Number(reviewModal.amount)) : null]
                    .filter(Boolean)
                    .join(' · ')}
                </div>
              </div>
            ) : null}
            <form onSubmit={submitReviewModal}>
              <div className="form-group">
                <label htmlFor="receipt-review-reason">
                  {reviewIsReverse ? 'Reversal reason' : 'Rejection reason'} *
                </label>
                <textarea
                  id="receipt-review-reason"
                  value={reviewReason}
                  onChange={(e) => setReviewReason(e.target.value)}
                  rows={3}
                  autoFocus
                  required
                  placeholder={reviewIsReverse ? 'Why is this collection being reversed?' : 'Why is this collection being rejected?'}
                  disabled={reviewSubmitting}
                />
              </div>
              <div className="modal-actions">
                <button className="button secondary" type="button" disabled={reviewSubmitting} onClick={closeReviewModal}>
                  Cancel
                </button>
                <button className="button" type="submit" disabled={reviewSubmitting || !reviewReason.trim()}>
                  {reviewSubmitting
                    ? (reviewIsReverse ? 'Reversing…' : 'Rejecting…')
                    : (reviewIsReverse ? 'Confirm reverse' : 'Confirm reject')}
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : null}
    </div>
  );
}
