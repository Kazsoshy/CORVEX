import { useEffect, useMemo, useState } from 'react';
import { Pagination } from '../shared/Pagination';
import { usePagination } from '../../hooks/usePagination';
import { useNotificationHighlight } from '../../hooks/useNotificationHighlight.js';
import { idsMatch, recordKey } from '../../utils/notificationHighlight.js';
import { EmptyState } from '../shared/EmptyState';
import { LoadingState } from '../shared/LoadingState';
import { RowActionMenu } from '../shared/RowActionMenu';
import { StatusBadge } from '../StatusBadge';
import { formatCurrency, formatDisplayDate, formatDisplayDateTime } from '../../utils/formatters.js';
import {
  fetchPendingSalesInvoices,
  patchSalesInvoiceReview,
  fetchCollectionsForReview,
  patchCollectionReview,
  fetchApprovalCenterSummary,
  fetchPendingRestocks,
  fetchRestockApprovalById,
  patchRestockApproval,
  fetchPendingStockCounts,
  fetchStockCountApprovalById,
  patchStockCountApproval,
  fetchCustomerChangeRequests,
  patchCustomerChangeRequest,
  fetchCreditInvestigations,
  patchCreditInvestigation,
  fetchCiConsolidatedVerification,
} from '../../api/approvalsService.js';
import { fetchCreditSuggestionPolicies } from '../../api/creditPoliciesService.js';
import apiClient from '../../api/apiClient.js';
import {
  OM_APPROVAL_TABS,
  normalizeOmApprovalTab,
  bmCiApprovalCeiling,
  filterEscalatedCreditInvestigations,
  filterBmQueueCreditInvestigations,
  omApprovalEmptyCopy,
  omApprovalRuleCopy,
  omDecisionRecordedMessage,
  approvalDeadlineStatus,
} from '../../utils/omApprovalCenter.js';
import { mapCreditReviewRow } from '../../utils/creditReview.js';
import {
  fetchInventoryTransfers,
  fetchInventoryTransferById,
  patchInventoryTransfer,
  mapInventoryTransferRow,
} from '../../api/inventoryService.js';
import {
  fetchBranchTransfers,
  fetchCustomerById,
  fetchCustomers,
  decideCustomerIdentityReview,
  sourceSubmitBranchTransfer,
  receivingSubmitBranchTransfer,
  omDecideBranchTransfer,
  fetchBranchTransferTargetTerritories,
} from '../../api/salesService.js';
import { getBranchStaff } from '../../api/branchManagerService.js';
import { getCurrentUser } from '../../api/authService.js';
import { agingDaysManila, formatMoneyOrNA, waitingLabelManila } from '../../utils/creditReview';
import { formatCustomerDisplayId, formatCustomerFullName } from '../../utils/customerDisplay';
import {
  getUserBranchId,
  customerDisplayName,
} from './approvalCenterHelpers.js';
import { InvoiceReviewDrawer } from './InvoiceReviewDrawer.jsx';
import { useI18n } from '../../i18n/I18nProvider.jsx';
import './ReviewTransferModal.css';

function staffDisplayName(user) {
  return [user?.first_name, user?.last_name].filter(Boolean).join(' ')
    || user?.email
    || (user?.id != null ? `#${user.id}` : '—');
}

function tabFromSearch() {
  try {
    const params = new URLSearchParams(window.location.search);
    const raw = params.get('tab') || '';
    const allowed = new Set([
      'collections', 'invoices', 'transfers', 'restocks', 'stock-counts',
      'customer-changes', 'branch-transfers', 'identity', 'ci',
    ]);
    // Legacy BM ?tab=ci still redirects to the BM Credit Investigations desk.
    // OM keeps ?tab=ci inside Approval Center (escalated credit).
    if (raw === 'ci') return 'ci';
    return allowed.has(raw) ? raw : null;
  } catch {
    return null;
  }
}

function transferLocationLabel(transfer) {
  return [
    transfer.address_street,
    transfer.address_barangay,
    transfer.address_city,
    transfer.address_province,
  ].filter(Boolean).join(', ') || transfer.address || '—';
}

function transferCustomerLabel(transfer) {
  return [transfer.first_name, transfer.last_name].filter(Boolean).join(' ')
    || transfer.customer_name
    || transfer.customer_code
    || `#${transfer.customer_id}`;
}

function transferRefLabel(transfer) {
  return transfer.transfer_ref || transfer.progress?.transfer_ref || `CBT-${transfer.transfer_id}`;
}

function transferConfirmDetails(transfer, extras = []) {
  return [
    { label: 'Customer', value: transferCustomerLabel(transfer) },
    { label: 'Customer ID', value: formatCustomerDisplayId(transfer) },
    { label: 'Transfer ref', value: transferRefLabel(transfer) },
    {
      label: 'From → Receiving',
      value: `${transfer.source_branch_name || transfer.source_branch_id} → ${transfer.target_branch_name || transfer.target_branch_id}`,
      fullWidth: true,
    },
    ...extras,
  ];
}

/** Limited card for Receiving BM — no financials / full phone / ID. */
function limitedReceivingTransferProfile(transfer) {
  const location = transferLocationLabel(transfer);
  return {
    first_name: transfer.first_name,
    last_name: transfer.last_name,
    customer_id: transfer.customer_id,
    customer_code: transfer.customer_code,
    status: transfer.customer_status || 'Active',
    branch_name: transfer.source_branch_name || '—',
    contact_phone_masked: 'Hidden until ownership transfer completes',
    address: location,
    address_street: transfer.address_street,
    address_barangay: transfer.address_barangay,
    address_city: transfer.address_city,
    address_province: transfer.address_province,
    limited: true,
    transfer_ref: transferRefLabel(transfer),
    transfer_reason: transfer.reason || null,
    revision_note: transfer.revision_note || null,
    proposed_territory_name: transfer.target_territory_name
      || transfer.proposed_territory_name
      || null,
    receiving_branch_name: transfer.target_branch_name || null,
  };
}

/** OM review card — transfer context plus optional full customer payload. */
function omTransferReviewProfile(transfer, customer = null) {
  const location = transferLocationLabel(transfer);
  const base = customer && typeof customer === 'object' ? customer : {};
  return {
    ...base,
    first_name: base.first_name || transfer.first_name,
    last_name: base.last_name || transfer.last_name,
    customer_id: transfer.customer_id,
    customer_code: base.customer_code || transfer.customer_code,
    status: base.status || transfer.customer_status || 'Active',
    branch_name: base.branch_name || transfer.source_branch_name || '—',
    territory_name: base.territory_name || null,
    contact_phone: base.contact_phone || transfer.contact_phone || null,
    address: location,
    address_street: transfer.address_street || base.address_street,
    address_barangay: transfer.address_barangay || base.address_barangay,
    address_city: transfer.address_city || base.address_city,
    address_province: transfer.address_province || base.address_province,
    limited: false,
    omReview: true,
    transfer_ref: transferRefLabel(transfer),
    transfer_reason: transfer.reason || null,
    revision_note: transfer.revision_note || null,
    source_release_note: transfer.source_release_note || null,
    proposed_territory_name: transfer.target_territory_name
      || transfer.proposed_territory_name
      || null,
    receiving_branch_name: transfer.target_branch_name || null,
    source_branch_name: transfer.source_branch_name || null,
    proposed_sales_agent_name: transfer.proposed_sales_agent_name || null,
    proposed_account_manager_name: transfer.proposed_account_manager_name || null,
    transfer_status: transfer.status,
    activity: base.activity || null,
    credit: base.credit || null,
    id_verification_status: base.id_verification_status || null,
    phone_verification_status: base.phone_verification_status || null,
    created_at: base.created_at || null,
  };
}

function sortOldestFirst(rows, dateKey) {
  return [...rows].sort((a, b) => {
    const aTime = new Date(a[dateKey] || 0).getTime();
    const bTime = new Date(b[dateKey] || 0).getTime();
    return aTime - bTime;
  });
}

function waitingLabel(dateValue) {
  return waitingLabelManila(dateValue);
}

function ApprovalDeadline({ deadline }) {
  const status = approvalDeadlineStatus(deadline);
  if (!status) return null;
  return (
    <div
      className={status.overdue ? 'waiting-age waiting-age--critical' : 'waiting-age waiting-age--ok'}
      style={{ fontSize: '0.75rem', marginTop: 2 }}
    >
      Due {formatDisplayDateTime(deadline.deadline_at)} · {status.label}
    </div>
  );
}

function waitingToneClass(dateValue) {
  const days = agingDaysManila(dateValue);
  if (days >= 7) return 'waiting-age waiting-age--critical';
  if (days >= 3) return 'waiting-age waiting-age--warn';
  return 'waiting-age waiting-age--ok';
}

function invoiceTermsLabel(inv) {
  const payType = String(inv?.pay_type || '').toLowerCase();
  const method = inv?.payment_method || '';
  if (payType === 'full' || inv?.payment_arrangement === 'spot_cash') {
    return `Spot Cash${method ? ` · ${method}` : ''}`;
  }
  if (payType === 'installment') {
    return `Installment${inv?.term_months ? ` · ${inv.term_months} mo` : ''}`;
  }
  return method || '—';
}

function invoiceAmountDisplay(inv) {
  const finalAmt = Number(inv?.final_obligation ?? inv?.total_amount ?? 0);
  const original = Number(inv?.original_total_amount);
  const discounted = Number.isFinite(original)
    && original > 0
    && Math.abs(original - finalAmt) > 0.009;
  return { finalAmt, original, discounted };
}

function QueueSummaryModal({ open, title, rows = [], onClose }) {
  const { t } = useI18n();
  if (!open) return null;

  const byLabel = Object.fromEntries((rows || []).map((r) => [r.label, r.value]));
  const isBranchTransfer = Boolean(byLabel['From → Receiving']);

  if (isBranchTransfer) {
    const [fromBranch = '—', toBranch = '—'] = String(byLabel['From → Receiving'] || '').split('→').map((s) => s.trim());
    const refCode = String(title || '').replace(/^Branch transfer\s*/i, '').trim();
    const statusText = byLabel['Status'] || '';
    const statusLower = String(statusText).toLowerCase();
    const statusMod = statusLower === 'active' || statusLower === 'approved'
      ? ''
      : (statusLower.includes('reject') || statusLower.includes('return') || statusLower.includes('cancel')
        ? ' rtm-status-pill--rejected'
        : ' rtm-status-pill--pending');
    const customerName = byLabel['Customer'] || '—';

    return (
      <div className="modal-overlay" role="dialog" aria-modal="true" aria-labelledby="queue-summary-title" onClick={onClose}>
        <div className="rtm-modal" style={{ maxWidth: 560 }} onClick={(e) => e.stopPropagation()}>
          <div style={{ display: 'flex', justifyContent: 'flex-end', padding: '12px 16px 0' }}>
            <button type="button" className="rtm-close" onClick={onClose} aria-label="Close modal">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </button>
          </div>

          <div className="rtm-body" style={{ paddingTop: 6 }}>
            <div>
              <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
                <h3 id="queue-summary-title" className="rtm-title">{title || t('approval.details')}</h3>
                {statusText ? (
                  <span className={`rtm-status-pill${statusMod}`}>
                    <span className="rtm-status-dot" aria-hidden="true" />
                    {statusText}
                  </span>
                ) : null}
              </div>
              <p className="rtm-subtitle" style={{ marginTop: 6 }}>
                Review details and routing for branch transfer request{refCode ? ` ${refCode}` : ''}.
              </p>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto minmax(0, 1fr)', alignItems: 'center', gap: 12 }}>
              <div className="rtm-route-col">
                <span className="rtm-route-branch">{fromBranch}</span>
                <span className="rtm-route-label">From / Source</span>
              </div>
              <span className="rtm-route-arrow" aria-hidden="true">
                <svg width="44" height="18" viewBox="0 0 48 18" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                  <line x1="2" y1="9" x2="14" y2="9" />
                  <path d="M20 6h8m0 0-2.5-2.5M28 6l-2.5 2.5" />
                  <path d="M28 12h-8m0 0 2.5-2.5M20 12l2.5 2.5" />
                  <line x1="34" y1="9" x2="45" y2="9" />
                  <path d="M41.5 5.5 45 9l-3.5 3.5" />
                </svg>
              </span>
              <div className="rtm-route-col">
                <span className="rtm-route-branch">{toBranch}</span>
                <span className="rtm-route-label">Receiving Branch</span>
              </div>
            </div>

            <div className="rtm-grid" style={{ paddingTop: 4 }}>
              <div className="rtm-col">
                <div className="rtm-item">
                  <span className="rtm-label">Customer</span>
                  <span className="rtm-value" style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <span>{customerName}</span>
                    {customerName !== '—' ? (
                      <span style={{ padding: '2px 6px', borderRadius: 4, background: '#f2f4f7', color: '#344054', fontSize: '0.7rem', fontWeight: 700 }}>
                        {profileInitials(customerName)}
                      </span>
                    ) : null}
                  </span>
                </div>
                <div className="rtm-item">
                  <span className="rtm-label">Customer ID</span>
                  <span className="rtm-value">{byLabel['Customer ID'] ?? '—'}</span>
                </div>
                <div className="rtm-item">
                  <span className="rtm-label">Requested by</span>
                  <span className="rtm-value">{byLabel['Requested by'] ?? '—'}</span>
                </div>
                <div className="rtm-item">
                  <span className="rtm-label">Territory</span>
                  <span className="rtm-value">{byLabel['Territory'] ?? '—'}</span>
                </div>
              </div>

              <div className="rtm-col">
                <div className="rtm-item">
                  <span className="rtm-label">Location</span>
                  <span className="rtm-value">{byLabel['Location'] ?? '—'}</span>
                </div>
                <div className="rtm-item">
                  <span className="rtm-label">Reason</span>
                  <span className="rtm-value">{byLabel['Reason'] ?? '—'}</span>
                </div>
                <div className="rtm-item">
                  <span className="rtm-label">Source release note</span>
                  <span className="rtm-value">{byLabel['Source release note'] ?? '—'}</span>
                </div>
              </div>
            </div>
          </div>

          <div className="rtm-footer" style={{ justifyContent: 'flex-end', borderTop: 'none', paddingTop: 6 }}>
            <button className="rtm-btn rtm-btn--primary" type="button" onClick={onClose}>
              {t('action.close')}
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="modal-overlay" role="dialog" aria-modal="true" onClick={onClose}>
      <div className="modal-content" style={{ maxWidth: 560 }} onClick={(e) => e.stopPropagation()}>
        <h3 style={{ marginTop: 0 }}>{title || t('approval.details')}</h3>
        <dl className="account-detail-grid two-up" style={{ margin: 0 }}>
          {rows.map((row) => (
            <div key={row.label}>
              <dt className="muted">{row.label}</dt>
              <dd style={{ margin: 0 }}>{row.value ?? '—'}</dd>
            </div>
          ))}
        </dl>
        <div className="modal-actions" style={{ marginTop: 16 }}>
          <button className="button" type="button" onClick={onClose}>{t('action.close')}</button>
        </div>
      </div>
    </div>
  );
}

function profileInitials(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'CU';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function CustomerProfileDrawer({
  open,
  loading,
  profile,
  onClose,
  title = 'Customer Profile',
  limited = false,
  actions = [],
  busy = false,
}) {
  if (!open) return null;
  const name = customerDisplayName(profile);
  const isLimited = limited || Boolean(profile?.limited);
  const isOmReview = Boolean(profile?.omReview);
  const statusText = profile?.status || profile?.transfer_status || 'Active';
  const statusLower = String(statusText).toLowerCase();
  const statusMod = statusLower === 'active' || statusLower === 'approved'
    ? ''
    : (statusLower.includes('reject') || statusLower.includes('return') || statusLower.includes('cancel')
      ? ' rtm-status-pill--rejected'
      : ' rtm-status-pill--pending');
  const addressText = profile
    ? (profile.address
      || [profile.address_street, profile.address_barangay, profile.address_city, profile.address_province]
        .filter(Boolean)
        .join(', ')
      || '—')
    : '—';
  const subtitleText = isLimited
    ? 'Limited cross-branch preview for Receiving BM. Sensitive account data stays hidden until ownership transfers.'
    : isOmReview
      ? 'Review transfer details, then approve or reject ownership change.'
      : 'Read-only — viewing does not approve or change the record.';

  return (
    <div className="modal-overlay" role="dialog" aria-modal="true" aria-labelledby="rtm-modal-title" onClick={busy ? undefined : onClose}>
      <div className="rtm-modal" onClick={(e) => e.stopPropagation()}>
        <div className="rtm-header">
          <div>
            <h3 id="rtm-modal-title" className="rtm-title">{title}</h3>
            <p className="rtm-subtitle">
              <span>{subtitleText}</span>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="10" />
                <line x1="12" y1="16" x2="12" y2="12" />
                <line x1="12" y1="8" x2="12.01" y2="8" />
              </svg>
            </p>
          </div>
          <button type="button" className="rtm-close" disabled={busy} onClick={onClose} aria-label="Close modal">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>

        <div className="rtm-body">
          {loading || !profile ? (
            <LoadingState message="Loading customer profile…" />
          ) : (
            <>
              <div className="rtm-hero">
                <div className="rtm-hero-left">
                  <span className="rtm-avatar" aria-hidden="true">{profileInitials(name)}</span>
                  <div>
                    <h4 className="rtm-name">{name}</h4>
                    <p className="rtm-submeta">
                      Customer ID: {formatCustomerDisplayId(profile)}
                      {profile.transfer_ref ? `  •  Transfer Ref: ${profile.transfer_ref}` : ''}
                    </p>
                  </div>
                </div>
                <span className={`rtm-status-pill${statusMod}`}>
                  <span className="rtm-status-dot" aria-hidden="true" />
                  {statusText}
                </span>
              </div>

              {(isLimited || isOmReview) ? (
                <div className="rtm-route">
                  <div className="rtm-route-col">
                    <span className="rtm-route-label">Source</span>
                    <span className="rtm-route-branch">{profile.branch_name || profile.source_branch_name || '—'}</span>
                  </div>
                  <span className="rtm-route-arrow" aria-hidden="true">
                    <svg width="20" height="16" viewBox="0 0 20 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                      <line x1="2" y1="8" x2="17" y2="8" />
                      <polyline points="12 3 17 8 12 13" />
                    </svg>
                  </span>
                  <div className="rtm-route-col">
                    <span className="rtm-route-label">Receiving</span>
                    <span className="rtm-route-branch">{profile.receiving_branch_name || '—'}</span>
                  </div>
                </div>
              ) : null}

              <div className="rtm-grid">
                <div className="rtm-col">
                  <div className="rtm-item">
                    <span className="rtm-label">Customer ID</span>
                    <span className="rtm-value">{formatCustomerDisplayId(profile)}</span>
                  </div>
                  {(isLimited || isOmReview) ? (
                    <div className="rtm-item">
                      <span className="rtm-label">Transfer Request Reference</span>
                      <span className="rtm-value">{profile.transfer_ref || '—'}</span>
                    </div>
                  ) : null}
                  <div className="rtm-item">
                    <span className="rtm-label">Mobile Number</span>
                    {isLimited && !profile.contact_phone_masked ? (
                      <span className="rtm-hidden-val">
                        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
                          <path d="M7 11V7a5 5 0 0 1 10 0v4" />
                        </svg>
                        Hidden until ownership transfer completes
                      </span>
                    ) : (
                      <span className="rtm-value">{profile.contact_phone_masked || profile.contact_phone || '—'}</span>
                    )}
                  </div>
                  <div className="rtm-item">
                    <span className="rtm-label">{(isLimited || isOmReview) ? 'Source Branch' : 'Home Branch'}</span>
                    <span className="rtm-value">{profile.branch_name || profile.source_branch_name || '—'}</span>
                  </div>
                  {(isLimited || isOmReview) ? (
                    <div className="rtm-item">
                      <span className="rtm-label">Receiving Branch</span>
                      <span className="rtm-value">{profile.receiving_branch_name || '—'}</span>
                    </div>
                  ) : (
                    <>
                      <div className="rtm-item">
                        <span className="rtm-label">Territory</span>
                        <span className="rtm-value">{profile.territory_name || '—'}</span>
                      </div>
                      <div className="rtm-item">
                        <span className="rtm-label">Registered</span>
                        <span className="rtm-value">{formatDisplayDateTime(profile.created_at) || '—'}</span>
                      </div>
                    </>
                  )}
                </div>

                <div className="rtm-col">
                  {(isLimited || isOmReview) ? (
                    <div className="rtm-item">
                      <span className="rtm-label">{isOmReview ? 'Confirmed Territory' : 'Proposed Territory'}</span>
                      <span className="rtm-value">{profile.proposed_territory_name || 'Pending confirmation'}</span>
                    </div>
                  ) : null}
                  <div className="rtm-item">
                    <span className="rtm-label">{(isLimited || isOmReview) ? 'Current Location (from transfer)' : 'Address'}</span>
                    <span className="rtm-value">{addressText}</span>
                  </div>
                  {(isLimited || isOmReview) && profile.transfer_reason ? (
                    <div className="rtm-item">
                      <span className="rtm-label">Transfer Reason</span>
                      <span className="rtm-value">{profile.transfer_reason}</span>
                    </div>
                  ) : null}
                  {isOmReview ? (
                    <>
                      <div className="rtm-item">
                        <span className="rtm-label">Receiving Sales Agent</span>
                        <span className="rtm-value">{profile.proposed_sales_agent_name || '—'}</span>
                      </div>
                      <div className="rtm-item">
                        <span className="rtm-label">Receiving Collector</span>
                        <span className="rtm-value">{profile.proposed_account_manager_name || '—'}</span>
                      </div>
                      {profile.source_release_note ? (
                        <div className="rtm-item">
                          <span className="rtm-label">Source Release Note</span>
                          <span className="rtm-value">{profile.source_release_note}</span>
                        </div>
                      ) : null}
                    </>
                  ) : null}
                  {profile.revision_note ? (
                    <div className="rtm-item">
                      <span className="rtm-label">Return Note</span>
                      <span className="rtm-value form-error">{profile.revision_note}</span>
                    </div>
                  ) : null}
                  {!isLimited && (profile.match_reasons || []).length ? (
                    <div className="rtm-item">
                      <span className="rtm-label">Match Indicators</span>
                      <span className="rtm-value">{(profile.match_reasons || []).join(', ')}</span>
                    </div>
                  ) : null}
                  {!isLimited && (profile.activity || profile.credit) ? (
                    <>
                      <div className="rtm-item">
                        <span className="rtm-label">Outstanding Balance</span>
                        <span className="rtm-value">
                          {profile.activity?.outstanding_balance != null
                            ? formatCurrency(Number(profile.activity.outstanding_balance))
                            : '—'}
                        </span>
                      </div>
                      <div className="rtm-item">
                        <span className="rtm-label">Credit</span>
                        <span className="rtm-value">
                          {profile.credit
                            ? `${profile.credit.credit_status || '—'} · limit ${formatMoneyOrNA(profile.credit.credit_limit)}`
                            : '—'}
                        </span>
                      </div>
                    </>
                  ) : null}
                  {!isLimited ? (
                    <>
                      <div className="rtm-item">
                        <span className="rtm-label">ID Verification</span>
                        <span className="rtm-value">{profile.id_verification_status || '—'}</span>
                      </div>
                      <div className="rtm-item">
                        <span className="rtm-label">Phone Verification</span>
                        <span className="rtm-value">{profile.phone_verification_status || '—'}</span>
                      </div>
                    </>
                  ) : null}
                </div>
              </div>
            </>
          )}
        </div>

        <div className="rtm-footer">
          <button className="rtm-btn" type="button" disabled={busy} onClick={onClose}>Close</button>
          <div className="rtm-footer-right">
            {(actions || []).map((action) => (
              <button
                key={action.key}
                className={action.variant === 'ghost' ? 'rtm-btn' : 'rtm-btn rtm-btn--primary'}
                type="button"
                disabled={busy || action.disabled}
                onClick={action.onClick}
              >
                {action.label}
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

function ReasonDialog({
  open,
  title,
  description,
  presets = [],
  confirmLabel,
  value,
  onChange,
  onCancel,
  onConfirm,
  busy = false,
}) {
  const { t, tu } = useI18n();
  const [selectedPreset, setSelectedPreset] = useState('');
  const resolvedConfirm = confirmLabel || t('action.confirm');
  if (!open) return null;

  const handlePresetChange = (preset) => {
    setSelectedPreset(preset);
    if (preset === '__other__') {
      onChange('');
    } else {
      onChange(preset);
    }
  };

  return (
    <div
      className="modal-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby="approval-reason-title"
      onClick={onCancel}
    >
      <div className="modal-content" style={{ maxWidth: 500 }} onClick={(e) => e.stopPropagation()}>
        <h3 id="approval-reason-title" style={{ marginTop: 0 }}>{title}</h3>
        {description ? <p className="muted">{description}</p> : null}
        {presets.length > 0 ? (
          <fieldset style={{ border: 'none', padding: 0, margin: '0 0 14px', display: 'flex', flexDirection: 'column', gap: 8 }}>
            <legend style={{ fontSize: '0.85rem', fontWeight: 600, color: '#344054', marginBottom: 6 }}>
              Select a reason
            </legend>
            {presets.map((preset) => (
              <label
                key={preset}
                style={{
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: 8,
                  padding: '8px 10px',
                  borderRadius: 8,
                  border: `1px solid ${selectedPreset === preset ? '#0f2238' : '#e4e7ec'}`,
                  background: selectedPreset === preset ? '#f8fafc' : '#ffffff',
                  cursor: 'pointer',
                  fontSize: '0.85rem',
                  color: '#101828',
                }}
              >
                <input
                  type="radio"
                  name="approval-reason-preset"
                  checked={selectedPreset === preset}
                  onChange={() => handlePresetChange(preset)}
                  disabled={busy}
                  style={{ marginTop: 2 }}
                />
                <span>{preset}</span>
              </label>
            ))}
            <label
              style={{
                display: 'flex',
                alignItems: 'flex-start',
                gap: 8,
                padding: '8px 10px',
                borderRadius: 8,
                border: `1px solid ${selectedPreset === '__other__' ? '#0f2238' : '#e4e7ec'}`,
                background: selectedPreset === '__other__' ? '#f8fafc' : '#ffffff',
                cursor: 'pointer',
                fontSize: '0.85rem',
                color: '#101828',
              }}
            >
              <input
                type="radio"
                name="approval-reason-preset"
                checked={selectedPreset === '__other__'}
                onChange={() => handlePresetChange('__other__')}
                disabled={busy}
                style={{ marginTop: 2 }}
              />
              <span>Other (specify below)</span>
            </label>
          </fieldset>
        ) : null}
        <div className="form-group">
          <label htmlFor="approval-reason-input">Reason *</label>
          <textarea
            id="approval-reason-input"
            rows={3}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            placeholder="Enter a clear reason"
            disabled={busy}
          />
        </div>
        <div className="modal-actions">
          <button className="button ghost" type="button" disabled={busy} onClick={onCancel}>{t('action.cancel')}</button>
          <button className="button" type="button" disabled={busy || !value.trim()} onClick={onConfirm}>
            {busy ? tu('Submitting…') : resolvedConfirm}
          </button>
        </div>
      </div>
    </div>
  );
}

function ConfirmDialog({
  open,
  title,
  description,
  route = null,
  columns = null,
  details = [],
  confirmLabel,
  cancelLabel,
  onCancel,
  onConfirm,
  busy = false,
  children = null,
}) {
  const { t, tu } = useI18n();
  const resolvedConfirm = confirmLabel || t('action.confirm');
  const resolvedCancel = cancelLabel || t('action.cancel');
  if (!open) return null;
  return (
    <div
      className="modal-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby="approval-confirm-title"
      onClick={busy ? undefined : onCancel}
    >
      <div className="rtm-modal" style={{ maxWidth: route || columns ? 540 : 480 }} onClick={(e) => e.stopPropagation()}>
        <div className="rtm-header" style={{ background: '#ffffff', borderBottom: 'none', paddingBottom: 8 }}>
          <div>
            <h3 id="approval-confirm-title" className="rtm-title">{title}</h3>
            {description ? (
              <p className="rtm-subtitle">
                <span>{description}</span>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <circle cx="12" cy="12" r="10" />
                  <line x1="12" y1="16" x2="12" y2="12" />
                  <line x1="12" y1="8" x2="12.01" y2="8" />
                </svg>
              </p>
            ) : null}
          </div>
          <button type="button" className="rtm-close" disabled={busy} onClick={onCancel} aria-label="Close modal">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>

        <div className="rtm-body" style={{ paddingTop: 10 }}>
          {route ? (
            <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto minmax(0, 1fr)', alignItems: 'center', gap: 12 }}>
              <div className="rtm-route-col">
                <span className="rtm-route-branch">{route.fromBranch || '—'}</span>
                <span className="rtm-route-label">{route.fromLabel || 'From / Source'}</span>
              </div>
              <span className="rtm-route-arrow" aria-hidden="true">
                <svg width="44" height="18" viewBox="0 0 48 18" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                  <line x1="2" y1="9" x2="14" y2="9" />
                  <path d="M20 6h8m0 0-2.5-2.5M28 6l-2.5 2.5" />
                  <path d="M28 12h-8m0 0 2.5-2.5M20 12l2.5 2.5" />
                  <line x1="34" y1="9" x2="45" y2="9" />
                  <path d="M41.5 5.5 45 9l-3.5 3.5" />
                </svg>
              </span>
              <div className="rtm-route-col">
                <span className="rtm-route-branch">{route.toBranch || '—'}</span>
                <span className="rtm-route-label">{route.toLabel || 'Receiving Branch'}</span>
              </div>
            </div>
          ) : null}

          {columns ? (
            <div className="rtm-grid" style={{ paddingTop: 4 }}>
              <div className="rtm-col">
                {(columns.left || []).map((row) => (
                  <div key={row.label} className="rtm-item">
                    <span className="rtm-label">{row.label}</span>
                    <span className="rtm-value" style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <span>{row.value ?? '—'}</span>
                      {row.badge ? (
                        <span style={{ width: 22, height: 22, borderRadius: '50%', background: '#f2f4f7', color: '#344054', fontSize: '0.7rem', fontWeight: 700, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>
                          {row.badge}
                        </span>
                      ) : null}
                    </span>
                  </div>
                ))}
              </div>
              <div className="rtm-col">
                {(columns.right || []).map((row) => (
                  <div key={row.label} className="rtm-item">
                    <span className="rtm-label">{row.label}</span>
                    <span className="rtm-value" style={{ overflowWrap: 'anywhere' }}>{row.value ?? '—'}</span>
                  </div>
                ))}
              </div>
            </div>
          ) : details.length ? (
            <dl className="account-detail-grid two-up" style={{ margin: '4px 0 0' }}>
              {details.map((row) => (
                <div key={row.label} style={row.fullWidth ? { gridColumn: '1 / -1' } : undefined}>
                  <dt className="muted">{row.label}</dt>
                  <dd style={{ margin: 0 }}>{row.value ?? '—'}</dd>
                </div>
              ))}
            </dl>
          ) : null}
          {children}
        </div>

        <div className="rtm-footer" style={{ justifyContent: 'flex-end', borderTop: 'none', paddingTop: 6 }}>
          <button className="rtm-btn" type="button" disabled={busy} onClick={onCancel}>
            {resolvedCancel}
          </button>
          <button className="rtm-btn rtm-btn--primary" type="button" disabled={busy} onClick={onConfirm}>
            {busy ? tu('Submitting…') : resolvedConfirm}
          </button>
        </div>
      </div>
    </div>
  );
}

function TransferDetailModal({
  detail,
  loading,
  onClose,
  onApprove,
  onReject,
  busy,
}) {
  const { t } = useI18n();
  if (!loading && !detail) return null;
  const detailId = detail?.transfer_id || detail?.id;
  const detailRef = detail?.transfer_ref || detail?.ref;
  return (
    <div
      className="modal-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby="transfer-detail-title"
      onClick={onClose}
    >
      <div
        className="modal-content"
        style={{ maxWidth: 720 }}
        data-record-key={detailId ? recordKey('transfer', detailId) : undefined}
        data-highlight-alt={detailRef || undefined}
        onClick={(e) => e.stopPropagation()}
      >
        {loading || !detail ? (
          <LoadingState message="Loading transfer lines…" />
        ) : (
          <>
            <div className="flex flex-col md:flex-row justify-between gap-4 items-start md:items-center mb-4">
              <div>
                <h3 id="transfer-detail-title" style={{ margin: 0 }}>{detail.transfer_ref}</h3>
                <p className="muted" style={{ margin: '4px 0 0' }}>
                  {detail.source_branch} → {detail.destination_branch}
                  {' · '}{detail.submitted_by_name || '—'}
                  {' · '}{formatDisplayDate(detail.submitted_date || detail.created_at)}
                </p>
              </div>
              <StatusBadge status={detail.status} />
            </div>
            {detail.notes ? <p className="muted">Notes: {detail.notes}</p> : null}
            <div className="muted" style={{ marginBottom: 12, fontSize: '0.9rem' }}>
              <div>
                Request date:{' '}
                {formatDisplayDate(detail.submitted_date || detail.created_at) || '—'}
              </div>
              <div>
                Proposed delivery:{' '}
                {formatDisplayDate(detail.requested_delivery_date) || '—'}
              </div>
              <div>
                Confirmed arrival:{' '}
                {formatDisplayDate(detail.confirmed_delivery_date || detail.requested_delivery_date) || '—'}
              </div>
              <div>
                Transportation:{' '}
                {detail.transport_available === false
                  ? 'No truck available — arrange alternative before scheduling'
                  : (detail.vehicle_label
                    || (detail.vehicle_id ? `Vehicle #${detail.vehicle_id}` : 'Truck assigned / pending'))}
              </div>
              {detail.delivery_status ? (
                <div style={{ marginTop: 4 }}>
                  Delivery status: <StatusBadge status={detail.delivery_status} />
                </div>
              ) : null}
              {detail.delivery_schedule_notes ? (
                <div style={{ marginTop: 4 }}>Coordination notes: {detail.delivery_schedule_notes}</div>
              ) : null}
              {detail.status === 'Rejected' && detail.approval_info ? (
                <div style={{ marginTop: 4, color: '#b91c1c' }}>
                  Rejection reason: {detail.approval_info}
                </div>
              ) : null}
            </div>
            <div className="corvex-table-wrapper">
              <table className="corvex-table">
                <thead>
                  <tr>
                    <th>SKU</th>
                    <th>Product</th>
                    <th>Qty</th>
                  </tr>
                </thead>
                <tbody>
                  {(detail.lines || []).map((line) => (
                    <tr key={line.line_id || line.product_id}>
                      <td><span className="mono-cell">{line.sku || '—'}</span></td>
                      <td><strong>{line.product_name}</strong></td>
                      <td>{line.quantity}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="modal-actions" style={{ marginTop: 16 }}>
              <button className="button ghost" type="button" disabled={busy} onClick={onClose}>{t('action.close')}</button>
              {['Pending Approval', 'Submitted'].includes(detail.status) ? (
                <>
                  <button className="button secondary" type="button" disabled={busy} onClick={() => onReject(detail.transfer_id)}>
                    {t('action.reject')}
                  </button>
                  <button className="button" type="button" disabled={busy} onClick={() => onApprove(detail.transfer_id)}>
                    {t('action.approve')}
                  </button>
                </>
              ) : null}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function InventoryDocModal({
  titleId,
  heading,
  subtitle,
  status,
  notes,
  columns,
  lines,
  lineKey,
  loading,
  onClose,
  onApprove,
  onReject,
  busy,
  loadingMessage,
  recordEntity = null,
  recordId = null,
  recordAlt = null,
}) {
  const { t } = useI18n();
  if (!loading && !heading) return null;
  return (
    <div className="modal-overlay" role="dialog" aria-modal="true" aria-labelledby={titleId} onClick={onClose}>
      <div
        className="modal-content"
        style={{ maxWidth: 720 }}
        data-record-key={recordEntity && recordId ? recordKey(recordEntity, recordId) : undefined}
        data-highlight-alt={recordAlt || heading || undefined}
        onClick={(e) => e.stopPropagation()}
      >
        {loading || !heading ? (
          <LoadingState message={loadingMessage || 'Loading…'} />
        ) : (
          <>
            <div className="flex flex-col md:flex-row justify-between gap-4 items-start md:items-center mb-4">
              <div>
                <h3 id={titleId} style={{ margin: 0 }}>{heading}</h3>
                {subtitle ? <p className="muted" style={{ margin: '4px 0 0' }}>{subtitle}</p> : null}
              </div>
              {status ? <StatusBadge status={status} /> : null}
            </div>
            {notes ? <p className="muted">Notes: {notes}</p> : null}
            <div className="corvex-table-wrapper">
              <table className="corvex-table">
                <thead>
                  <tr>
                    {columns.map((col) => <th key={col.key}>{col.label}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {(lines || []).map((line) => (
                    <tr key={lineKey(line)}>
                      {columns.map((col) => (
                        <td key={col.key}>{col.render(line)}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="modal-actions" style={{ marginTop: 16 }}>
              <button className="button ghost" type="button" disabled={busy} onClick={onClose}>{t('action.close')}</button>
              <button className="button secondary" type="button" disabled={busy} onClick={onReject}>{t('action.reject')}</button>
              <button className="button" type="button" disabled={busy} onClick={onApprove}>{t('approval.approveAndPost')}</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

export function ApprovalCenterPage({
  navigate,
  showToast,
  opsBase,
}) {
  const { t } = useI18n();
  const currentUser = getCurrentUser();
  const isOm = ['operating_manager', 'super_admin'].includes(
    String(currentUser?.roleSlug || currentUser?.role?.slug || '')
  );
  const [tab, setTab] = useState(() => {
    const fromSearch = tabFromSearch();
    if (isOm) return normalizeOmApprovalTab(fromSearch, 'ci');
    if (fromSearch === 'ci') return 'collections';
    if (fromSearch) return fromSearch;
    return 'collections';
  });
  const [transferList, setTransferList] = useState([]);
  const [deliveryMonitorList, setDeliveryMonitorList] = useState([]);
  const [restockList, setRestockList] = useState([]);
  const [stockCountList, setStockCountList] = useState([]);
  const [invoiceList, setInvoiceList] = useState([]);
  const [collectionList, setCollectionList] = useState([]);
  const [customerChangeList, setCustomerChangeList] = useState([]);
  const [identityReviewList, setIdentityReviewList] = useState([]);
  const [branchTransferList, setBranchTransferList] = useState([]);
  const [escalatedCiList, setEscalatedCiList] = useState([]);
  const [bmQueueCiList, setBmQueueCiList] = useState([]);
  const [ciCeiling, setCiCeiling] = useState(bmCiApprovalCeiling());
  const [branchOptions, setBranchOptions] = useState([]);
  const [branchFilter, setBranchFilter] = useState('');
  const [targetTerritoryOptionsByTransfer, setTargetTerritoryOptionsByTransfer] = useState({});
  const [transferDrafts, setTransferDrafts] = useState({});
  const [receivingSalesAgents, setReceivingSalesAgents] = useState([]);
  const [receivingCollectors, setReceivingCollectors] = useState([]);
  const [staffOptionsLoaded, setStaffOptionsLoaded] = useState(false);
  const [summary, setSummary] = useState(null);
  const [queueSummary, setQueueSummary] = useState(null);
  const [invoiceReview, setInvoiceReview] = useState({ open: false, id: null, seed: null });
  const [profileDrawer, setProfileDrawer] = useState({
    open: false,
    loading: false,
    profile: null,
    limited: false,
    title: undefined,
    actions: [],
    transfer: null,
  });
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState(null);

  const [transferDetail, setTransferDetail] = useState(null);
  const [transferDetailLoading, setTransferDetailLoading] = useState(false);
  const [restockDetail, setRestockDetail] = useState(null);
  const [restockDetailLoading, setRestockDetailLoading] = useState(false);
  const [stockCountDetail, setStockCountDetail] = useState(null);
  const [stockCountDetailLoading, setStockCountDetailLoading] = useState(false);

  const [reasonDialog, setReasonDialog] = useState(null);
  const [reasonText, setReasonText] = useState('');
  const [confirmDialog, setConfirmDialog] = useState(null);
  const [ciApproval, setCiApproval] = useState({ dueDay: '', needsAck: false, ack: false });
  const [pendingFocus, setPendingFocus] = useState(null);
  const [highlightReady, setHighlightReady] = useState(false);

  const reload = async () => {
    setLoading(true);
    if (isOm) {
      const [trRes, monitorRes, restockRes, summaryRes, xferRes, ciRes, policyRes, branchesRes] = await Promise.all([
        fetchInventoryTransfers({ status: 'pending', limit: 100 }),
        fetchInventoryTransfers({ limit: 100 }),
        fetchPendingRestocks(),
        fetchApprovalCenterSummary(),
        fetchBranchTransfers({ limit: 100 }),
        fetchCreditInvestigations({ status: 'Needs Decision', limit: 100 }),
        fetchCreditSuggestionPolicies(),
        apiClient.get('/branches').catch(() => null),
      ]);

      const ceiling = bmCiApprovalCeiling(policyRes?.success ? policyRes.data : null);
      setCiCeiling(ceiling);

      let nextTransfers = [];
      if (trRes.success) {
        nextTransfers = sortOldestFirst(
          (trRes.data || [])
            .filter((t) => ['Pending Approval', 'Submitted'].includes(t.status))
            .map(mapInventoryTransferRow),
          'date'
        );
      }
      if (monitorRes.success) {
        setDeliveryMonitorList(
          sortOldestFirst(
            (monitorRes.data || [])
              .filter((t) => !['Pending Approval', 'Submitted'].includes(t.status)
                || t.transport_available === false
                || ['Delayed', 'Cancelled', 'Rejected'].includes(t.delivery_status))
              .map(mapInventoryTransferRow)
              .slice(0, 40),
            'date'
          )
        );
      } else {
        setDeliveryMonitorList([]);
      }
      const nextRestocks = restockRes.success
        ? sortOldestFirst(restockRes.data || [], 'submitted_at')
        : [];
      const rawXfers = xferRes.success ? (xferRes.data || []) : [];
      const nextXfers = sortOldestFirst(
        rawXfers.filter((row) => String(row.status || '') === 'Pending OM'),
        'created_at'
      );
      const mappedCi = (ciRes.success ? (ciRes.data || []) : [])
        .map(mapCreditReviewRow)
        .filter(Boolean);
      const nextCi = sortOldestFirst(
        filterEscalatedCreditInvestigations(mappedCi, ceiling),
        'submissionDate'
      );

      setTransferList(nextTransfers);
      setRestockList(nextRestocks);
      setBranchTransferList(nextXfers);
      setEscalatedCiList(nextCi);
      setBmQueueCiList(sortOldestFirst(
        filterBmQueueCreditInvestigations(mappedCi, ceiling),
        'submissionDate'
      ));
      setCollectionList([]);
      setInvoiceList([]);
      setStockCountList([]);
      setCustomerChangeList([]);
      setIdentityReviewList([]);
      if (summaryRes.success) setSummary(summaryRes.data || null);
      else setSummary(null);

      const branchRows = branchesRes?.data?.data || branchesRes?.data || [];
      if (Array.isArray(branchRows) && branchRows.length) {
        const nextBranches = branchRows.map((b) => ({
          id: b.id ?? b.branch_id,
          name: b.branch_name || b.name,
        })).filter((b) => b.id != null);
        setBranchOptions(nextBranches);
        setBranchFilter((current) => {
          const stillValid = nextBranches.some((b) => String(b.id) === String(current));
          return stillValid ? String(current) : String(nextBranches[0].id);
        });
      }

      try {
        const params = new URLSearchParams(window.location.search);
        const focusId = String(params.get('highlight') || params.get('id') || '').trim();
        const focusTab = tabFromSearch();
        if (focusId && ['transfers', 'restocks', 'branch-transfers', 'ci'].includes(focusTab)) {
          setPendingFocus({ tab: focusTab, id: focusId });
        }
      } catch { /* ignore */ }

      const preferred = normalizeOmApprovalTab(tabFromSearch(), null);
      const counts = {
        ci: nextCi.length,
        transfers: nextTransfers.length,
        restocks: nextRestocks.length,
        'branch-transfers': nextXfers.length,
      };
      setTab((current) => {
        const currentOm = normalizeOmApprovalTab(current, null);
        if (preferred && counts[preferred] != null) return preferred;
        if (currentOm && counts[currentOm] > 0) return currentOm;
        if (counts.ci > 0) return 'ci';
        if (counts.transfers > 0) return 'transfers';
        if (counts.restocks > 0) return 'restocks';
        if (counts['branch-transfers'] > 0) return 'branch-transfers';
        return 'ci';
      });
      setLoading(false);
      return;
    }

    const [trRes, restockRes, countRes, invRes, pendingPayRes, summaryRes, changesRes, xferRes, identityRes] = await Promise.all([
      fetchInventoryTransfers({ status: 'pending', limit: 100 }),
      fetchPendingRestocks(),
      fetchPendingStockCounts(),
      fetchPendingSalesInvoices(),
      fetchCollectionsForReview('Pending'),
      fetchApprovalCenterSummary(),
      fetchCustomerChangeRequests({ status: 'Pending' }),
      fetchBranchTransfers({ limit: 100 }),
      fetchCustomers({ status: 'Pending Identity Review', limit: 100, sort_by: 'created_at', sort_dir: 'asc' }),
    ]);

    let nextTransfers = [];
    if (trRes.success) {
      nextTransfers = sortOldestFirst(
        (trRes.data || [])
          .filter((t) => ['Pending Approval', 'Submitted'].includes(t.status))
          .filter((t) => Number(t.source_branch_id) === Number(getUserBranchId(currentUser)))
          .map(mapInventoryTransferRow),
        'date'
      );
    }
    const nextRestocks = restockRes.success
      ? sortOldestFirst(restockRes.data || [], 'submitted_at')
      : [];
    const nextCounts = countRes.success
      ? sortOldestFirst(countRes.data || [], 'created_at')
      : [];
    const nextInvoices = invRes.success
      ? sortOldestFirst(invRes.data || [], 'created_at')
      : [];
    const nextCollections = pendingPayRes.success
      ? sortOldestFirst(pendingPayRes.data || [], 'payment_date')
      : [];

    setTransferList(nextTransfers);
    setDeliveryMonitorList([]);
    setRestockList(nextRestocks);
    setStockCountList(nextCounts);
    setInvoiceList(nextInvoices);
    setCollectionList(nextCollections);
    setCustomerChangeList(changesRes.success ? (changesRes.data || []) : []);
    const nextIdentity = identityRes.success
      ? sortOldestFirst(identityRes.data || [], 'created_at')
      : [];
    setIdentityReviewList(nextIdentity);
    setEscalatedCiList([]);
    setBmQueueCiList([]);
    try {
      const params = new URLSearchParams(window.location.search);
      const focusId = String(params.get('highlight') || params.get('id') || params.get('verificationId') || '').trim();
      const focusTab = tabFromSearch();
      if (focusId && ['transfers', 'restocks', 'stock-counts', 'identity'].includes(focusTab)) {
        setPendingFocus({ tab: focusTab, id: focusId });
      }
    } catch { /* ignore */ }
    const rawXfers = xferRes.success ? (xferRes.data || []) : [];
    // BM action queue: hide SA-return noise.
    const nextXfers = sortOldestFirst(
      rawXfers.filter((row) => !['Returned to SA', 'Needs Revision'].includes(String(row.status || ''))),
      'created_at'
    );
    setBranchTransferList(nextXfers);
    if (summaryRes.success) setSummary(summaryRes.data || null);
    else setSummary(null);

    const preferred = tabFromSearch();
    const counts = {
      collections: nextCollections.length,
      invoices: nextInvoices.length,
      transfers: nextTransfers.length,
      restocks: nextRestocks.length,
      'stock-counts': nextCounts.length,
      'customer-changes': changesRes.success ? (changesRes.data || []).length : 0,
      identity: nextIdentity.length,
      'branch-transfers': nextXfers.length,
    };
    setTab((current) => {
      if (preferred === 'ci') {
        navigate(`${opsBase}/ci-approvals`, { replace: true });
        return current;
      }
      if (preferred && counts[preferred] != null) return preferred;
      if (counts[current] > 0) return current;
      if (counts.identity > 0) return 'identity';
      if (counts.collections > 0) return 'collections';
      if (counts.invoices > 0) return 'invoices';
      if (counts.transfers > 0) return 'transfers';
      if (counts.restocks > 0) return 'restocks';
      if (counts['stock-counts'] > 0) return 'stock-counts';
      if (counts['customer-changes'] > 0) return 'customer-changes';
      if (counts['branch-transfers'] > 0) return 'branch-transfers';
      return 'collections';
    });

    setLoading(false);
  };

  useEffect(() => {
    // BM: Approval Center ?tab=ci → dedicated Credit Investigations desk
    if (!isOm && tabFromSearch() === 'ci') {
      navigate(`${opsBase}/ci-approvals`, { replace: true });
      return;
    }
    reload();
  }, []);

  const omCiRows = useMemo(() => {
    if (!branchFilter) return [];
    return escalatedCiList.filter((row) => Number(row.branchId) === Number(branchFilter));
  }, [escalatedCiList, branchFilter]);
  const omBmQueueCiRows = useMemo(() => {
    if (!branchFilter) return [];
    return bmQueueCiList.filter((row) => Number(row.branchId) === Number(branchFilter));
  }, [bmQueueCiList, branchFilter]);
  const omTransferRows = useMemo(() => {
    if (!branchFilter) return [];
    const selected = branchOptions.find((b) => Number(b.id) === Number(branchFilter));
    const needle = String(selected?.name || '').replace(/\s*Branch\s*/i, '').toLowerCase();
    return transferList.filter((row) => {
      const from = String(row.from || row.source_branch_name || '').toLowerCase();
      const to = String(row.to || row.destination_branch_name || '').toLowerCase();
      return from.includes(needle) || to.includes(needle)
        || Number(row.source_branch_id) === Number(branchFilter)
        || Number(row.destination_branch_id) === Number(branchFilter);
    });
  }, [transferList, branchFilter, branchOptions]);
  const omRestockRows = useMemo(() => {
    if (!branchFilter) return [];
    return restockList.filter((row) => Number(row.branch_id) === Number(branchFilter));
  }, [restockList, branchFilter]);
  const omBranchTransferRows = useMemo(() => {
    if (!branchFilter) return [];
    return branchTransferList.filter((row) => (
      Number(row.source_branch_id) === Number(branchFilter)
      || Number(row.target_branch_id) === Number(branchFilter)
    ));
  }, [branchTransferList, branchFilter]);

  const counts = useMemo(() => {
    if (isOm) {
      return {
        ci: omCiRows.length,
        transfers: omTransferRows.length,
        restocks: omRestockRows.length,
        'branch-transfers': omBranchTransferRows.length,
      };
    }
    return {
      collections: collectionList.length,
      invoices: invoiceList.length,
      transfers: transferList.length,
      restocks: restockList.length,
      'stock-counts': stockCountList.length,
      'customer-changes': customerChangeList.length,
      identity: identityReviewList.length,
      'branch-transfers': branchTransferList.length,
    };
  }, [
    isOm, omCiRows, omTransferRows, omRestockRows, omBranchTransferRows,
    collectionList, invoiceList, transferList, restockList, stockCountList,
    customerChangeList, identityReviewList, branchTransferList,
  ]);

  const tabs = isOm
    ? OM_APPROVAL_TABS.map((item) => ({
      key: item.key,
      label: `${item.label} (${counts[item.key] || 0})`,
    }))
    : [
      { key: 'identity', label: t('approval.tab.identity', { count: counts.identity }) },
      { key: 'collections', label: t('approval.tab.collections', { count: counts.collections }) },
      { key: 'invoices', label: t('approval.tab.invoices', { count: counts.invoices }) },
      { key: 'transfers', label: t('approval.tab.transfers', { count: counts.transfers }) },
      { key: 'restocks', label: t('approval.tab.restocks', { count: counts.restocks }) },
      { key: 'stock-counts', label: t('approval.tab.stockCounts', { count: counts['stock-counts'] }) },
      { key: 'customer-changes', label: t('approval.tab.customerChanges', { count: counts['customer-changes'] }) },
      { key: 'branch-transfers', label: t('approval.tab.branchTransfers', { count: counts['branch-transfers'] }) },
    ];

  const omKpis = useMemo(() => {
    if (!isOm) return null;
    const pending = (counts.ci || 0) + (counts.transfers || 0) + (counts.restocks || 0) + (counts['branch-transfers'] || 0);
    const escalatedValue = omCiRows.reduce((sum, row) => sum + (Number(row.requestedLimit) || 0), 0);
    const oldestCandidates = [
      ...omCiRows.map((r) => r.submissionDate),
      ...omTransferRows.map((r) => r.date),
      ...omRestockRows.map((r) => r.submitted_at),
      ...omBranchTransferRows.map((r) => r.created_at),
    ].filter(Boolean).map((d) => new Date(d).getTime()).filter(Number.isFinite);
    const oldestMs = oldestCandidates.length ? Math.min(...oldestCandidates) : null;
    return {
      pending,
      escalatedValue,
      pendingStock: (counts.transfers || 0) + (counts.restocks || 0),
      oldestLabel: oldestMs != null ? waitingLabelManila(new Date(oldestMs).toISOString()) : '—',
    };
  }, [isOm, counts, omCiRows, omTransferRows, omRestockRows, omBranchTransferRows]);

  const paginationCollections = usePagination(collectionList);
  const paginationInvoices = usePagination(invoiceList);
  const paginationTransfers = usePagination(isOm ? omTransferRows : transferList);
  const paginationRestocks = usePagination(isOm ? omRestockRows : restockList);
  const paginationStockCounts = usePagination(stockCountList);
  const paginationCi = usePagination(omCiRows);
  const paginationBmQueueCi = usePagination(omBmQueueCiRows);

  const highlightEntityByTab = {
    ci: 'credit_investigation',
    collections: 'collection',
    invoices: 'invoice',
    transfers: 'transfer',
    restocks: 'restock',
    'stock-counts': 'stock_count',
    'customer-changes': 'customer_change',
    identity: 'customer',
    'branch-transfers': 'branch_transfer',
  };

  const deadlineFor = (type, id) => summary?.approval_deadlines?.find(
    (item) => item.type === type && Number(item.id) === Number(id)
  );

  const approveEscalatedCi = async (ciId, approvedLimit) => {
    const dueDay = Number(ciApproval.dueDay);
    if (!Number.isInteger(dueDay) || dueDay < 1 || dueDay > 28) {
      showToast?.('Select a payment due day from 1 to 28.', 'error');
      return;
    }
    if (ciApproval.needsAck && !ciApproval.ack) {
      showToast?.('Acknowledge the linked other-branch obligations before approving.', 'error');
      return;
    }
    setBusyKey(`ci-approve-${ciId}`);
    const result = await patchCreditInvestigation(ciId, {
      status: 'Approved',
      approved_credit_limit: approvedLimit,
      approved_payment_due_day: dueDay,
      cross_branch_obligations_acknowledged: Boolean(ciApproval.ack),
    });
    setBusyKey(null);
    if (result.success) {
      showToast?.(
        omDecisionRecordedMessage('Approved escalated credit', { ref: `CI-${ciId}` }),
        'success',
      );
      setConfirmDialog(null);
      reload();
    } else {
      showToast?.(result.message || 'Approve failed.', 'error');
    }
  };

  const rejectEscalatedCi = (ciId) => {
    setReasonDialog({
      key: `ci-reject-${ciId}`,
      title: 'Reject escalated credit application',
      placeholder: 'Reason for rejection',
      onSubmit: async (reason) => {
        setBusyKey(`ci-reject-${ciId}`);
        const result = await patchCreditInvestigation(ciId, {
          status: 'Rejected',
          rejection_reason: reason,
        });
        setBusyKey(null);
        setReasonDialog(null);
        if (result.success) {
          showToast?.(
            omDecisionRecordedMessage('Rejected escalated credit', { ref: `CI-${ciId}` }),
            'success',
          );
          reload();
        } else {
          showToast?.(result.message || 'Reject failed.', 'error');
        }
      },
    });
  };
  const highlightEntity = highlightEntityByTab[tab] || null;

  useEffect(() => {
    setHighlightReady(false);
    if (loading) return undefined;

    let focusId = '';
    try {
      const params = new URLSearchParams(window.location.search);
      focusId = String(params.get('highlight') || params.get('id') || params.get('verificationId') || '').trim();
    } catch {
      focusId = '';
    }
    if (!focusId || !highlightEntity) {
      setHighlightReady(true);
      return undefined;
    }

    const pageSize = 10;
    const goToMatch = (rows, matchFn, goToPage) => {
      const index = rows.findIndex(matchFn);
      if (index < 0) return false;
      goToPage(Math.floor(index / pageSize) + 1);
      return true;
    };

    if (tab === 'collections') {
      goToMatch(
        collectionList,
        (row) => idsMatch(row.collectionpayment_id, focusId) || idsMatch(row.receipt_number, focusId),
        paginationCollections.goToPage
      );
    } else if (tab === 'invoices') {
      goToMatch(
        invoiceList,
        (row) => idsMatch(row.sales_invoices_id, focusId) || idsMatch(row.invoice_number, focusId),
        paginationInvoices.goToPage
      );
    } else if (tab === 'transfers') {
      goToMatch(
        transferList,
        (row) => idsMatch(row.id, focusId) || idsMatch(row.transfer_id, focusId) || idsMatch(row.ref, focusId) || idsMatch(row.transfer_ref, focusId),
        paginationTransfers.goToPage
      );
    } else if (tab === 'restocks') {
      goToMatch(
        restockList,
        (row) => idsMatch(row.restock_id, focusId) || idsMatch(row.restock_ref, focusId) || idsMatch(row.delivery_ref, focusId),
        paginationRestocks.goToPage
      );
    } else if (tab === 'stock-counts') {
      goToMatch(
        stockCountList,
        (row) => idsMatch(row.count_id, focusId) || idsMatch(row.count_ref, focusId),
        paginationStockCounts.goToPage
      );
    }

    const timer = window.setTimeout(() => setHighlightReady(true), 60);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, tab, collectionList, invoiceList, transferList, restockList, stockCountList]);

  useNotificationHighlight(highlightEntity, {
    enabled: !loading && Boolean(highlightEntity),
    ready: highlightReady,
  });

  const openReasonDialog = (config) => {
    setReasonText('');
    setReasonDialog(config);
  };

  const closeReasonDialog = () => {
    if (busyKey) return;
    setReasonDialog(null);
    setReasonText('');
  };

  const submitReasonDialog = async () => {
    if (!reasonDialog) return;
    const reason = reasonText.trim();
    if (!reason) {
      showToast?.('Reason required.', 'error');
      return;
    }
    setBusyKey(reasonDialog.key);
    try {
      await reasonDialog.onSubmit(reason);
      setReasonDialog(null);
      setReasonText('');
    } catch {
      // Toast already shown by action handler.
    } finally {
      setBusyKey(null);
    }
  };

  const openTransferDetail = async (transferId) => {
    setTransferDetailLoading(true);
    setTransferDetail(null);
    const result = await fetchInventoryTransferById(transferId);
    if (result.success) setTransferDetail(result.data);
    else showToast?.(result.message || 'Could not load transfer lines.', 'error');
    setTransferDetailLoading(false);
  };

  const approveTransfer = async (transferId) => {
    setBusyKey(`transfer-approve-${transferId}`);
    const result = await patchInventoryTransfer(transferId, { status: 'Approved' });
    setBusyKey(null);
    if (result.success) {
      showToast?.(
        isOm
          ? omDecisionRecordedMessage('Approved inventory transfer', { ref: `#${transferId}` })
          : 'Transfer approved. Source warehouse can confirm shipment.',
        'success',
      );
      setTransferDetail(null);
      setConfirmDialog(null);
      reload();
    } else showToast?.(result.message || 'Approve failed.', 'error');
  };

  const confirmOmApproveTransfer = (transferRow) => {
    setConfirmDialog({
      title: 'Approve inventory transfer',
      description: 'Review the request details before approving.',
      confirmLabel: 'Approve',
      details: [
        { label: 'Reference', value: transferRow.ref || transferRow.id },
        { label: 'Route', value: `${transferRow.from || '—'} → ${transferRow.to || '—'}` },
        { label: 'Requested by', value: transferRow.requestedBy || '—' },
        { label: 'Submitted', value: formatDisplayDateTime(transferRow.date) },
        { label: 'Summary', value: `${transferRow.lineCount || 1} line(s) · ${transferRow.qty || 0} units` },
        { label: 'Reason', value: 'Inter-branch / warehouse transfer requires organization approval', fullWidth: true },
        { label: 'Status', value: transferRow.status || 'Pending Approval' },
      ],
      onConfirm: () => approveTransfer(transferRow.id),
    });
  };

  const rejectTransfer = (transferId) => {
    openReasonDialog({
      key: `transfer-reject-${transferId}`,
      title: 'Reject inventory transfer',
      description: 'Provide a reason for rejecting this transfer document.',
      confirmLabel: 'Reject Transfer',
      onSubmit: async (reason) => {
        const result = await patchInventoryTransfer(transferId, {
          status: 'Rejected',
          approval_info: reason,
        });
        if (result.success) {
          showToast?.(
            isOm
              ? omDecisionRecordedMessage('Rejected inventory transfer', { ref: `#${transferId}` })
              : 'Transfer rejected.',
            'success',
          );
          setTransferDetail(null);
          reload();
        } else {
          showToast?.(result.message || 'Reject failed.', 'error');
          throw new Error(result.message || 'Reject failed.');
        }
      },
    });
  };

  const openRestockDetail = async (restockId) => {
    setRestockDetailLoading(true);
    setRestockDetail(null);
    const result = await fetchRestockApprovalById(restockId);
    if (result.success) setRestockDetail(result.data);
    else showToast?.(result.message || 'Could not load restock.', 'error');
    setRestockDetailLoading(false);
  };

  const approveRestock = async (restockId) => {
    setBusyKey(`restock-approve-${restockId}`);
    const result = await patchRestockApproval(restockId, { status: 'Approved' });
    setBusyKey(null);
    if (result.success) {
      showToast?.(
        isOm
          ? omDecisionRecordedMessage('Approved central restock', { ref: `#${restockId}` })
          : (result.message || 'Restock approved and posted.'),
        'success',
      );
      setRestockDetail(null);
      setConfirmDialog(null);
      reload();
    } else showToast?.(result.message || 'Approve failed.', 'error');
  };

  const confirmOmApproveRestock = (row) => {
    setConfirmDialog({
      title: 'Approve central restock',
      description: 'Review the request details before approving.',
      confirmLabel: 'Approve',
      details: [
        { label: 'Reference', value: row.restock_ref || row.restock_id },
        { label: 'Branch / warehouse', value: row.branch_name || 'Central / warehouse' },
        { label: 'Requested by', value: row.submitted_by_name || row.recorded_by_name || '—' },
        { label: 'Submitted', value: formatDisplayDateTime(row.submitted_at || row.received_date) },
        { label: 'Supplier', value: row.supplier_name || '—' },
        { label: 'Reason', value: 'Restock awaiting Branch Manager or Operating Manager approval', fullWidth: true },
        { label: 'Status', value: row.status || 'Pending Approval' },
      ],
      onConfirm: () => approveRestock(row.restock_id),
    });
  };

  const rejectRestock = (restockId) => {
    openReasonDialog({
      key: `restock-reject-${restockId}`,
      title: 'Reject restock',
      description: 'Stock will not increase. Provide a reason for the warehouse team.',
      confirmLabel: 'Reject Restock',
      onSubmit: async (reason) => {
        const result = await patchRestockApproval(restockId, {
          status: 'Rejected',
          decision_remarks: reason,
        });
        if (result.success) {
          showToast?.(
            isOm
              ? omDecisionRecordedMessage('Rejected central restock', { ref: `#${restockId}` })
              : (result.message || 'Restock rejected.'),
            'success',
          );
          setRestockDetail(null);
          reload();
        } else {
          showToast?.(result.message || 'Reject failed.', 'error');
          throw new Error(result.message || 'Reject failed.');
        }
      },
    });
  };

  const openStockCountDetail = async (countId) => {
    setStockCountDetailLoading(true);
    setStockCountDetail(null);
    const result = await fetchStockCountApprovalById(countId);
    if (result.success) setStockCountDetail(result.data);
    else showToast?.(result.message || 'Could not load stock count.', 'error');
    setStockCountDetailLoading(false);
  };

  useEffect(() => {
    if (!pendingFocus?.id || !pendingFocus?.tab || loading) return undefined;
    const { tab: focusTab, id } = pendingFocus;
    setPendingFocus(null);

    if (focusTab === 'transfers') {
      const match = transferList.find((row) => (
        idsMatch(row.id, id) || idsMatch(row.transfer_id, id) || idsMatch(row.ref, id) || idsMatch(row.transfer_ref, id)
      ));
      const numericId = match?.id || match?.transfer_id || ( /^\d+$/.test(String(id)) ? id : null);
      if (numericId) openTransferDetail(numericId);
      else showToast?.('Transfer record is not in the current approval queue.', 'info');
    } else if (focusTab === 'restocks') {
      const match = restockList.find((row) => (
        idsMatch(row.restock_id, id) || idsMatch(row.restock_ref, id) || idsMatch(row.delivery_ref, id)
      ));
      const numericId = match?.restock_id || (/^\d+$/.test(String(id)) ? id : null);
      if (numericId) openRestockDetail(numericId);
      else showToast?.('Restock record is not in the current approval queue.', 'info');
    } else if (focusTab === 'stock-counts') {
      const match = stockCountList.find((row) => (
        idsMatch(row.count_id, id) || idsMatch(row.count_ref, id)
      ));
      const numericId = match?.count_id || (/^\d+$/.test(String(id)) ? id : null);
      if (numericId) openStockCountDetail(numericId);
      else showToast?.('Stock count record is not in the current approval queue.', 'info');
    }
    return undefined;
    // Intentionally run when load completes with a deep-link focus target.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingFocus, loading, transferList, restockList, stockCountList]);

  const approveStockCount = async (countId) => {
    setBusyKey(`count-approve-${countId}`);
    const result = await patchStockCountApproval(countId, { status: 'Approved' });
    setBusyKey(null);
    if (result.success) {
      showToast?.(result.message || 'Stock count approved and posted.', 'success');
      setStockCountDetail(null);
      reload();
    } else showToast?.(result.message || 'Approve failed.', 'error');
  };

  const rejectStockCount = (countId) => {
    openReasonDialog({
      key: `count-reject-${countId}`,
      title: 'Reject stock count',
      description: 'Inventory balances will stay unchanged. Provide a reason.',
      confirmLabel: 'Reject Stock Count',
      onSubmit: async (reason) => {
        const result = await patchStockCountApproval(countId, {
          status: 'Rejected',
          decision_remarks: reason,
        });
        if (result.success) {
          showToast?.(result.message || 'Stock count rejected.', 'success');
          setStockCountDetail(null);
          reload();
        } else {
          showToast?.(result.message || 'Reject failed.', 'error');
          throw new Error(result.message || 'Reject failed.');
        }
      },
    });
  };

  const removeInvoiceFromQueue = (invoiceId) => {
    setInvoiceList((prev) => prev.filter((row) => Number(row.sales_invoices_id) !== Number(invoiceId)));
    setInvoiceReview((prev) => (
      Number(prev.id) === Number(invoiceId) ? { open: false, id: null, seed: null } : prev
    ));
  };

  const confirmInvoice = async (invoiceId) => {
    const seed = invoiceReview?.seed
      || invoiceList.find((row) => Number(row.sales_invoices_id) === Number(invoiceId))
      || null;
    const needsSameDayPickup = String(seed?.spot_cash_settlement || '').toLowerCase() === 'awaiting_pickup';

    setBusyKey(`invoice-confirm-${invoiceId}`);
    const result = await patchSalesInvoiceReview(invoiceId, { status: 'Confirmed' });
    setBusyKey(null);
    if (result.success) {
      showToast?.(
        needsSameDayPickup
          ? (result.message || 'Invoice acknowledged.') + ' Assign a collector for same-day cash pickup.'
          : (result.message || 'Invoice acknowledged.'),
        'success'
      );
      removeInvoiceFromQueue(invoiceId);
      fetchApprovalCenterSummary().then((summaryRes) => {
        if (summaryRes.success) setSummary(summaryRes.data || null);
      });
      if (needsSameDayPickup && opsBase) {
        navigate(
          `${opsBase}/field-operations/collectors?spotCashPickup=${encodeURIComponent(invoiceId)}`
        );
      }
    } else {
      showToast?.(result.message || 'Acknowledge failed.', 'error');
      throw new Error(result.message || 'Acknowledge failed.');
    }
  };

  const rejectInvoice = async (invoiceId, reasonFromDrawer) => {
    if (reasonFromDrawer != null) {
      setBusyKey(`invoice-reject-${invoiceId}`);
      const result = await patchSalesInvoiceReview(invoiceId, {
        status: 'Cancelled',
        review_note: reasonFromDrawer,
      });
      setBusyKey(null);
      if (result.success) {
        showToast?.(result.message || 'Invoice rejected.', 'success');
        removeInvoiceFromQueue(invoiceId);
        fetchApprovalCenterSummary().then((summaryRes) => {
          if (summaryRes.success) setSummary(summaryRes.data || null);
        });
      } else {
        showToast?.(result.message || 'Reject failed.', 'error');
        throw new Error(result.message || 'Reject failed.');
      }
      return;
    }
    openReasonDialog({
      key: `invoice-reject-${invoiceId}`,
      title: 'Reject sales invoice',
      description: 'Rejection returns stock and reopens the related purchase request when applicable.',
      confirmLabel: 'Reject Invoice',
      onSubmit: async (reason) => {
        const result = await patchSalesInvoiceReview(invoiceId, {
          status: 'Cancelled',
          review_note: reason,
        });
        if (result.success) {
          showToast?.(result.message || 'Invoice rejected.', 'success');
          removeInvoiceFromQueue(invoiceId);
          fetchApprovalCenterSummary().then((summaryRes) => {
            if (summaryRes.success) setSummary(summaryRes.data || null);
          });
        } else {
          showToast?.(result.message || 'Reject failed.', 'error');
          throw new Error(result.message || 'Reject failed.');
        }
      },
    });
  };

  const confirmCollection = async (paymentId) => {
    setBusyKey(`collection-confirm-${paymentId}`);
    const result = await patchCollectionReview(paymentId, { action: 'confirm' });
    setBusyKey(null);
    if (result.success) {
      showToast?.(result.message || 'Collection confirmed.', 'success');
      reload();
    } else showToast?.(result.message || 'Confirm failed.', 'error');
  };

  const rejectCollection = (paymentId) => {
    openReasonDialog({
      key: `collection-reject-${paymentId}`,
      title: 'Reject collection',
      description: 'The customer balance will remain unchanged.',
      confirmLabel: 'Reject Collection',
      onSubmit: async (reason) => {
        const result = await patchCollectionReview(paymentId, {
          action: 'reject',
          review_note: reason,
        });
        if (result.success) {
          showToast?.(result.message || 'Collection rejected.', 'success');
          reload();
        } else {
          showToast?.(result.message || 'Reject failed.', 'error');
          throw new Error(result.message || 'Reject failed.');
        }
      },
    });
  };

  const approveCustomerChange = async (requestId) => {
    setBusyKey(`customer-change-approve-${requestId}`);
    const result = await patchCustomerChangeRequest(requestId, { status: 'Approved' });
    setBusyKey(null);
    if (result.success) {
      showToast?.(result.message || 'Customer change approved.', 'success');
      reload();
    } else showToast?.(result.message || 'Approve failed.', 'error');
  };

  const rejectCustomerChange = (requestId) => {
    openReasonDialog({
      key: `customer-change-reject-${requestId}`,
      title: 'Reject customer change',
      description: 'The original customer record will remain unchanged.',
      confirmLabel: 'Reject Change',
      onSubmit: async (reason) => {
        const result = await patchCustomerChangeRequest(requestId, {
          status: 'Rejected',
          decision_remarks: reason,
        });
        if (result.success) {
          showToast?.(result.message || 'Customer change rejected.', 'success');
          reload();
        } else {
          showToast?.(result.message || 'Reject failed.', 'error');
          throw new Error(result.message || 'Reject failed.');
        }
      },
    });
  };

  const identityHoldLabel = (customer) => {
    const profile = customer?.registration_profile_json || {};
    if (
      String(profile.hold_reason || '') === 'territory_exception'
      || Boolean(profile.territory_outside_review)
      || Boolean(customer?.territory_override_note)
    ) {
      return 'Territory exception';
    }
    return 'Identity review';
  };

  const approveIdentityReview = async (customer) => {
    const customerId = customer.customer_id;
    setBusyKey(`identity-approve-${customerId}`);
    const result = await decideCustomerIdentityReview(customerId, {
      decision: 'approve',
      note: null,
    });
    setBusyKey(null);
    if (result.success) {
      showToast?.(result.message || 'Customer activated.', 'success');
      reload();
    } else {
      showToast?.(result.message || 'Approve failed.', 'error');
    }
  };

  const rejectIdentityReview = (customer) => {
    const customerId = customer.customer_id;
    openReasonDialog({
      key: `identity-reject-${customerId}`,
      title: 'Reject registration',
      description: 'The registration will be marked Rejected (declined). The Sales Agent can fix address/territory and resubmit the same customer — a new account should not be created.',
      confirmLabel: 'Reject registration',
      onSubmit: async (reason) => {
        const result = await decideCustomerIdentityReview(customerId, {
          decision: 'reject',
          note: reason,
        });
        if (result.success) {
          showToast?.(result.message || 'Registration rejected.', 'success');
          reload();
        } else {
          showToast?.(result.message || 'Reject failed.', 'error');
          throw new Error(result.message || 'Reject failed.');
        }
      },
    });
  };

  const suggestTerritoryFromOptions = (transfer, options = []) => {
    if (!transfer || !options.length) return null;
    if (transfer.proposed_territory_id) {
      const exact = options.find((t) => Number(t.territory_id) === Number(transfer.proposed_territory_id));
      if (exact) return exact.territory_id;
    }
    const barangay = String(transfer.address_barangay || '').trim().toLowerCase();
    const city = String(transfer.address_city || '').trim().toLowerCase();
    const fullAddr = [transfer.address_street, transfer.address_barangay, transfer.address_city, transfer.address_province, transfer.address]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    const byBarangay = barangay && options.find((t) => (
      String(t.barangay_name || '').trim().toLowerCase() === barangay
      || String(t.territory_name || '').trim().toLowerCase().includes(barangay)
    ));
    if (byBarangay) return byBarangay.territory_id;
    const byAddress = fullAddr && options.find((t) => {
      const b = String(t.barangay_name || '').trim().toLowerCase();
      const n = String(t.territory_name || '').trim().toLowerCase();
      return (b && fullAddr.includes(b)) || (n && fullAddr.includes(n));
    });
    if (byAddress) return byAddress.territory_id;
    const byCity = city && options.find((t) => String(t.municipality_name || '').trim().toLowerCase() === city);
    return byCity ? byCity.territory_id : null;
  };

  const loadTerritoriesForTransfer = async (transferId, transferObj = null) => {
    const res = await fetchBranchTransferTargetTerritories(transferId);
    const rows = res.success ? (res.data || []) : [];
    setTargetTerritoryOptionsByTransfer((prev) => ({ ...prev, [transferId]: rows }));
    const target = transferObj || (branchTransferList || []).find((bt) => Number(bt.transfer_id) === Number(transferId));
    if (target && rows.length) {
      const suggestedId = suggestTerritoryFromOptions(target, rows);
      if (suggestedId) {
        setTransferDrafts((prev) => {
          const current = prev[transferId] || {};
          if (current.target_territory_id || target.target_territory_id) return prev;
          return {
            ...prev,
            [transferId]: {
              ...current,
              target_territory_id: String(suggestedId),
            },
          };
        });
      }
    }
  };

  const loadReceivingStaffOptions = async () => {
    if (staffOptionsLoaded || isOm) return;
    const res = await getBranchStaff();
    if (res.success) {
      setReceivingSalesAgents(
        (res.data?.salesAgents || []).filter((u) => String(u.status || 'Active') === 'Active')
      );
      setReceivingCollectors(
        (res.data?.collectors || []).filter((u) => String(u.status || 'Active') === 'Active')
      );
    } else {
      setReceivingSalesAgents([]);
      setReceivingCollectors([]);
    }
    setStaffOptionsLoaded(true);
  };

  const closeProfileDrawer = () => {
    if (busyKey) return;
    setProfileDrawer({
      open: false,
      loading: false,
      profile: null,
      limited: false,
      title: undefined,
      actions: [],
      transfer: null,
    });
  };

  const submitReceivingTransfer = (transfer) => {
    const draft = transferDrafts[transfer.transfer_id] || {};
    const territoryId = Number(
      draft.target_territory_id
      || transfer.target_territory_id
      || transfer.proposed_territory_id
    );
    const salesAgentId = Number(
      draft.assigned_sales_agent_id
      || transfer.proposed_assigned_sales_agent_id
      || transfer.requested_by
    );
    const collectorId = Number(
      draft.account_manager_id
      || transfer.proposed_account_manager_id
    );
    if (!territoryId) {
      showToast?.('Select or confirm a receiving territory.', 'error');
      return;
    }
    if (!salesAgentId) {
      showToast?.('Select the receiving Sales Agent.', 'error');
      return;
    }
    if (!collectorId) {
      showToast?.('Select the receiving Collector.', 'error');
      return;
    }
    const territoryOptions = targetTerritoryOptionsByTransfer[transfer.transfer_id] || [];
    const territoryName = territoryOptions.find((t) => Number(t.territory_id) === territoryId)?.territory_name
      || transfer.target_territory_name
      || transfer.proposed_territory_name
      || `#${territoryId}`;
    const saName = staffDisplayName(
      receivingSalesAgents.find((u) => Number(u.id) === salesAgentId)
    ) || transfer.proposed_sales_agent_name || transfer.requester_name || `#${salesAgentId}`;
    const collectorName = staffDisplayName(
      receivingCollectors.find((u) => Number(u.id) === collectorId)
    ) || transfer.proposed_account_manager_name || `#${collectorId}`;
    const customerName = customerDisplayName(transfer);
    setConfirmDialog({
      key: `xfer-recv-confirm-${transfer.transfer_id}`,
      title: 'Confirm territory and staffing?',
      description: 'This validates location for your branch, assigns receiving SA + Collector, and sends the request to Source BM for ownership release.',
      confirmLabel: 'Confirm Territory & Staffing',
      route: {
        fromBranch: transfer.source_branch_name || transfer.branch_name || '—',
        fromLabel: 'From / Source',
        toBranch: transfer.receiving_branch_name || transfer.target_branch_name || '—',
        toLabel: 'Receiving Branch',
      },
      columns: {
        left: [
          { label: 'Customer', value: customerName, badge: profileInitials(customerName) },
          { label: 'Customer ID', value: formatCustomerDisplayId(transfer) },
          { label: 'Transfer ref', value: transfer.transfer_ref || `CBT-${transfer.transfer_id}` },
          { label: 'Territory', value: territoryName },
        ],
        right: [
          { label: 'Sales Agent', value: saName },
          { label: 'Collector', value: collectorName },
          { label: 'Location', value: transferLocationLabel(transfer) },
        ],
      },
      onConfirm: async () => {
        setBusyKey(`xfer-recv-${transfer.transfer_id}`);
        const result = await receivingSubmitBranchTransfer(transfer.transfer_id, {
          decision: 'confirm',
          target_territory_id: territoryId,
          assigned_sales_agent_id: salesAgentId,
          account_manager_id: collectorId,
          note: draft.note || null,
        });
        setBusyKey(null);
        if (result.success) {
          showToast?.(result.message || 'Territory and staffing confirmed.', 'success');
          setConfirmDialog(null);
          closeProfileDrawer();
          reload();
        } else {
          showToast?.(result.message || 'Submit failed.', 'error');
          throw new Error(result.message || 'Submit failed.');
        }
      },
    });
  };

  const returnReceivingTransfer = (transfer) => {
    openReasonDialog({
      key: `xfer-recv-return-${transfer.transfer_id}`,
      title: 'Return location to Sales Agent',
      description: 'Ask the SA to correct the customer\'s current address or landmark. Source BM will not see this until location is re-confirmed.',
      confirmLabel: 'Return to SA',
      onSubmit: async (reason) => {
        const result = await receivingSubmitBranchTransfer(transfer.transfer_id, {
          decision: 'return',
          note: reason,
        });
        if (result.success) {
          showToast?.(result.message || 'Returned to SA.', 'success');
          closeProfileDrawer();
          reload();
        } else {
          showToast?.(result.message || 'Failed.', 'error');
          throw new Error(result.message || 'Failed.');
        }
      },
    });
  };

  const openReceivingTransferReview = (transfer) => {
    loadTerritoriesForTransfer(transfer.transfer_id);
    loadReceivingStaffOptions();
    setProfileDrawer({
      open: true,
      loading: false,
      limited: true,
      title: 'Review incoming transfer',
      transfer,
      profile: limitedReceivingTransferProfile(transfer),
      actions: [
        {
          key: 'confirm-territory',
          label: 'Confirm Territory & Staffing',
          onClick: () => submitReceivingTransfer(transfer),
        },
      ],
    });
  };

  const submitSourceTransfer = (transfer) => {
    const receivingBranch = transfer.receiving_branch_name
      || transfer.target_branch_name
      || 'receiving branch';
    const customerName = customerDisplayName(transfer);
    setConfirmDialog({
      key: `xfer-source-release-${transfer.transfer_id}`,
      title: 'Release ownership?',
      description: `Confirm releasing this customer to ${receivingBranch}. Ownership moves to Operating Manager for final approval.`,
      confirmLabel: 'Release Ownership',
      route: {
        fromBranch: transfer.source_branch_name || transfer.branch_name || '—',
        fromLabel: 'From / Source',
        toBranch: receivingBranch,
        toLabel: 'Receiving Branch',
      },
      columns: {
        left: [
          { label: 'Customer', value: customerName, badge: profileInitials(customerName) },
          { label: 'Customer ID', value: formatCustomerDisplayId(transfer) },
        ],
        right: [
          { label: 'Transfer ref', value: transfer.transfer_ref || `CBT-${transfer.transfer_id}` },
          { label: 'Territory', value: transfer.target_territory_name || transfer.proposed_territory_name || '—' },
        ],
      },
      onConfirm: async () => {
        setBusyKey(`xfer-source-${transfer.transfer_id}`);
        const result = await sourceSubmitBranchTransfer(transfer.transfer_id, {
          decision: 'release',
          note: transferDrafts[transfer.transfer_id]?.note || null,
        });
        setBusyKey(null);
        if (result.success) {
          showToast?.(result.message || 'Ownership released to OM.', 'success');
          setConfirmDialog(null);
          closeProfileDrawer();
          reload();
        } else {
          showToast?.(result.message || 'Submit failed.', 'error');
          throw new Error(result.message || 'Submit failed.');
        }
      },
    });
  };

  const decideSourceTransfer = (transfer) => {
    // Location returns are Receiving-BM only; Source BM may release or hard-reject.
    openReasonDialog({
      key: `xfer-source-reject-${transfer.transfer_id}`,
      title: 'Reject ownership release',
      description: 'Customer remains in the source branch. This permanently stops the transfer.',
      confirmLabel: 'Reject Transfer',
      presets: [
        'Customer has unsettled overdue balance or active installment plan',
        'Customer still operates or resides within the source branch territory',
        'Open field collection or credit dispute in progress',
        'Pending account verification or unresolved documentation',
      ],
      onSubmit: async (reason) => {
        const result = await sourceSubmitBranchTransfer(transfer.transfer_id, {
          decision: 'reject',
          note: reason,
        });
        if (result.success) {
          showToast?.(result.message || 'Updated.', 'success');
          closeProfileDrawer();
          reload();
        } else {
          showToast?.(result.message || 'Failed.', 'error');
          throw new Error(result.message || 'Failed.');
        }
      },
    });
  };

  const decideOmTransfer = (transfer, decision = 'reject') => {
    if (decision === 'approve') {
      const customerName = customerDisplayName(transfer);
      setConfirmDialog({
        key: `xfer-om-approve-${transfer.transfer_id}`,
        title: 'Approve branch transfer?',
        description: 'This moves the customer into the receiving branch, applies territory, address, receiving Sales Agent and Collector, and preserves outstanding balances on the same customer ID.',
        confirmLabel: 'Approve Transfer',
        route: {
          fromBranch: transfer.source_branch_name || transfer.branch_name || '—',
          fromLabel: 'From / Source',
          toBranch: transfer.receiving_branch_name || transfer.target_branch_name || '—',
          toLabel: 'Receiving Branch',
        },
        columns: {
          left: [
            { label: 'Customer', value: customerName, badge: profileInitials(customerName) },
            { label: 'Customer ID', value: formatCustomerDisplayId(transfer) },
            { label: 'Transfer ref', value: transfer.transfer_ref || `CBT-${transfer.transfer_id}` },
            { label: 'Territory', value: transfer.target_territory_name || transfer.proposed_territory_name || '—' },
          ],
          right: [
            { label: 'Sales Agent', value: transfer.proposed_sales_agent_name || '—' },
            { label: 'Collector', value: transfer.proposed_account_manager_name || '—' },
            { label: 'Location', value: transferLocationLabel(transfer) },
          ],
        },
        onConfirm: async () => {
          setBusyKey(`xfer-om-${transfer.transfer_id}`);
          const result = await omDecideBranchTransfer(transfer.transfer_id, { decision: 'approve' });
          setBusyKey(null);
          if (result.success) {
            showToast?.(
              omDecisionRecordedMessage('Approved branch transfer', {
                ref: transferRefLabel(transfer),
              }),
              'success',
            );
            setConfirmDialog(null);
            closeProfileDrawer();
            reload();
          } else {
            showToast?.(result.message || 'Approve failed.', 'error');
            throw new Error(result.message || 'Approve failed.');
          }
        },
      });
      return;
    }
    openReasonDialog({
      key: `xfer-om-reject-${transfer.transfer_id}`,
      title: 'Reject branch transfer',
      description: 'Customer remains in the source branch. Location returns stay with Receiving BM; OM reject ends the transfer.',
      confirmLabel: 'Reject Transfer',
      presets: [
        'Receiving branch does not cover the customer\'s confirmed territory',
        'Receiving branch staffing or territory assignment is incomplete',
        'Transfer does not meet cross-branch policy requirements',
        'Conflicting or insufficient transfer justification',
      ],
      onSubmit: async (reason) => {
        const result = await omDecideBranchTransfer(transfer.transfer_id, {
          decision: 'reject',
          note: reason,
        });
        if (result.success) {
          showToast?.(
            omDecisionRecordedMessage('Rejected branch transfer', {
              ref: transferRefLabel(transfer),
            }),
            'success',
          );
          closeProfileDrawer();
          reload();
        } else {
          showToast?.(result.message || 'Failed.', 'error');
          throw new Error(result.message || 'Failed.');
        }
      },
    });
  };

  const openOmTransferReview = async (transfer) => {
    setProfileDrawer({
      open: true,
      loading: true,
      limited: false,
      title: 'Review branch transfer',
      transfer,
      profile: omTransferReviewProfile(transfer),
      actions: [
        {
          key: 'approve',
          label: 'Approve Transfer',
          onClick: () => decideOmTransfer(transfer, 'approve'),
        },
        {
          key: 'reject',
          label: 'Reject',
          variant: 'ghost',
          onClick: () => decideOmTransfer(transfer, 'reject'),
        },
      ],
    });
    const res = await fetchCustomerById(transfer.customer_id);
    const customer = res.success ? (res.data || null) : null;
    setProfileDrawer((prev) => {
      if (!prev.open || Number(prev.transfer?.transfer_id) !== Number(transfer.transfer_id)) return prev;
      return {
        ...prev,
        loading: false,
        profile: omTransferReviewProfile(transfer, customer),
      };
    });
  };

  const focusCustomerId = (() => {
    try {
      return Number(new URLSearchParams(window.location.search).get('customerId')) || null;
    } catch {
      return null;
    }
  })();

  if (
    loading
    && !collectionList.length
    && !invoiceList.length
    && !transferList.length
    && !restockList.length
    && !stockCountList.length
  ) {
    return <LoadingState message={t('approval.loading')} />;
  }

  return (
    <div className={`page${isOm ? ' om-approval-page' : ''}`}>
      {isOm ? (
        <section className="panel content-panel om-approval-header" style={{ marginBottom: 12 }}>
          <div className="list-section-header" style={{ marginBottom: 10 }}>
            <h3 style={{ margin: 0 }}>Request approval</h3>
            <p className="list-section-subtitle" style={{ margin: '4px 0 0' }}>
              Pending requests from branches and staff. Review details, then Approve or Reject. Each decision stores status with date and time.
            </p>
          </div>
          <div
            className="segmented-control om-approval-branch-tabs"
            role="tablist"
            aria-label="Branch filter"
          >
            {branchOptions.map((branch) => (
              <button
                key={branch.id}
                type="button"
                role="tab"
                aria-selected={String(branchFilter) === String(branch.id)}
                className={String(branchFilter) === String(branch.id) ? 'segment active' : 'segment'}
                onClick={() => setBranchFilter(String(branch.id))}
              >
                {branch.name}
              </button>
            ))}
          </div>
          {omKpis ? (
            <div className="om-approval-kpi-strip" aria-label="Approval queue summary">
              <div className="om-approval-kpi">
                <span>Pending requests</span>
                <strong>{omKpis.pending}</strong>
              </div>
              <div className="om-approval-kpi">
                <span>Escalated CI value</span>
                <strong>{formatCurrency(omKpis.escalatedValue)}</strong>
              </div>
              <div className="om-approval-kpi">
                <span>Inventory / restocks</span>
                <strong>{omKpis.pendingStock}</strong>
              </div>
              <div className="om-approval-kpi">
                <span>Oldest waiting</span>
                <strong>{omKpis.oldestLabel}</strong>
              </div>
            </div>
          ) : null}
        </section>
      ) : null}

      <div className={`segmented-control${isOm ? ' om-approval-tabs' : ''}`}>
        {tabs.map((item) => (
          <button
            key={item.key}
            className={tab === item.key ? 'segment active' : 'segment'}
            type="button"
            onClick={() => setTab(item.key)}
          >
            {item.label}
          </button>
        ))}
      </div>

      {isOm ? (
        <p className="list-section-subtitle om-approval-rule" style={{ margin: '8px 2px 0' }}>
          {omApprovalRuleCopy(tab, ciCeiling)}
        </p>
      ) : null}

      {isOm && tab === 'ci' ? (
        <section className="panel content-panel relative overflow-hidden">
          <div className="list-section-header">
            <h3>Escalated Credit (CI)</h3>
            <p className="list-section-subtitle">
              Applications above the Branch Manager ceiling (₱{Number(ciCeiling).toLocaleString('en-PH')}). Routine CI stays with Branch Managers; history remains on Customer Records.
              {' '}
              <button
                type="button"
                className="button ghost"
                style={{ padding: '0 4px', minHeight: 0, verticalAlign: 'baseline' }}
                onClick={() => navigate('/operating-manager/operations/settings?tab=credit')}
              >
                Adjust ceiling in Org Policies →
              </button>
            </p>
          </div>
          {omCiRows.length ? (
            <>
              <div className="corvex-table-wrapper">
                <table className="corvex-table">
                  <thead>
                    <tr>
                      <th>Reference</th>
                      <th>Branch</th>
                      <th>Requested By</th>
                      <th>Summary / Amount</th>
                      <th>Reason</th>
                      <th>Submitted</th>
                      <th>Status</th>
                      <th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {paginationCi.paginatedData.map((row) => (
                      <tr key={row.id || row.ci_id}>
                        <td><strong>CI-{row.id || row.ci_id}</strong></td>
                        <td>{row.branchName || '—'}</td>
                        <td>{row.submittedBy || '—'}</td>
                        <td>
                          <div>{row.customerName || 'Customer'}</div>
                          <div className="muted" style={{ fontSize: '0.8rem' }}>
                            {formatCurrency(row.requestedLimit || 0)} requested
                          </div>
                        </td>
                        <td>
                          {row.purpose || row.notes || `Requested limit exceeds BM ceiling (₱${Number(ciCeiling).toLocaleString('en-PH')})`}
                        </td>
                        <td>
                          {formatDisplayDateTime(row.submissionDate)}
                          {waitingLabel(row.submissionDate) ? (
                            <div className="muted" style={{ fontSize: '0.75rem' }}>
                              {waitingLabel(row.submissionDate)}
                            </div>
                          ) : null}
                          <ApprovalDeadline deadline={deadlineFor('credit', row.id)} />
                        </td>
                        <td><StatusBadge status={row.status || row.displayStatus || 'Pending'} /></td>
                        <td className="table-actions" onClick={(e) => e.stopPropagation()}>
                          <RowActionMenu
                            label={`Actions for CI-${row.id || row.ci_id}`}
                            items={[
                              {
                                key: 'inspect',
                                label: 'Review details',
                                onSelect: () => navigate(`${opsBase}/ci-approvals/${row.id || row.ci_id}`),
                              },
                              row.status === 'Pending' && {
                                key: 'approve',
                                label: 'Approve',
                                disabled: Boolean(busyKey),
                                onSelect: async () => {
                                  const limit = Number(row.requestedLimit);
                                  if (!Number.isFinite(limit) || limit <= 0) {
                                    showToast?.('Requested limit is missing.', 'error');
                                    return;
                                  }
                                  setBusyKey(`ci-check-${row.id}`);
                                  const verification = await fetchCiConsolidatedVerification(row.id);
                                  setBusyKey(null);
                                  if (!verification.success) {
                                    showToast?.(verification.message || 'Could not check linked obligations.', 'error');
                                    return;
                                  }
                                  const dueDay = row.requestedPaymentDueDay
                                    ?? row.livePaymentDueDay
                                    ?? row.approvedPaymentDueDay
                                    ?? '';
                                  setCiApproval({
                                    dueDay: String(dueDay),
                                    needsAck: Boolean(verification.data?.summary?.requires_acknowledgment),
                                    ack: false,
                                  });
                                  setConfirmDialog({
                                    ciApproval: true,
                                    title: 'Approve escalated credit',
                                    description: 'Review the request details before approving.',
                                    confirmLabel: 'Approve',
                                    details: [
                                      { label: 'Reference', value: `CI-${row.id || row.ci_id}` },
                                      { label: 'Customer', value: row.customerName || '—' },
                                      { label: 'Branch', value: row.branchName || '—' },
                                      { label: 'Requested by', value: row.submittedBy || '—' },
                                      { label: 'Submitted', value: formatDisplayDateTime(row.submissionDate) },
                                      { label: 'Requested limit', value: formatCurrency(limit) },
                                      {
                                        label: 'Reason',
                                        value: row.purpose || row.notes || `Exceeds BM ceiling (₱${Number(ciCeiling).toLocaleString('en-PH')})`,
                                        fullWidth: true,
                                      },
                                      { label: 'Status', value: row.status || row.displayStatus || 'Pending' },
                                    ],
                                    onConfirm: () => approveEscalatedCi(row.id || row.ciId || row.ci_id, limit),
                                  });
                                },
                              },
                              row.status === 'Pending' && {
                                key: 'reject',
                                label: 'Reject',
                                disabled: Boolean(busyKey),
                                onSelect: () => rejectEscalatedCi(row.id || row.ci_id),
                              },
                            ]}
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <Pagination {...paginationCi} />
            </>
          ) : (
            <EmptyState
              icon="approvals"
              title={omApprovalEmptyCopy('ci').title}
              description={omApprovalEmptyCopy('ci').description}
            />
          )}
        </section>
      ) : null}

      {isOm && tab === 'ci' ? (
        <section className="panel content-panel relative overflow-hidden">
          <div className="list-section-header">
            <h3>Waiting on Branch Managers</h3>
            <p className="list-section-subtitle">
              Open applications at or below ₱{Number(ciCeiling).toLocaleString('en-PH')} stay with the Branch Manager of the branch. This list is read-only.
            </p>
          </div>
          {omBmQueueCiRows.length ? (
            <>
              <div className="corvex-table-wrapper">
                <table className="corvex-table">
                  <thead>
                    <tr>
                      <th>Reference</th>
                      <th>Branch</th>
                      <th>Requested By</th>
                      <th>Summary / Amount</th>
                      <th>Submitted</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {paginationBmQueueCi.paginatedData.map((row) => (
                      <tr key={row.id || row.ci_id}>
                        <td><strong>CI-{row.id || row.ci_id}</strong></td>
                        <td>{row.branchName || '—'}</td>
                        <td>{row.submittedBy || '—'}</td>
                        <td>
                          <div>{row.customerName || 'Customer'}</div>
                          <div className="muted" style={{ fontSize: '0.8rem' }}>
                            {formatCurrency(row.requestedLimit || 0)} requested
                          </div>
                        </td>
                        <td>
                          {formatDisplayDateTime(row.submissionDate)}
                          {waitingLabel(row.submissionDate) ? (
                            <div className="muted" style={{ fontSize: '0.75rem' }}>
                              {waitingLabel(row.submissionDate)}
                            </div>
                          ) : null}
                        </td>
                        <td><StatusBadge status={row.status || row.displayStatus || 'Pending'} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <Pagination {...paginationBmQueueCi} />
            </>
          ) : (
            <EmptyState
              compact
              icon="approvals"
              title="No applications waiting on Branch Managers"
              description="Open credit applications for this branch that are at or below the ceiling appear here."
            />
          )}
        </section>
      ) : null}

      {!isOm && tab === 'collections' ? (
        <section className="panel content-panel relative overflow-hidden">
          <div className="list-section-header">
            <h3>{t('approval.section.collections.title')}</h3>
            <p className="list-section-subtitle">
              {t('approval.section.collections.subtitle')}
            </p>
          </div>
          {collectionList.length ? (
            <>
              <div className="corvex-table-wrapper">
                <table className="corvex-table">
                  <thead>
                    <tr>
                      <th>Receipt</th>
                      <th>Customer</th>
                      <th>Collector</th>
                      <th>Method</th>
                      <th>Reference</th>
                      <th>Amount</th>
                      <th>Submitted</th>
                      <th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {paginationCollections.paginatedData.map((payment) => (
                      <tr
                        key={payment.collectionpayment_id}
                        data-record-key={recordKey('collection', payment.collectionpayment_id)}
                        data-highlight-alt={payment.receipt_number || undefined}
                      >
                        <td><strong>{payment.receipt_number}</strong></td>
                        <td>{payment.customer_name}</td>
                        <td>{payment.collector_name}</td>
                        <td>{payment.payment_method || '—'}</td>
                        <td>{payment.reference_number || '—'}</td>
                        <td style={{ fontWeight: 600 }}>{formatCurrency(Number(payment.amount))}</td>
                        <td>
                          {formatDisplayDateTime(payment.payment_date || payment.created_at)}
                          {waitingLabel(payment.payment_date || payment.created_at) ? (
                            <div className="muted" style={{ fontSize: '0.75rem' }}>
                              {waitingLabel(payment.payment_date || payment.created_at)}
                            </div>
                          ) : null}
                        </td>
                        <td className="table-actions" onClick={(e) => e.stopPropagation()}>
                          <RowActionMenu
                            label={`Actions for collection ${payment.receipt_number || payment.collectionpayment_id}`}
                            items={[
                              {
                                key: 'view',
                                label: 'View',
                                disabled: Boolean(busyKey),
                                onSelect: () => setQueueSummary({
                                  title: `Collection ${payment.receipt_number || ''}`.trim(),
                                  rows: [
                                    { label: 'Receipt', value: payment.receipt_number || '—' },
                                    { label: 'Customer', value: payment.customer_name || '—' },
                                    { label: 'Collector', value: payment.collector_name || '—' },
                                    { label: 'Method', value: payment.payment_method || '—' },
                                    { label: 'Reference', value: payment.reference_number || '—' },
                                    { label: 'Amount', value: formatCurrency(Number(payment.amount)) },
                                    { label: 'Submitted', value: formatDisplayDateTime(payment.payment_date || payment.created_at) },
                                  ],
                                }),
                              },
                              {
                                key: 'confirm',
                                label: t('action.confirm'),
                                disabled: Boolean(busyKey),
                                onSelect: () => confirmCollection(payment.collectionpayment_id),
                              },
                              {
                                key: 'reject',
                                label: t('action.reject'),
                                disabled: Boolean(busyKey),
                                onSelect: () => rejectCollection(payment.collectionpayment_id),
                              },
                            ]}
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <Pagination {...paginationCollections} />
            </>
          ) : (
            <EmptyState
              icon="payments"
              title={t('approval.empty.title')}
              description={t('approval.empty.collections')}
            />
          )}
        </section>
      ) : null}

      {!isOm && tab === 'invoices' ? (
        <section className="panel content-panel relative overflow-hidden">
          <div className="list-section-header">
            <h3>{t('approval.section.invoices.title')}</h3>
            <p className="list-section-subtitle">
              {t('approval.section.invoices.subtitle')}
            </p>
          </div>
          {loading && !invoiceList.length ? (
            <LoadingState message="Loading sales invoices…" />
          ) : invoiceList.length ? (
            <>
              <div className="corvex-table-wrapper">
                <table className="corvex-table">
                  <thead>
                    <tr>
                      <th>Invoice</th>
                      <th>Customer</th>
                      <th>Sales Agent</th>
                      <th className="is-money">Amount</th>
                      <th>Terms</th>
                      <th>Submitted</th>
                      <th aria-label="Row actions" />
                    </tr>
                  </thead>
                  <tbody>
                    {paginationInvoices.paginatedData.map((inv) => {
                      const amount = invoiceAmountDisplay(inv);
                      const submittedAt = inv.created_at || inv.invoices_date;
                      return (
                        <tr
                          key={inv.sales_invoices_id}
                          className="clickable-row"
                          data-record-key={recordKey('invoice', inv.sales_invoices_id || inv.invoice_number)}
                          data-highlight-alt={inv.invoice_number || undefined}
                          onClick={() => setInvoiceReview({
                            open: true,
                            id: inv.sales_invoices_id,
                            seed: inv,
                          })}
                        >
                        <td><strong>{inv.invoice_number}</strong></td>
                          <td>
                            {inv.customer_name}
                            {inv.customer_code ? (
                              <span className="muted" style={{ display: 'block', fontSize: '0.8rem' }}>
                                {inv.customer_code}
                              </span>
                            ) : null}
                        </td>
                        <td>
                            <span className="received-by-cell">
                              <span>{inv.sales_agent_name}</span>
                              <span className="role-inline-badge">Sales Agent</span>
                            </span>
                          </td>
                          <td className="is-money tabular-nums">
                            <strong>{formatCurrency(amount.finalAmt)}</strong>
                            {amount.discounted ? (
                              <span className="muted" style={{ display: 'block', fontSize: '0.75rem' }}>
                                was {formatCurrency(amount.original)}
                              </span>
                            ) : null}
                          </td>
                          <td>{invoiceTermsLabel(inv)}</td>
                          <td>
                            {formatDisplayDateTime(submittedAt)}
                            {waitingLabel(submittedAt) ? (
                              <div className={waitingToneClass(submittedAt)} style={{ fontSize: '0.75rem' }}>
                                {waitingLabel(submittedAt)}
                            </div>
                          ) : null}
                        </td>
                          <td className="table-actions" onClick={(e) => e.stopPropagation()}>
                            <RowActionMenu
                              label="Row actions"
                              items={[
                                {
                                  key: 'view',
                                  label: 'View details',
                                  disabled: Boolean(busyKey),
                                  onSelect: () => setInvoiceReview({
                                    open: true,
                                    id: inv.sales_invoices_id,
                                    seed: inv,
                                  }),
                                },
                                {
                                  key: 'ack',
                                  label: t('action.acknowledge'),
                                  disabled: Boolean(busyKey),
                                  onSelect: () => confirmInvoice(inv.sales_invoices_id),
                                },
                                {
                                  key: 'reject',
                                  label: t('action.reject'),
                                  disabled: Boolean(busyKey),
                                  onSelect: () => rejectInvoice(inv.sales_invoices_id),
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
              <Pagination {...paginationInvoices} />
            </>
          ) : (
            <EmptyState
              icon="receipts"
              title={t('approval.empty.title')}
              description={t('approval.empty.invoices')}
            />
          )}
        </section>
      ) : null}

      {tab === 'transfers' ? (
        <section className="panel content-panel relative overflow-hidden">
          <div className="list-section-header">
            <h3>{t('approval.section.transfers.title')}</h3>
            <p className="list-section-subtitle">
              {isOm
                ? 'Inter-branch and central warehouse transfers awaiting organization approval.'
                : t('approval.section.transfers.subtitle')}
            </p>
          </div>
          {(isOm ? omTransferRows : transferList).length ? (
            <>
              <div className="corvex-table-wrapper">
                <table className="corvex-table">
                  <thead>
                    <tr>
                      {isOm ? (
                        <>
                          <th>Reference</th>
                          <th>Branch</th>
                          <th>Requested By</th>
                          <th>Summary / Amount</th>
                          <th>Delivery</th>
                          <th>Transport</th>
                          <th>Submitted</th>
                          <th>Status</th>
                          <th>Actions</th>
                        </>
                      ) : (
                        <>
                          <th>Ref</th>
                          <th>From</th>
                          <th>To</th>
                          <th>Requested By</th>
                          <th>Lines</th>
                          <th>Delivery</th>
                          <th>Transport</th>
                          <th>Submitted</th>
                          <th>Status</th>
                          <th>Actions</th>
                        </>
                      )}
                    </tr>
                  </thead>
                  <tbody>
                    {paginationTransfers.paginatedData.map((transferRow) => (
                      <tr
                        key={transferRow.id}
                        data-record-key={recordKey('transfer', transferRow.id || transferRow.transfer_id)}
                        data-highlight-alt={transferRow.ref || transferRow.transfer_ref || undefined}
                      >
                        {isOm ? (
                          <>
                            <td><strong>{transferRow.ref || transferRow.id}</strong></td>
                            <td>
                              {String(transferRow.from || '').replace(' Branch', '')}
                              {' → '}
                              {String(transferRow.to || '').replace(' Branch', '')}
                            </td>
                            <td>{transferRow.requestedBy || '—'}</td>
                            <td>
                              <div>{transferRow.lineCount || 1} line{(transferRow.lineCount || 1) === 1 ? '' : 's'}</div>
                              <div className="muted" style={{ fontSize: '0.8rem' }}>{transferRow.qty} units</div>
                            </td>
                            <td>
                              <div>{formatDisplayDate(transferRow.confirmedDeliveryDate || transferRow.requestedDeliveryDate) || '—'}</div>
                              <div style={{ marginTop: 2 }}>
                                <StatusBadge status={transferRow.deliveryStatus || 'Pending'} />
                              </div>
                            </td>
                            <td style={{ fontSize: '0.85rem' }}>
                              {transferRow.transportAvailable === false
                                ? 'Unavailable'
                                : (transferRow.vehicleLabel || 'Pending')}
                            </td>
                            <td>
                              {formatDisplayDateTime(transferRow.date)}
                              {waitingLabel(transferRow.date) ? (
                                <div className="muted" style={{ fontSize: '0.75rem' }}>
                                  {waitingLabel(transferRow.date)}
                                </div>
                              ) : null}
                              <ApprovalDeadline deadline={deadlineFor('transfer', transferRow.id)} />
                            </td>
                            <td><StatusBadge status={transferRow.status || 'Pending Approval'} /></td>
                            <td className="table-actions" onClick={(e) => e.stopPropagation()}>
                              <RowActionMenu
                                label={`Actions for transfer ${transferRow.ref || transferRow.id}`}
                                items={[
                                  {
                                    key: 'inspect',
                                    label: 'Review details',
                                    disabled: Boolean(busyKey),
                                    onSelect: () => openTransferDetail(transferRow.id),
                                  },
                                  {
                                    key: 'approve',
                                    label: 'Approve',
                                    disabled: Boolean(busyKey),
                                    onSelect: () => confirmOmApproveTransfer(transferRow),
                                  },
                                  {
                                    key: 'reject',
                                    label: 'Reject',
                                    disabled: Boolean(busyKey),
                                    onSelect: () => rejectTransfer(transferRow.id),
                                  },
                                ]}
                              />
                            </td>
                          </>
                        ) : (
                          <>
                            <td><strong>{transferRow.ref || transferRow.id}</strong></td>
                            <td>{String(transferRow.from || '').replace(' Branch', '')}</td>
                            <td>{String(transferRow.to || '').replace(' Branch', '')}</td>
                            <td>{transferRow.requestedBy}</td>
                            <td>{transferRow.lineCount || 1}</td>
                            <td>
                              <div>{formatDisplayDate(transferRow.confirmedDeliveryDate || transferRow.requestedDeliveryDate) || '—'}</div>
                              <div style={{ marginTop: 2 }}>
                                <StatusBadge status={transferRow.deliveryStatus || 'Pending'} />
                              </div>
                            </td>
                            <td style={{ fontSize: '0.85rem' }}>
                              {transferRow.transportAvailable === false
                                ? 'Unavailable'
                                : (transferRow.vehicleLabel || 'Pending')}
                            </td>
                            <td>
                              {formatDisplayDate(transferRow.date)}
                              {waitingLabel(transferRow.date) ? (
                                <div className="muted" style={{ fontSize: '0.75rem' }}>{waitingLabel(transferRow.date)}</div>
                              ) : null}
                            </td>
                            <td><StatusBadge status={transferRow.status} /></td>
                            <td className="table-actions" onClick={(e) => e.stopPropagation()}>
                              <RowActionMenu
                                label={`Actions for transfer ${transferRow.transfer_ref || transferRow.id}`}
                                items={[
                                  { key: 'view', label: 'View', disabled: Boolean(busyKey), onSelect: () => openTransferDetail(transferRow.id) },
                                  { key: 'approve', label: t('action.approve'), disabled: Boolean(busyKey), onSelect: () => approveTransfer(transferRow.id) },
                                  { key: 'reject', label: t('action.reject'), disabled: Boolean(busyKey), onSelect: () => rejectTransfer(transferRow.id) },
                                ]}
                              />
                            </td>
                          </>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <Pagination {...paginationTransfers} />
            </>
          ) : (
            <EmptyState
              icon="inventory"
              title={isOm ? omApprovalEmptyCopy('transfers').title : t('approval.empty.title')}
              description={isOm ? omApprovalEmptyCopy('transfers').description : t('approval.empty.transfers')}
            />
          )}

          {isOm ? (
            <div style={{ marginTop: 28 }}>
              <div className="list-section-header">
                <h3>Delivery monitor</h3>
                <p className="list-section-subtitle">
                  Approved, rejected, scheduled, in-transit, delayed, and transportation issues across branches (monitoring only).
                </p>
              </div>
              {deliveryMonitorList.length ? (
                <div className="corvex-table-wrapper">
                  <table className="corvex-table">
                    <thead>
                      <tr>
                        <th>Reference</th>
                        <th>Route</th>
                        <th>Workflow</th>
                        <th>Delivery</th>
                        <th>Transport</th>
                        <th>Notes / reason</th>
                        <th>Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {deliveryMonitorList.map((row) => (
                        <tr
                          key={`monitor-${row.id}`}
                          data-record-key={recordKey('transfer', row.id)}
                          data-highlight-alt={row.ref || undefined}
                        >
                          <td><strong>{row.ref || row.id}</strong></td>
                          <td style={{ fontSize: '0.85rem' }}>
                            {String(row.from || '').replace(' Branch', '')}
                            {' → '}
                            {String(row.to || '').replace(' Branch', '')}
                          </td>
                          <td><StatusBadge status={row.status} /></td>
                          <td>
                            <div>{formatDisplayDate(row.confirmedDeliveryDate || row.requestedDeliveryDate) || '—'}</div>
                            <div style={{ marginTop: 2 }}>
                              <StatusBadge status={row.deliveryStatus || 'Pending'} />
                            </div>
                          </td>
                          <td style={{ fontSize: '0.85rem' }}>
                            {row.transportAvailable === false
                              ? 'Unavailable'
                              : (row.vehicleLabel || '—')}
                          </td>
                          <td style={{ fontSize: '0.82rem' }}>
                            {row.status === 'Rejected'
                              ? (row.approval_info || 'Rejected')
                              : (row.deliveryNotes || (row.transportAvailable === false ? 'Transport unavailable' : '—'))}
                          </td>
                          <td className="table-actions">
                            <button
                              className="button ghost"
                              type="button"
                              onClick={() => openTransferDetail(row.id)}
                            >
                              View
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <EmptyState
                  icon="inventory"
                  title="No active delivery records"
                  description="Approved, in-transit, delayed, or rejected transfers will appear here for monitoring."
                />
              )}
            </div>
          ) : null}
        </section>
      ) : null}

      {tab === 'restocks' ? (
        <section className="panel content-panel relative overflow-hidden">
          <div className="list-section-header">
            <h3>{isOm ? 'Central Restocks' : t('approval.section.restocks.title')}</h3>
            <p className="list-section-subtitle">
              {isOm
                ? 'Central warehouse restock submissions awaiting Branch Manager or Operating Manager approval.'
                : t('approval.section.restocks.subtitle')}
            </p>
          </div>
          {(isOm ? omRestockRows : restockList).length ? (
            <>
              <div className="corvex-table-wrapper">
                <table className="corvex-table">
                  <thead>
                    <tr>
                      {isOm ? (
                        <>
                          <th>Reference</th>
                          <th>Branch</th>
                          <th>Requested By</th>
                          <th>Summary / Amount</th>
                          <th>Reason</th>
                          <th>Submitted</th>
                          <th>Status</th>
                          <th>Actions</th>
                        </>
                      ) : (
                        <>
                          <th>Ref</th>
                          <th>Supplier</th>
                          <th>Submitted By</th>
                          <th>Lines</th>
                          <th>Total Qty</th>
                          <th>Received</th>
                          <th>Status</th>
                          <th>Actions</th>
                        </>
                      )}
                    </tr>
                  </thead>
                  <tbody>
                    {paginationRestocks.paginatedData.map((row) => (
                      <tr
                        key={row.restock_id}
                        data-record-key={recordKey('restock', row.restock_id)}
                        data-highlight-alt={row.restock_ref || row.delivery_ref || undefined}
                      >
                        {isOm ? (
                          <>
                            <td><strong>{row.restock_ref}</strong></td>
                            <td>{row.branch_name || 'Central / warehouse'}</td>
                            <td>{row.submitted_by_name || row.recorded_by_name || '—'}</td>
                            <td>
                              <div>{row.supplier_name || 'Supplier restock'}</div>
                              <div className="muted" style={{ fontSize: '0.8rem' }}>
                                {row.line_count || 1} line{(row.line_count || 1) === 1 ? '' : 's'} · +{row.total_quantity || row.quantity || 0}
                              </div>
                            </td>
                            <td>Awaiting Branch Manager or Operating Manager approval</td>
                            <td>
                              {formatDisplayDateTime(row.submitted_at || row.created_at || row.received_date)}
                              {waitingLabel(row.submitted_at || row.created_at) ? (
                                <div className="muted" style={{ fontSize: '0.75rem' }}>
                                  {waitingLabel(row.submitted_at || row.created_at)}
                                </div>
                              ) : null}
                              <ApprovalDeadline deadline={deadlineFor('restock', row.restock_id)} />
                            </td>
                            <td><StatusBadge status={row.status || 'Pending Approval'} /></td>
                            <td className="table-actions" onClick={(e) => e.stopPropagation()}>
                              <RowActionMenu
                                label={`Actions for restock ${row.restock_ref || row.restock_id}`}
                                items={[
                                  {
                                    key: 'inspect',
                                    label: 'Review details',
                                    disabled: Boolean(busyKey),
                                    onSelect: () => openRestockDetail(row.restock_id),
                                  },
                                  {
                                    key: 'approve',
                                    label: 'Approve',
                                    disabled: Boolean(busyKey),
                                    onSelect: () => confirmOmApproveRestock(row),
                                  },
                                  {
                                    key: 'reject',
                                    label: 'Reject',
                                    disabled: Boolean(busyKey),
                                    onSelect: () => rejectRestock(row.restock_id),
                                  },
                                ]}
                              />
                            </td>
                          </>
                        ) : (
                          <>
                            <td><strong>{row.restock_ref}</strong></td>
                            <td>{row.supplier_name}</td>
                            <td>{row.submitted_by_name || row.recorded_by_name || '—'}</td>
                            <td>{row.line_count || 1}</td>
                            <td>+{row.total_quantity || row.quantity || 0}</td>
                            <td>
                              {formatDisplayDate(row.received_date || row.submitted_at)}
                              {waitingLabel(row.submitted_at || row.created_at) ? (
                                <div className="muted" style={{ fontSize: '0.75rem' }}>
                                  {waitingLabel(row.submitted_at || row.created_at)}
                                </div>
                              ) : null}
                            </td>
                            <td><StatusBadge status={row.status} /></td>
                            <td className="table-actions" onClick={(e) => e.stopPropagation()}>
                              <RowActionMenu
                                label={`Actions for restock ${row.restock_id}`}
                                items={[
                                  { key: 'view', label: 'View', disabled: Boolean(busyKey), onSelect: () => openRestockDetail(row.restock_id) },
                                  { key: 'approve', label: t('action.approve'), disabled: Boolean(busyKey), onSelect: () => approveRestock(row.restock_id) },
                                  { key: 'reject', label: t('action.reject'), disabled: Boolean(busyKey), onSelect: () => rejectRestock(row.restock_id) },
                                ]}
                              />
                            </td>
                          </>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <Pagination {...paginationRestocks} />
            </>
          ) : (
            <EmptyState
              icon="inventory"
              title={isOm ? omApprovalEmptyCopy('restocks').title : t('approval.empty.title')}
              description={isOm ? omApprovalEmptyCopy('restocks').description : t('approval.empty.restocks')}
            />
          )}
        </section>
      ) : null}

      {!isOm && tab === 'stock-counts' ? (
        <section className="panel content-panel relative overflow-hidden">
          <div className="list-section-header">
            <h3>{t('approval.section.stockCounts.title')}</h3>
            <p className="list-section-subtitle">
              {t('approval.section.stockCounts.subtitle')}
            </p>
          </div>
          {stockCountList.length ? (
            <>
              <div className="corvex-table-wrapper">
                <table className="corvex-table">
                  <thead>
                    <tr>
                      <th>Ref</th>
                      <th>Counted By</th>
                      <th>Lines</th>
                      <th>Variances</th>
                      <th>Submitted</th>
                      <th>Status</th>
                      <th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {paginationStockCounts.paginatedData.map((row) => (
                      <tr
                        key={row.count_id}
                        data-record-key={recordKey('stock_count', row.count_id)}
                        data-highlight-alt={row.count_ref || undefined}
                      >
                        <td><strong>{row.count_ref}</strong></td>
                        <td>{row.counted_by_name || '—'}</td>
                        <td>{row.line_count || 0}</td>
                        <td>{row.discrepancy_count || 0}</td>
                        <td>
                          {formatDisplayDateTime(row.created_at)}
                          {waitingLabel(row.created_at) ? (
                            <div className="muted" style={{ fontSize: '0.75rem' }}>
                              {waitingLabel(row.created_at)}
                            </div>
                          ) : null}
                        </td>
                        <td><StatusBadge status={row.status} /></td>
                        <td className="table-actions" onClick={(e) => e.stopPropagation()}>
                          <RowActionMenu
                            label={`Actions for stock count ${row.count_id}`}
                            items={[
                              { key: 'view', label: 'View', disabled: Boolean(busyKey), onSelect: () => openStockCountDetail(row.count_id) },
                              { key: 'approve', label: t('action.approve'), disabled: Boolean(busyKey), onSelect: () => approveStockCount(row.count_id) },
                              { key: 'reject', label: t('action.reject'), disabled: Boolean(busyKey), onSelect: () => rejectStockCount(row.count_id) },
                            ]}
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <Pagination {...paginationStockCounts} />
            </>
          ) : (
            <EmptyState
              icon="inventory"
              title={t('approval.empty.title')}
              description={t('approval.empty.stockCounts')}
            />
          )}
        </section>
      ) : null}

      {!isOm && tab === 'identity' ? (
        <section className="panel content-panel relative overflow-hidden">
          <div className="list-section-header">
            <h3>{t('approval.section.identity.title')}</h3>
            <p className="list-section-subtitle">
              {t('approval.section.identity.subtitle')}
              </p>
            </div>
          {identityReviewList.length ? (
              <div className="corvex-table-wrapper">
                <table className="corvex-table">
                  <thead>
                    <tr>
                      <th>Customer</th>
                    <th>Code</th>
                    <th>Territory</th>
                    <th>Hold</th>
                    <th>Exception note</th>
                      <th>Sales Agent</th>
                    <th>Submitted</th>
                      <th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                  {identityReviewList.map((customer) => {
                    const name = formatCustomerFullName(customer) || customerDisplayName(customer) || '—';
                    const code = formatCustomerDisplayId(customer);
                    return (
                      <tr
                        key={customer.customer_id}
                        data-record-key={recordKey('customer', customer.customer_id)}
                      >
                        <td>
                          <strong>{name}</strong>
                          <div style={{ marginTop: 4 }}>
                            <StatusBadge status={customer.status || 'Pending Identity Review'} />
                          </div>
                        </td>
                        <td>{code}</td>
                        <td>{customer.territory_name || '—'}</td>
                        <td>{identityHoldLabel(customer)}</td>
                        <td style={{ whiteSpace: 'normal', maxWidth: 220 }}>
                          {customer.territory_override_note || '—'}
                        </td>
                        <td>{customer.assigned_sales_agent_name || '—'}</td>
                        <td>{formatDisplayDateTime(customer.created_at)}</td>
                        <td className="table-actions" onClick={(e) => e.stopPropagation()}>
                          <RowActionMenu
                            label={`Actions for ${name}`}
                            items={[
                              {
                                key: 'view',
                                label: 'View customer',
                                disabled: Boolean(busyKey),
                                onSelect: () => navigate(`${opsBase}/customers/${customer.customer_id}`),
                              },
                              {
                                key: 'details',
                                label: 'Review details',
                                disabled: Boolean(busyKey),
                                onSelect: () => setQueueSummary({
                                  title: `${identityHoldLabel(customer)} · ${name}`,
                                  rows: [
                                    { label: 'Customer', value: name },
                                    { label: 'Code', value: code },
                                    { label: 'Territory', value: customer.territory_name || '—' },
                                    { label: 'Address', value: customer.address || '—' },
                                    { label: 'Exception note', value: customer.territory_override_note || '—' },
                                    { label: 'Sales Agent', value: customer.assigned_sales_agent_name || '—' },
                                    { label: 'Submitted', value: formatDisplayDateTime(customer.created_at) },
                                  ],
                                }),
                              },
                              {
                                key: 'approve',
                                label: t('approval.approveAndActivate'),
                                disabled: Boolean(busyKey),
                                onSelect: () => approveIdentityReview(customer),
                              },
                              {
                                key: 'reject',
                                label: t('approval.rejectRegistration'),
                                disabled: Boolean(busyKey),
                                onSelect: () => rejectIdentityReview(customer),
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
          ) : (
            <EmptyState
              icon="customers"
              title={t('approval.empty.title')}
              description={t('approval.empty.identity')}
            />
          )}
        </section>
      ) : null}

      {!isOm && tab === 'customer-changes' ? (
        <section className="panel content-panel relative overflow-hidden">
          <div className="list-section-header">
            <h3>{t('approval.section.customerChanges.title')}</h3>
            <p className="list-section-subtitle">{t('approval.section.customerChanges.subtitle')}</p>
          </div>
          {customerChangeList.length ? (
            <div className="corvex-table-wrapper">
              <table className="corvex-table">
                <thead>
                  <tr>
                    <th>Customer</th>
                    <th>Requested By</th>
                    <th>Type</th>
                    <th>Reason</th>
                    <th>Submitted</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {customerChangeList.map((request) => (
                    <tr
                      key={request.request_id}
                      data-record-key={recordKey('customer_change', request.request_id)}
                    >
                      <td><strong>{request.customer_name || request.customer_code || `#${request.customer_id}`}</strong></td>
                      <td>{request.requester_name || '—'}</td>
                      <td>{request.change_type}</td>
                      <td>{request.reason || '—'}</td>
                      <td>{formatDisplayDateTime(request.created_at)}</td>
                      <td className="table-actions" onClick={(e) => e.stopPropagation()}>
                        <RowActionMenu
                          label={`Actions for customer change ${request.request_id}`}
                          items={[
                            {
                              key: 'view',
                              label: 'View',
                              disabled: Boolean(busyKey),
                              onSelect: () => setQueueSummary({
                                title: `Customer change #${request.request_id}`,
                                rows: [
                                  { label: 'Customer', value: request.customer_name || request.customer_code || request.customer_id || '—' },
                                  { label: 'Requested by', value: request.requester_name || '—' },
                                  { label: 'Change type', value: request.change_type || request.request_type || '—' },
                                  {
                                    label: 'Proposed fields',
                                    value: request.proposed_json && typeof request.proposed_json === 'object'
                                      ? Object.keys(request.proposed_json).join(', ') || '—'
                                      : '—',
                                  },
                                  { label: 'Reason', value: request.reason || '—' },
                                  { label: 'Submitted', value: formatDisplayDateTime(request.created_at) },
                                ],
                              }),
                            },
                            { key: 'approve', label: t('action.approve'), disabled: Boolean(busyKey), onSelect: () => approveCustomerChange(request.request_id) },
                            { key: 'reject', label: t('action.reject'), disabled: Boolean(busyKey), onSelect: () => rejectCustomerChange(request.request_id) },
                          ]}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <EmptyState icon="customers" title={t('approval.empty.title')} description={t('approval.empty.customerChanges')} />
          )}
        </section>
      ) : null}

      {tab === 'branch-transfers' ? (
        <section className="panel content-panel relative overflow-hidden">
          <div className="list-section-header">
            <h3>{isOm ? 'Branch Transfers' : t('approval.section.branchTransfers.title')}</h3>
            <p className="list-section-subtitle">
              {isOm
                ? 'Cross-branch customer transfers awaiting Operating Manager final decision (Pending OM).'
                : t('approval.section.branchTransfers.subtitle')}
            </p>
          </div>
          {(isOm ? omBranchTransferRows : branchTransferList).length ? (
            <div className="corvex-table-wrapper">
              <table className="corvex-table">
                <thead>
                  <tr>
                    {isOm ? (
                      <>
                        <th>Reference</th>
                        <th>Branch</th>
                        <th>Requested By</th>
                        <th>Summary / Amount</th>
                        <th>Reason</th>
                        <th>Submitted</th>
                        <th>Status</th>
                        <th>Actions</th>
                      </>
                    ) : (
                      <>
                        <th>Customer</th>
                        <th>Customer ID</th>
                        <th>From → Receiving</th>
                        <th>Current Location</th>
                        <th>Territory / Staffing</th>
                        <th>Status</th>
                        <th>Actions</th>
                      </>
                    )}
                  </tr>
                </thead>
                <tbody>
                  {(isOm ? omBranchTransferRows : branchTransferList).map((transfer) => {
                    const draft = transferDrafts[transfer.transfer_id] || {};
                    const actorBranch = Number(getUserBranchId(currentUser));
                    const isSourceBm = !isOm && actorBranch === Number(transfer.source_branch_id);
                    const isReceivingBm = !isOm && actorBranch === Number(transfer.target_branch_id);
                    const needsReceiving = transfer.status === 'Pending Receiving';
                    const needsSource = transfer.status === 'Pending Source';
                    const locationLabel = transferLocationLabel(transfer);
                    const omCanDecide = isOm && transfer.status === 'Pending OM';
                    if (isOm) {
                      return (
                        <tr key={transfer.transfer_id}>
                          <td style={{ whiteSpace: 'nowrap' }}><strong>{transferRefLabel(transfer)}</strong></td>
                          <td style={{ whiteSpace: 'normal', maxWidth: 220 }}>
                            {transfer.source_branch_name || transfer.source_branch_id}
                            {' → '}
                            {transfer.target_branch_name || transfer.target_branch_id}
                          </td>
                          <td>{transfer.requester_name || '—'}</td>
                          <td style={{ whiteSpace: 'normal', maxWidth: 200 }}>
                            <div>{transferCustomerLabel(transfer)}</div>
                            <div className="muted" style={{ fontSize: '0.8rem' }}>
                              {formatCustomerDisplayId(transfer)}
                            </div>
                          </td>
                          <td style={{ whiteSpace: 'normal', maxWidth: 180 }}>
                            {transfer.reason || 'Branch confirmations complete — awaiting OM decision'}
                          </td>
                          <td style={{ whiteSpace: 'nowrap' }}>
                            {formatDisplayDateTime(transfer.created_at || transfer.updated_at)}
                            {waitingLabel(transfer.created_at || transfer.updated_at) ? (
                              <div className="muted" style={{ fontSize: '0.75rem' }}>
                                {waitingLabel(transfer.created_at || transfer.updated_at)}
                              </div>
                            ) : null}
                            <ApprovalDeadline deadline={deadlineFor('branch_transfer', transfer.transfer_id)} />
                          </td>
                          <td><StatusBadge status={transfer.status || 'Pending OM'} /></td>
                          <td className="table-actions" onClick={(e) => e.stopPropagation()}>
                            <RowActionMenu
                              label={`Actions for branch transfer ${transferRefLabel(transfer)}`}
                              items={[
                                {
                                  key: 'inspect',
                                  label: 'Review details',
                                  onSelect: () => setQueueSummary({
                                    title: `Branch transfer ${transferRefLabel(transfer)}`,
                                    rows: [
                                      { label: 'Customer', value: transferCustomerLabel(transfer) },
                                      { label: 'Customer ID', value: formatCustomerDisplayId(transfer) },
                                      { label: 'From → Receiving', value: `${transfer.source_branch_name || transfer.source_branch_id} → ${transfer.target_branch_name || transfer.target_branch_id}` },
                                      { label: 'Location', value: locationLabel },
                                      { label: 'Status', value: transfer.status },
                                      { label: 'Requested by', value: transfer.requester_name || '—' },
                                      { label: 'Submitted', value: formatDisplayDateTime(transfer.created_at || transfer.updated_at) },
                                      { label: 'Reason', value: transfer.reason || '—' },
                                      { label: 'Territory', value: transfer.target_territory_name || transfer.proposed_territory_name || '—' },
                                      { label: 'Source release note', value: transfer.source_release_note || '—' },
                                    ],
                                  }),
                                },
                                {
                                  key: 'approve',
                                  label: 'Approve',
                                  disabled: Boolean(busyKey) || !omCanDecide,
                                  onSelect: () => decideOmTransfer(transfer, 'approve'),
                                },
                                {
                                  key: 'reject',
                                  label: 'Reject',
                                  disabled: Boolean(busyKey) || !omCanDecide,
                                  onSelect: () => decideOmTransfer(transfer, 'reject'),
                                },
                              ]}
                            />
                          </td>
                        </tr>
                      );
                    }
                    return (
                      <tr key={transfer.transfer_id}>
                        <td style={{ verticalAlign: 'top', whiteSpace: 'normal' }}>
                          <strong>
                            {transferCustomerLabel(transfer)}
                          </strong>
                          <div style={{ marginTop: 4 }}>
                            <StatusBadge status={transfer.customer_status || 'Active'} />
                          </div>
                        </td>
                        <td style={{ verticalAlign: 'top', whiteSpace: 'nowrap' }}>
                          {formatCustomerDisplayId(transfer)}
                        </td>
                        <td style={{ verticalAlign: 'top', whiteSpace: 'normal', maxWidth: 180 }}>
                          <div style={{ overflowWrap: 'anywhere', wordBreak: 'break-word' }}>
                            {transfer.source_branch_name || transfer.source_branch_id}
                            {' → '}
                            {transfer.target_branch_name || transfer.target_branch_id}
                          </div>
                          <div className="muted" style={{ fontSize: '0.75rem', overflowWrap: 'anywhere' }}>
                            Requested by {transfer.requester_name || '—'}
                          </div>
                        </td>
                        <td style={{ verticalAlign: 'top', maxWidth: 200, width: '22%' }}>
                          <div style={{ fontSize: '0.85rem', overflowWrap: 'anywhere', wordBreak: 'break-word', whiteSpace: 'normal' }}>
                            {locationLabel}
                          </div>
                          <div className="muted" style={{ fontSize: '0.75rem', marginTop: 4, overflowWrap: 'anywhere', wordBreak: 'break-word', whiteSpace: 'normal' }}>
                            {transfer.reason || '—'}
                          </div>
                          {transfer.revision_note ? (
                            <p className="form-error" style={{ fontSize: '0.75rem', margin: '4px 0 0', overflowWrap: 'anywhere', wordBreak: 'break-word' }}>
                              Return note: {transfer.revision_note}
                            </p>
                          ) : null}
                        </td>
                        <td style={{ verticalAlign: 'top', maxWidth: 200, whiteSpace: 'normal' }}>
                          {needsReceiving && isReceivingBm ? (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                              <select
                                className="filter-select"
                                value={draft.target_territory_id || transfer.target_territory_id || transfer.proposed_territory_id || ''}
                                onFocus={() => {
                                  loadTerritoriesForTransfer(transfer.transfer_id, transfer);
                                  loadReceivingStaffOptions();
                                }}
                                onChange={(e) => setTransferDrafts((prev) => ({
                                  ...prev,
                                  [transfer.transfer_id]: {
                                    ...prev[transfer.transfer_id],
                                    target_territory_id: e.target.value,
                                  },
                                }))}
                              >
                                <option value="">Confirm receiving territory</option>
                                {(() => {
                                  const opts = targetTerritoryOptionsByTransfer[transfer.transfer_id] || [];
                                  const suggestedId = suggestTerritoryFromOptions(transfer, opts);
                                  return opts.map((t) => {
                                    const isSuggested = suggestedId && Number(t.territory_id) === Number(suggestedId);
                                    return (
                                      <option key={t.territory_id} value={t.territory_id}>
                                        {t.territory_name}{isSuggested ? ' (Suggested)' : ''}
                                      </option>
                                    );
                                  });
                                })()}
                              </select>
                              <select
                                className="filter-select"
                                value={draft.assigned_sales_agent_id
                                  || transfer.proposed_assigned_sales_agent_id
                                  || transfer.requested_by
                                  || ''}
                                onFocus={() => loadReceivingStaffOptions()}
                                onChange={(e) => setTransferDrafts((prev) => ({
                                  ...prev,
                                  [transfer.transfer_id]: {
                                    ...prev[transfer.transfer_id],
                                    assigned_sales_agent_id: e.target.value,
                                  },
                                }))}
                              >
                                <option value="">Assign Sales Agent</option>
                                {receivingSalesAgents.map((u) => (
                                  <option key={u.id} value={u.id}>{staffDisplayName(u)}</option>
                                ))}
                              </select>
                              <select
                                className="filter-select"
                                value={draft.account_manager_id || transfer.proposed_account_manager_id || ''}
                                onFocus={() => loadReceivingStaffOptions()}
                                onChange={(e) => setTransferDrafts((prev) => ({
                                  ...prev,
                                  [transfer.transfer_id]: {
                                    ...prev[transfer.transfer_id],
                                    account_manager_id: e.target.value,
                                  },
                                }))}
                              >
                                <option value="">Assign Collector</option>
                                {receivingCollectors.map((u) => (
                                  <option key={u.id} value={u.id}>{staffDisplayName(u)}</option>
                                ))}
                              </select>
                            </div>
                          ) : (
                            <div style={{ overflowWrap: 'anywhere', wordBreak: 'break-word' }}>
                              <div>
                                {transfer.target_territory_name
                                  || transfer.proposed_territory_name
                                  || transfer.target_territory_id
                                  || transfer.proposed_territory_id
                                  || '—'}
                              </div>
                              {(transfer.proposed_sales_agent_name || transfer.proposed_account_manager_name) ? (
                                <div className="muted" style={{ fontSize: '0.75rem', marginTop: 4 }}>
                                  SA: {transfer.proposed_sales_agent_name || '—'}
                                  <br />
                                  Collector: {transfer.proposed_account_manager_name || '—'}
                                </div>
                              ) : null}
                            </div>
                          )}
                        </td>
                        <td><StatusBadge status={transfer.status} /></td>
                        <td className="table-actions" onClick={(e) => e.stopPropagation()}>
                          <RowActionMenu
                            label={`Actions for branch transfer ${transfer.transfer_id}`}
                            items={[
                              !isOm
                                && !((needsReceiving && isReceivingBm) || (needsSource && isSourceBm)) && {
                                key: 'view-transfer',
                                label: 'View Transfer Details',
                                disabled: Boolean(busyKey),
                                onSelect: () => setQueueSummary({
                                  title: `Branch transfer ${transferRefLabel(transfer)}`,
                                  rows: [
                                    { label: 'Customer', value: transferCustomerLabel(transfer) },
                                    { label: 'Customer ID', value: formatCustomerDisplayId(transfer) },
                                    { label: 'From → Receiving', value: `${transfer.source_branch_name || transfer.source_branch_id} → ${transfer.target_branch_name || transfer.target_branch_id}` },
                                    { label: 'Location', value: locationLabel },
                                    { label: 'Status', value: transfer.status },
                                    { label: 'Requested by', value: transfer.requester_name || '—' },
                                    { label: 'Reason', value: transfer.reason || '—' },
                                    { label: 'Territory', value: transfer.target_territory_name || transfer.proposed_territory_name || '—' },
                                    { label: 'Source release note', value: transfer.source_release_note || '—' },
                                  ],
                                }),
                              },
                              needsReceiving && isReceivingBm && {
                                key: 'review-incoming',
                                label: 'Review Customer Info',
                                disabled: Boolean(busyKey),
                                onSelect: () => openReceivingTransferReview(transfer),
                              },
                              needsReceiving && isReceivingBm && {
                                key: 'confirm-territory',
                                label: 'Confirm Territory & Staffing',
                                disabled: Boolean(busyKey),
                                onSelect: () => submitReceivingTransfer(transfer),
                              },
                              needsSource && isSourceBm && {
                                key: 'view-profile',
                                label: 'View Customer Profile',
                                disabled: Boolean(busyKey),
                                onSelect: () => navigate(`/branch-manager/customers/${transfer.customer_id}`),
                              },
                              needsSource && isSourceBm && {
                                key: 'release',
                                label: 'Release Ownership',
                                disabled: Boolean(busyKey),
                                onSelect: () => submitSourceTransfer(transfer),
                              },
                              needsSource && isSourceBm && {
                                key: 'source-reject',
                                label: 'Reject',
                                disabled: Boolean(busyKey),
                                onSelect: () => decideSourceTransfer(transfer),
                              },
                              omCanDecide && {
                                key: 'review',
                                label: 'Review Customer Info',
                                disabled: Boolean(busyKey),
                                onSelect: () => openOmTransferReview(transfer),
                              },
                              omCanDecide && {
                                key: 'approve',
                                label: 'Approve',
                                disabled: Boolean(busyKey),
                                onSelect: () => decideOmTransfer(transfer, 'approve'),
                              },
                              omCanDecide && {
                                key: 'reject',
                                label: 'Reject',
                                disabled: Boolean(busyKey),
                                onSelect: () => decideOmTransfer(transfer, 'reject'),
                              },
                              isOm && !omCanDecide && {
                                key: 'oversight',
                                label: 'View Transfer Details',
                                disabled: Boolean(busyKey),
                                onSelect: () => setQueueSummary({
                                  title: `Branch transfer ${transferRefLabel(transfer)}`,
                                  rows: [
                                    { label: 'Customer', value: transferCustomerLabel(transfer) },
                                    { label: 'Customer ID', value: formatCustomerDisplayId(transfer) },
                                    { label: 'From → Receiving', value: `${transfer.source_branch_name || transfer.source_branch_id} → ${transfer.target_branch_name || transfer.target_branch_id}` },
                                    { label: 'Location', value: locationLabel },
                                    { label: 'Status', value: transfer.status },
                                    { label: 'Requested by', value: transfer.requester_name || '—' },
                                    { label: 'Reason', value: transfer.reason || '—' },
                                    { label: 'Territory', value: transfer.target_territory_name || transfer.proposed_territory_name || '—' },
                                    { label: 'Source release note', value: transfer.source_release_note || '—' },
                                  ],
                                }),
                              },
                            ].filter(Boolean)}
                          />
                          {!isOm && !isSourceBm && !isReceivingBm ? (
                            <div className="muted" style={{ fontSize: '0.75rem', marginTop: 4 }}>Waiting on Receiving BM / Source BM / OM</div>
                          ) : null}
                          {isOm && !omCanDecide ? (
                            <div className="muted" style={{ fontSize: '0.75rem', marginTop: 4 }}>
                              Waiting on {transfer.status === 'Pending Receiving' ? 'Receiving BM' : transfer.status === 'Pending Source' ? 'Source BM' : 'Sales Agent'}
                            </div>
                          ) : null}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <EmptyState
              icon="branch"
              title={isOm ? omApprovalEmptyCopy('branch-transfers').title : 'Nothing waiting for your decision'}
              description={isOm ? omApprovalEmptyCopy('branch-transfers').description : 'No customer branch transfers are in progress.'}
            />
          )}
        </section>
      ) : null}

      <InvoiceReviewDrawer
        open={invoiceReview.open}
        invoiceId={invoiceReview.id}
        seed={invoiceReview.seed}
        busy={Boolean(busyKey)}
        onClose={() => {
          if (busyKey) return;
          setInvoiceReview({ open: false, id: null, seed: null });
        }}
        onAcknowledge={confirmInvoice}
        onReject={rejectInvoice}
      />

      <QueueSummaryModal
        open={Boolean(queueSummary)}
        title={queueSummary?.title}
        rows={queueSummary?.rows || []}
        onClose={() => setQueueSummary(null)}
      />
      <CustomerProfileDrawer
        open={profileDrawer.open}
        loading={profileDrawer.loading}
        profile={profileDrawer.profile}
        limited={Boolean(profileDrawer.limited)}
        title={profileDrawer.title || 'Customer Profile'}
        actions={profileDrawer.actions || []}
        busy={Boolean(busyKey)}
        onClose={closeProfileDrawer}
      />
      <TransferDetailModal
        detail={transferDetail}
        loading={transferDetailLoading}
        onClose={() => {
          if (busyKey) return;
          setTransferDetail(null);
        }}
        onApprove={approveTransfer}
        onReject={rejectTransfer}
        busy={Boolean(busyKey)}
      />

      <InventoryDocModal
        titleId="restock-detail-title"
        heading={restockDetail?.restock_ref}
        subtitle={restockDetail
          ? `${restockDetail.supplier_name || '—'} · ${restockDetail.submitted_by_name || restockDetail.recorded_by_name || '—'} · ${formatDisplayDate(restockDetail.received_date)}`
          : ''}
        status={restockDetail?.status}
        notes={restockDetail?.notes}
        columns={[
          { key: 'sku', label: 'SKU', render: (l) => <span className="mono-cell">{l.sku || '—'}</span> },
          { key: 'product', label: 'Product', render: (l) => <strong>{l.product_name}</strong> },
          { key: 'qty', label: 'Qty', render: (l) => `+${l.quantity}` },
        ]}
        lines={restockDetail?.lines || []}
        lineKey={(l) => l.line_id || l.product_id}
        loading={restockDetailLoading}
        loadingMessage="Loading restock lines…"
        recordEntity="restock"
        recordId={restockDetail?.restock_id}
        recordAlt={restockDetail?.restock_ref || restockDetail?.delivery_ref}
        onClose={() => { if (!busyKey) setRestockDetail(null); }}
        onApprove={() => approveRestock(restockDetail.restock_id)}
        onReject={() => rejectRestock(restockDetail.restock_id)}
        busy={Boolean(busyKey)}
      />

      <InventoryDocModal
        titleId="stock-count-detail-title"
        heading={stockCountDetail?.count_ref}
        subtitle={stockCountDetail
          ? `${stockCountDetail.counted_by_name || '—'} · ${stockCountDetail.discrepancy_count || 0} variance(s)`
          : ''}
        status={stockCountDetail?.status}
        notes={stockCountDetail?.notes}
        columns={[
          { key: 'sku', label: 'SKU', render: (l) => <span className="mono-cell">{l.sku || '—'}</span> },
          { key: 'product', label: 'Product', render: (l) => <strong>{l.product_name}</strong> },
          { key: 'system', label: 'System', render: (l) => l.system_quantity },
          { key: 'physical', label: 'Physical', render: (l) => l.physical_quantity },
          {
            key: 'variance',
            label: 'Variance',
            render: (l) => {
              const v = Number(l.variance) || 0;
              return v > 0 ? `+${v}` : String(v);
            },
          },
        ]}
        lines={stockCountDetail?.lines || []}
        lineKey={(l) => l.line_id || l.product_id}
        loading={stockCountDetailLoading}
        loadingMessage="Loading stock count lines…"
        recordEntity="stock_count"
        recordId={stockCountDetail?.count_id}
        recordAlt={stockCountDetail?.count_ref}
        onClose={() => { if (!busyKey) setStockCountDetail(null); }}
        onApprove={() => approveStockCount(stockCountDetail.count_id)}
        onReject={() => rejectStockCount(stockCountDetail.count_id)}
        busy={Boolean(busyKey)}
      />

      <ReasonDialog
        open={Boolean(reasonDialog)}
        title={reasonDialog?.title || 'Reason required'}
        description={reasonDialog?.description}
        presets={reasonDialog?.presets || []}
        confirmLabel={reasonDialog?.confirmLabel || 'Confirm'}
        value={reasonText}
        onChange={setReasonText}
        onCancel={closeReasonDialog}
        onConfirm={submitReasonDialog}
        busy={Boolean(busyKey)}
      />

      <ConfirmDialog
        open={Boolean(confirmDialog)}
        title={confirmDialog?.title || 'Confirm'}
        description={confirmDialog?.description}
        route={confirmDialog?.route || null}
        columns={confirmDialog?.columns || null}
        details={confirmDialog?.details || []}
        confirmLabel={confirmDialog?.confirmLabel || 'Confirm'}
        onCancel={() => {
          if (!busyKey) setConfirmDialog(null);
        }}
        onConfirm={async () => {
          if (!confirmDialog?.onConfirm) return;
          try {
            await confirmDialog.onConfirm();
          } catch {
            /* toast already shown by onConfirm */
          }
        }}
        busy={Boolean(busyKey)}
      >
        {confirmDialog?.ciApproval ? (
          <div style={{ display: 'grid', gap: 10, marginTop: 12 }}>
            <label htmlFor="om-ci-due-day" style={{ display: 'grid', gap: 4 }}>
              <span className="muted">Payment due day</span>
              <select
                id="om-ci-due-day"
                className="filter-select"
                value={ciApproval.dueDay}
                onChange={(e) => setCiApproval((prev) => ({ ...prev, dueDay: e.target.value }))}
              >
                <option value="">Select day of month</option>
                {Array.from({ length: 28 }, (_, i) => i + 1).map((day) => (
                  <option key={day} value={day}>{day}</option>
                ))}
              </select>
            </label>
            {ciApproval.needsAck ? (
              <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
                <input
                  type="checkbox"
                  checked={ciApproval.ack}
                  onChange={(e) => setCiApproval((prev) => ({ ...prev, ack: e.target.checked }))}
                />
                <span>I acknowledge the unsettled obligations on this customer's linked records at other branches.</span>
              </label>
            ) : null}
          </div>
        ) : null}
      </ConfirmDialog>
    </div>
  );
}
