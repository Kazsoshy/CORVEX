import { useEffect, useState } from 'react';
import { fetchBranchTransferById } from '../../api/salesService';
import { formatDisplayDateTime } from '../../utils/formatters.js';
import { formatCustomerDisplayId } from '../../utils/customerDisplay.js';
import { LoadingState } from '../shared/LoadingState';
import './BranchTransferProgressModal.css';

const STORAGE_KEY = 'corvex_open_branch_transfer_id';

export function persistOpenTransferId(transferId) {
  try {
    if (transferId) sessionStorage.setItem(STORAGE_KEY, String(transferId));
    else sessionStorage.removeItem(STORAGE_KEY);
  } catch { /* ignore */ }
}

export function readPersistedOpenTransferId() {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    const n = Number(raw);
    return Number.isInteger(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

function getStepKind(state) {
  const s = String(state || '').toLowerCase();
  if (s.includes('completed') || s.includes('approved') || s.includes('done')) return 'completed';
  if (s.includes('active') || s.includes('current') || s.includes('in progress')) return 'active';
  if (s.includes('rejected') || s.includes('returned') || s.includes('cancel')) return 'rejected';
  return 'pending';
}

function getStatusPillModifier(status) {
  const s = String(status || '').toLowerCase();
  if (s.includes('approved') || s.includes('completed')) return 'btp-status-pill--approved';
  if (s.includes('rejected') || s.includes('returned') || s.includes('cancel') || s.includes('revision')) return 'btp-status-pill--rejected';
  return '';
}

/**
 * Persistent SA progress modal for an in-flight customer branch transfer.
 */
export function BranchTransferProgressModal({
  open,
  transferId,
  onClose,
  onOpenProfile,
  onCorrectLocation,
  showToast,
}) {
  const [loading, setLoading] = useState(false);
  const [transfer, setTransfer] = useState(null);
  const [loadError, setLoadError] = useState('');

  const reload = async () => {
    if (!transferId) return;
    setLoading(true);
    setLoadError('');
    const res = await fetchBranchTransferById(transferId);
    setLoading(false);
    if (!res.success || !res.data) {
      const message = res.message || 'Could not load transfer status.';
      setLoadError(message);
      showToast?.(message, 'error');
      return;
    }
    setTransfer(res.data);
    if (['Approved', 'Rejected', 'Cancelled'].includes(res.data.status)) {
      // Keep persistence until SA dismisses completed/rejected view.
    } else {
      persistOpenTransferId(res.data.transfer_id);
    }
  };

  useEffect(() => {
    if (!open || !transferId) return undefined;
    reload();
    const timer = setInterval(reload, 15000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, transferId]);

  if (!open) return null;

  const progress = transfer?.progress;
  const locationLabel = transfer
    ? [transfer.address_street, transfer.address_barangay, transfer.address_city, transfer.address_province]
      .filter(Boolean)
      .join(', ') || transfer.address || '—'
    : '—';

  const handleClose = () => {
    persistOpenTransferId(null);
    onClose?.();
  };

  return (
    <div className="modal-overlay" role="dialog" aria-modal="true" aria-labelledby="btp-modal-title" onClick={onClose} style={{ zIndex: 1250 }}>
      <div className="btp-modal" onClick={(e) => e.stopPropagation()}>
        <div className="btp-topbar">
          <button type="button" className="btp-close" onClick={onClose} aria-label="Close modal">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>

        <div className="btp-body">
          {loading && !transfer ? (
            <LoadingState message="Loading transfer…" />
          ) : loadError && !transfer ? (
            <>
              <h3 id="btp-modal-title" className="btp-title">Customer Branch Transfer in Progress</h3>
              <p className="form-error">{loadError}</p>
              <p className="muted">Reference: CBT-{transferId}</p>
            </>
          ) : (
            <>
              <div>
                <div className="btp-title-row">
                  <h3 id="btp-modal-title" className="btp-title">Customer Branch Transfer in Progress</h3>
                  {transfer?.status ? (
                    <span className={`btp-status-pill ${getStatusPillModifier(transfer.status)}`}>
                      <span className="btp-status-dot" aria-hidden="true" />
                      {transfer.status}
                    </span>
                  ) : null}
                </div>
                <p className="btp-subtitle">
                  You can close this and return later. The same transfer will reopen — a second request will not be created.
                </p>
              </div>

              <div className="btp-flow-card">
                <div className="btp-flow-side">
                  <span className="btp-flow-branch">{transfer?.source_branch_name || '—'}</span>
                  <span className="btp-flow-label">Source Branch</span>
                </div>
                <span className="btp-flow-arrow" aria-hidden="true">
                  <svg width="48" height="18" viewBox="0 0 48 18" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                    <line x1="2" y1="9" x2="14" y2="9" />
                    <path d="M20 6h8m0 0-2.5-2.5M28 6l-2.5 2.5" />
                    <path d="M28 12h-8m0 0 2.5-2.5M20 12l2.5 2.5" />
                    <line x1="34" y1="9" x2="45" y2="9" />
                    <path d="M41.5 5.5 45 9l-3.5 3.5" />
                  </svg>
                </span>
                <div className="btp-flow-side btp-flow-side--right">
                  <span className="btp-flow-branch">{transfer?.target_branch_name || '—'}</span>
                  <span className="btp-flow-label">Proposed Receiving Branch</span>
                </div>
              </div>

              <div className="btp-meta-grid">
                <div className="btp-meta-col">
                  <div className="btp-meta-item">
                    <span className="btp-meta-label">Existing Customer ID</span>
                    <span className="btp-meta-value">{formatCustomerDisplayId(transfer)}</span>
                  </div>
                  <div className="btp-meta-item">
                    <span className="btp-meta-label">Transfer Request Reference</span>
                    <span className="btp-meta-value">{progress?.transfer_ref || (transfer ? `CBT-${transfer.transfer_id}` : '—')}</span>
                  </div>
                  <div className="btp-meta-item">
                    <span className="btp-meta-label">Submission</span>
                    <span className="btp-meta-value">{formatDisplayDateTime(transfer?.created_at) || '—'}</span>
                  </div>
                </div>

                <div className="btp-meta-col">
                  <div className="btp-meta-item">
                    <span className="btp-meta-label">Current Customer Location</span>
                    <span className="btp-meta-value">{locationLabel}</span>
                  </div>
                  <div className="btp-meta-item">
                    <span className="btp-meta-label">Proposed Territory</span>
                    <span className="btp-meta-value">
                      {transfer
                        ? (transfer.target_territory_name
                          || transfer.proposed_territory_name
                          || transfer.proposed_territory_id
                          || 'Pending Receiving BM')
                        : '—'}
                    </span>
                  </div>
                </div>
              </div>

              {(transfer?.revision_note || transfer?.rejection_note) ? (
                <p className="form-error" style={{ margin: 0 }}>
                  {transfer.rejection_note
                    ? `Rejected: ${transfer.rejection_note}`
                    : `Returned: ${transfer.revision_note}`}
                </p>
              ) : null}

              <div>
                <h4 className="btp-progress-heading">Transfer Progress</h4>
                <ol className="btp-stepper">
                  {(progress?.steps || []).map((step) => {
                    const kind = getStepKind(step.state);
                    return (
                      <li key={step.key} className={`btp-step btp-step--${kind}`}>
                        <span className="btp-step-track" aria-hidden="true">
                          <span className="btp-step-icon">
                            {kind === 'completed' ? (
                              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                                <polyline points="20 6 9 17 4 12" />
                              </svg>
                            ) : kind === 'rejected' ? (
                              <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                                <line x1="18" y1="6" x2="6" y2="18" />
                                <line x1="6" y1="6" x2="18" y2="18" />
                              </svg>
                            ) : null}
                          </span>
                        </span>
                        <span className="btp-step-text">
                          <span className="btp-step-label">{step.label}</span>
                          <span className="btp-step-state"> — {step.state}</span>
                        </span>
                      </li>
                    );
                  })}
                </ol>
              </div>
            </>
          )}
        </div>

        <div className="btp-footer">
          <button type="button" className="btp-btn" onClick={() => { reload(); }} disabled={loading}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
              <path d="M3 3v5h5" />
              <path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16" />
              <path d="M16 16h5v5" />
            </svg>
            {loading ? 'Refreshing…' : 'Refresh Status'}
          </button>
          <button type="button" className="btp-btn" onClick={handleClose}>
            Close
          </button>
          {['Returned to SA', 'Needs Revision'].includes(transfer?.status) ? (
            <button type="button" className="btp-btn btp-btn--primary" onClick={() => onCorrectLocation?.(transfer)}>
              Correct Location
            </button>
          ) : null}
          {transfer?.status === 'Approved' ? (
            <button
              type="button"
              className="btp-btn btp-btn--primary"
              onClick={() => {
                persistOpenTransferId(null);
                onOpenProfile?.(transfer.customer_id);
              }}
            >
              Open Existing Customer Profile
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
