import { useState } from 'react';
import {
  requestCustomerBranchTransfer,
  resubmitBranchTransfer,
  fetchCustomerById,
  fetchBranchTransferById,
  fetchOpenBranchTransferForCustomer,
} from '../../api/salesService';
import { lookupCustomersForDuplicate } from '../../api/customerPortalService';
import { getCurrentUser, getUserAssignedLocation } from '../../api/authService.js';
import { EmptyState } from '../shared/EmptyState';
import { RowActionMenu } from '../shared/RowActionMenu';
import { StatusBadge } from '../StatusBadge';
import { formatDisplayDateTime, formatCurrency } from '../../utils/formatters.js';
import { getUserBranchId } from '../branchManager/approvalCenterHelpers.js';
import { BranchTransferRequestForm } from './BranchTransferRequestForm';
import {
  BranchTransferProgressModal,
  persistOpenTransferId,
  readPersistedOpenTransferId,
} from './BranchTransferProgressModal';
import './FindExistingCustomerModal.css';

function customerDisplayName(match) {
  return match?.display_name
    || match?.business_name
    || [match?.first_name, match?.last_name].filter(Boolean).join(' ')
    || 'Customer';
}

function MatchCard({ match, onOpen, action }) {
  const name = customerDisplayName(match);
  return (
    <div className="panel" style={{ padding: 12, marginBottom: 8 }}>
      <div className="flex flex-wrap justify-between gap-2">
        <div>
          <strong>{name}</strong>
          <div className="muted" style={{ fontSize: '0.85rem' }}>
            {match.customer_code ? `${match.customer_code} · ` : ''}
            {match.contact_phone_masked || match.contact_phone || '—'}
            {' · '}
            {match.branch_name || '—'}
            {match.cross_branch ? ' (other branch)' : ''}
          </div>
          <div className="muted" style={{ fontSize: '0.8rem' }}>
            {match.status ? `Status: ${match.status} · ` : ''}
            {(match.match_reasons || [match.match_reason]).filter(Boolean).join(', ')}
            {' · '}
            <StatusBadge status={match.match_tier === 'exact' ? 'Exact Match' : 'Possible Match'} />
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          {onOpen ? (
            <button className="button secondary" type="button" onClick={onOpen}>
              {String(match.status || '') === 'Rejected' ? 'Open and resubmit' : 'Open Profile'}
            </button>
          ) : null}
          {action || null}
        </div>
      </div>
    </div>
  );
}

/** Read-only profile drawer — field layout mirrors Approval Center CustomerProfileDrawer. */
function isOtherBranchMatch(match, agentBranchId) {
  if (!match) return false;
  if (match.cross_branch === true || match.same_branch === false) return true;
  if (match.same_branch === true) return false;
  const matchBranch = Number(match.branch_id ?? match.branchId);
  const agent = Number(agentBranchId);
  if (Number.isFinite(matchBranch) && Number.isFinite(agent) && matchBranch > 0 && agent > 0) {
    return matchBranch !== agent;
  }
  return false;
}

function customerInitials(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'CU';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function PossibleMatchProfileDrawer({
  open,
  loading,
  profile,
  onClose,
  showTransferAction = false,
  transferBusy = false,
  onRequestTransfer,
}) {
  if (!open) return null;
  const name = customerDisplayName(profile);
  const statusText = profile?.status || 'Active';
  const statusLower = String(statusText).toLowerCase();
  const pillMod = statusLower === 'active'
    ? ''
    : (statusLower.includes('pending') ? ' fec-status-pill--warn' : ' fec-status-pill--inactive');
  const addressText = profile
    ? (profile.address
      || [profile.address_street, profile.address_barangay, profile.address_city, profile.address_province]
        .filter(Boolean)
        .join(', ')
      || '—')
    : '—';
  const matchIndicators = profile
    ? (profile.match_reasons || [profile.match_reason]).filter(Boolean).join(', ')
    : '';

  return (
    <div className="modal-overlay" role="dialog" aria-modal="true" aria-labelledby="fec-profile-title" onClick={onClose} style={{ zIndex: 1100 }}>
      <div className="fec-profile-modal" onClick={(e) => e.stopPropagation()}>
        <div className="fec-header">
          <div>
            <h3 id="fec-profile-title" className="fec-title">Customer Profile</h3>
            <div className="fec-profile-notice">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="10" />
                <line x1="12" y1="16" x2="12" y2="12" />
                <line x1="12" y1="8" x2="12.01" y2="8" />
              </svg>
              <span>Read-only. Viewing does not clear the possible-match block or create a registration.</span>
            </div>
          </div>
          <button type="button" className="fec-close" onClick={onClose} aria-label="Close modal">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>

        <div className="fec-body">
          {loading || !profile ? (
            <p className="muted">Loading customer profile…</p>
          ) : (
            <>
              <div className="fec-profile-hero">
                <span className="fec-profile-avatar" aria-hidden="true">{customerInitials(name)}</span>
                <div>
                  <div className="fec-profile-name-row">
                    <h4 className="fec-profile-name">{name}</h4>
                    <span className={`fec-status-pill${pillMod}`}>
                      <span className="fec-status-dot" aria-hidden="true" />
                      {statusText}
                    </span>
                  </div>
                  <p className="fec-profile-code">Customer Code: {profile.customer_code || '—'}</p>
                </div>
              </div>

              <div className="fec-profile-grid">
                <div className="fec-profile-col">
                  <div className="fec-profile-item">
                    <span className="fec-profile-label">Customer Code</span>
                    <span className="fec-profile-value">{profile.customer_code || '—'}</span>
                  </div>
                  <div className="fec-profile-item">
                    <span className="fec-profile-label">Mobile Number</span>
                    <span className="fec-profile-value">{profile.contact_phone_masked || profile.contact_phone || '—'}</span>
                  </div>
                  <div className="fec-profile-item">
                    <span className="fec-profile-label">Home Branch</span>
                    <span className="fec-profile-value">{profile.branch_name || '—'}</span>
                  </div>
                  <div className="fec-profile-item">
                    <span className="fec-profile-label">Territory</span>
                    <span className="fec-profile-value">{profile.territory_name || '—'}</span>
                  </div>
                  <div className="fec-profile-item">
                    <span className="fec-profile-label">Registered</span>
                    <span className="fec-profile-value">{formatDisplayDateTime(profile.created_at) || '—'}</span>
                  </div>
                </div>

                <div className="fec-profile-col">
                  <div className="fec-profile-item">
                    <span className="fec-profile-label">Address</span>
                    <span className="fec-profile-value">{addressText}</span>
                  </div>
                  {matchIndicators ? (
                    <div className="fec-profile-item">
                      <span className="fec-profile-label">Match Indicators</span>
                      <span className="fec-profile-chip">{matchIndicators}</span>
                    </div>
                  ) : null}
                  {profile.activity?.outstanding_balance != null ? (
                    <div className="fec-profile-item">
                      <span className="fec-profile-label">Outstanding Balance</span>
                      <span className="fec-profile-value">
                        {formatCurrency(Number(profile.activity.outstanding_balance))}
                      </span>
                    </div>
                  ) : null}
                </div>
              </div>
            </>
          )}
        </div>

        <div className="fec-footer">
          <button className="fec-btn-back" type="button" onClick={onClose}>
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <polyline points="15 18 9 12 15 6" />
            </svg>
            Back to Possible Matches
          </button>
          {showTransferAction ? (
            <button
              className="fec-btn-continue"
              type="button"
              disabled={transferBusy}
              onClick={() => onRequestTransfer?.(profile)}
            >
              Request Branch Transfer
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/**
 * Gate before registration: search for duplicates in a modal, then continue to the form.
 */
export function FindExistingCustomerModal({
  open,
  onClose,
  navigate,
  showToast,
  registerPath = '/sales/customers/new',
  initialQuery = null,
  onExistingCustomer = null,
}) {
  const currentUser = getCurrentUser();
  const [findQuery, setFindQuery] = useState({
    phone: '',
    first_name: '',
    middle_name: '',
    last_name: '',
    ...(initialQuery || {}),
  });
  const [findLoading, setFindLoading] = useState(false);
  const [findResult, setFindResult] = useState(null);
  const [lookupSummary, setLookupSummary] = useState(null);
  const [transferBusy, setTransferBusy] = useState(false);
  const [transferTarget, setTransferTarget] = useState(null);
  const [transferFormOpen, setTransferFormOpen] = useState(false);
  const [transferFormMatch, setTransferFormMatch] = useState(null);
  const [transferFormMode, setTransferFormMode] = useState('create');
  const [progressOpen, setProgressOpen] = useState(false);
  const [progressTransferId, setProgressTransferId] = useState(null);
  const [resubmitTransfer, setResubmitTransfer] = useState(null);
  const [profileOpen, setProfileOpen] = useState(false);
  const [profileLoading, setProfileLoading] = useState(false);
  const [profileData, setProfileData] = useState(null);

  // Do not auto-open persisted transfer progress here — Add Customer / Find Existing
  // must stay a lookup flow. Progress is opened explicitly after submit or from
  // "My branch transfers" on the customers page.

  if (!open) return null;

  const receivingBranchId = getUserBranchId(currentUser);
  const receivingBranchLabel = getUserAssignedLocation(currentUser)
    || currentUser?.branch?.name
    || currentUser?.branch_name
    || 'Assigned branch';

  const exactMatches = (findResult || []).filter((m) => m.match_tier === 'exact');
  const possibleMatches = (findResult || []).filter((m) => m.match_tier === 'possible');
  const exactSameBranch = exactMatches.find((m) => m.same_branch);
  const exactCrossBranch = transferTarget
    || exactMatches.find((m) => m.cross_branch || m.same_branch === false);
  const canContinue = lookupSummary === 'no_match';

  const buildRegisterUrl = () => {
    const params = new URLSearchParams();
    const base = registerPath.includes('?') ? registerPath.split('?')[0] : registerPath;
    const existing = registerPath.includes('?')
      ? new URLSearchParams(registerPath.slice(registerPath.indexOf('?') + 1))
      : new URLSearchParams();
    existing.forEach((value, key) => params.set(key, value));
    if (findQuery.phone.trim()) params.set('phone', findQuery.phone.trim());
    if (findQuery.first_name.trim()) params.set('firstName', findQuery.first_name.trim());
    if (findQuery.middle_name.trim()) params.set('middleName', findQuery.middle_name.trim());
    if (findQuery.last_name.trim()) params.set('lastName', findQuery.last_name.trim());
    params.set('fromFind', '1');
    const qs = params.toString();
    return qs ? `${base}?${qs}` : base;
  };

  const continueToRegister = () => {
    try {
      sessionStorage.setItem('corvex_find_done', '1');
      sessionStorage.removeItem('corvex_identity_clearance');
      sessionStorage.removeItem('corvex_pending_identity_verification');
    } catch { /* ignore */ }
    onClose?.();
    navigate(buildRegisterUrl());
  };

  const openExistingProfile = (customerId) => {
    if (!customerId) return;
    onClose?.();
    if (onExistingCustomer) {
      onExistingCustomer(customerId);
      return;
    }
    navigate(`/sales/customers/${customerId}?from=customers`);
  };

  const viewPossibleProfile = async (match) => {
    setProfileOpen(true);
    setProfileLoading(true);
    setProfileData(null);
    try {
      const res = await fetchCustomerById(match.customer_id);
      if (res.success && res.data) {
        setProfileData({
          ...res.data,
          match_reasons: match.match_reasons || [match.match_reason].filter(Boolean),
          cross_branch: match.cross_branch,
          same_branch: match.same_branch,
          branch_id: res.data.branch_id ?? match.branch_id,
          branch_name: res.data.branch_name || match.branch_name,
        });
      } else {
        // Cross-branch or restricted: fall back to masked lookup card from search.
        setProfileData(match);
        if (res.status && res.status !== 403) {
          showToast?.(res.message || 'Showing search card only — full profile unavailable.', 'info');
        }
      }
    } catch {
      setProfileData(match);
    } finally {
      setProfileLoading(false);
    }
  };

  const openTransferProgress = (transferId) => {
    if (!transferId) return;
    persistOpenTransferId(transferId);
    setProgressTransferId(Number(transferId));
    setProgressOpen(true);
    setTransferFormOpen(false);
  };

  const beginResubmitFromOpen = (match, openTransfer) => {
    setTransferFormMatch(match);
    setTransferFormMode('resubmit');
    setResubmitTransfer(openTransfer);
    setTransferFormOpen(true);
  };

  const beginTransferRequest = async (match) => {
    if (!match?.customer_id) return;
    if (!receivingBranchId) {
      showToast?.('Your account has no assigned branch.', 'error');
      return;
    }

    const openRes = await fetchOpenBranchTransferForCustomer(match.customer_id);
    if (openRes.success && openRes.data?.transfer_id) {
      const openTransfer = openRes.data;
      if (['Returned to SA', 'Needs Revision'].includes(String(openTransfer.status))) {
        showToast?.('Correct the location and resubmit this transfer.', 'info');
        beginResubmitFromOpen(match, openTransfer);
        return;
      }
      showToast?.('A branch transfer is already in progress — opening status.', 'info');
      openTransferProgress(openTransfer.transfer_id);
      return;
    }

    const persisted = readPersistedOpenTransferId();
    if (persisted) {
      const existing = await fetchBranchTransferById(persisted);
      if (existing.success && existing.data
        && Number(existing.data.customer_id) === Number(match.customer_id)
        && !['Approved', 'Rejected', 'Cancelled'].includes(existing.data.status)) {
        if (['Returned to SA', 'Needs Revision'].includes(String(existing.data.status))) {
          beginResubmitFromOpen(match, existing.data);
          return;
        }
        showToast?.('Opening existing transfer in progress.', 'info');
        openTransferProgress(persisted);
        return;
      }
    }
    setTransferFormMatch(match);
    setTransferFormMode('create');
    setResubmitTransfer(null);
    setTransferFormOpen(true);
  };

  const submitTransferForm = async (payload) => {
    setTransferBusy(true);
    try {
      if (transferFormMode === 'resubmit' && resubmitTransfer?.transfer_id) {
        const res = await resubmitBranchTransfer(resubmitTransfer.transfer_id, payload);
        if (res.success) {
          showToast?.(res.message || 'Transfer resubmitted.', 'success');
          openTransferProgress(res.data?.transfer_id || resubmitTransfer.transfer_id);
          return;
        }
        showToast?.(res.message || 'Could not resubmit transfer.', 'error');
        return;
      }
      const customerId = transferFormMatch?.customer_id;
      const res = await requestCustomerBranchTransfer(customerId, payload);
      if (res.success) {
        showToast?.(res.message || 'Branch transfer requested.', 'success');
        openTransferProgress(res.data?.transfer_id);
        return;
      }
      const conflict = res.status === 409
        || res.code === 'TRANSFER_IN_PROGRESS'
        || /already in progress|uq_customer_branch_transfers_open/i.test(String(res.message || ''));
      if (conflict) {
        let transferId = res.data?.transfer_id;
        if (!transferId && customerId) {
          const openRes = await fetchOpenBranchTransferForCustomer(customerId);
          transferId = openRes.data?.transfer_id;
          if (openRes.data && ['Returned to SA', 'Needs Revision'].includes(String(openRes.data.status))) {
            showToast?.('Correct the location and resubmit this transfer.', 'info');
            beginResubmitFromOpen(transferFormMatch, openRes.data);
            return;
          }
        }
        if (transferId) {
          showToast?.('A branch transfer is already in progress — opening status.', 'info');
          openTransferProgress(transferId);
          return;
        }
      }
      showToast?.(res.message || 'Could not request branch transfer.', 'error');
    } finally {
      setTransferBusy(false);
    }
  };

  const runFindLookup = async () => {
    const phone = findQuery.phone.trim();
    const firstName = findQuery.first_name.trim();
    const middleName = findQuery.middle_name.trim();
    const lastName = findQuery.last_name.trim();
    if (!phone && !firstName && !lastName && !middleName) {
      showToast?.('Enter a mobile number and/or customer name to search.', 'error');
      return;
    }
    setFindLoading(true);
    setTransferTarget(null);
    setProfileOpen(false);
    setProfileData(null);
    try {
      const name = [firstName, middleName, lastName].filter(Boolean).join(' ');
      const res = await lookupCustomersForDuplicate({
        contact_phone: phone || undefined,
        name: name || undefined,
      });
      const matches = res.success ? (res.data || []) : [];
      const summary = res.summary || (matches.some((m) => m.match_tier === 'exact')
        ? 'exact'
        : matches.length ? 'possible' : 'no_match');
      setFindResult(matches);
      setLookupSummary(summary);

      const exactSame = matches.find((m) => m.match_tier === 'exact' && m.same_branch);
      if (summary === 'exact' && exactSame?.customer_id) {
        showToast?.('Existing customer found — opening profile.', 'success');
        openExistingProfile(exactSame.customer_id);
      }
    } finally {
      setFindLoading(false);
    }
  };

  return (
    <div className="modal-overlay" role="dialog" aria-modal="true" aria-labelledby="fec-modal-title" onClick={onClose}>
      <div className="fec-modal" onClick={(e) => e.stopPropagation()}>
        <div className="fec-header">
          <div>
            <h3 id="fec-modal-title" className="fec-title">Find Existing Customer</h3>
            <p className="fec-subtitle">
              Search before registering. This prevents duplicate accounts across branches.
            </p>
          </div>
          <button type="button" className="fec-close" onClick={onClose} aria-label="Close modal">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>

        <div className="fec-body">
          <div className="fec-field fec-mobile-row">
            <label className="fec-label" htmlFor="fec-mobile">Mobile number</label>
            <div className="fec-icon-input">
              <span className="fec-icon-input__icon" aria-hidden="true">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z" />
                </svg>
              </span>
              <input
                id="fec-mobile"
                type="tel"
                inputMode="numeric"
                maxLength={11}
                className="fec-input"
                value={findQuery.phone}
                onChange={(e) => {
                  const digitsOnly = e.target.value.replace(/\D/g, '').slice(0, 11);
                  setFindQuery((prev) => ({ ...prev, phone: digitsOnly }));
                }}
                placeholder="09XXXXXXXXX"
              />
            </div>
          </div>

          <div className="fec-name-grid">
            <div className="fec-field">
              <label className="fec-label" htmlFor="fec-first-name">First name</label>
              <input
                id="fec-first-name"
                className="fec-input"
                value={findQuery.first_name}
                onChange={(e) => setFindQuery((prev) => ({ ...prev, first_name: e.target.value }))}
                placeholder="Juan"
              />
            </div>
            <div className="fec-field">
              <label className="fec-label" htmlFor="fec-middle-name">Middle name</label>
              <input
                id="fec-middle-name"
                className="fec-input"
                value={findQuery.middle_name}
                onChange={(e) => setFindQuery((prev) => ({ ...prev, middle_name: e.target.value }))}
                placeholder="Optional"
              />
            </div>
            <div className="fec-field">
              <label className="fec-label" htmlFor="fec-last-name">Last name</label>
              <input
                id="fec-last-name"
                className="fec-input"
                value={findQuery.last_name}
                onChange={(e) => setFindQuery((prev) => ({ ...prev, last_name: e.target.value }))}
                placeholder="Dela Cruz"
              />
            </div>
          </div>

          <button className="fec-search-btn" type="button" disabled={findLoading} onClick={runFindLookup}>
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <circle cx="11" cy="11" r="8" />
              <line x1="21" y1="21" x2="16.65" y2="16.65" />
            </svg>
            {findLoading ? 'Searching…' : 'Search'}
          </button>

          {lookupSummary === 'no_match' ? (
            <EmptyState
              title="No existing customer found"
              description="Registration can proceed with your assigned branch and territory."
            />
          ) : null}

          {lookupSummary === 'exact' && exactSameBranch ? (
            <>
              <div className="fec-alert" role="alert">
                <span className="fec-alert__icon" aria-hidden="true">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
                    <line x1="12" y1="9" x2="12" y2="13" />
                    <line x1="12" y1="17" x2="12.01" y2="17" />
                  </svg>
                </span>
                <div>
                  <p className="fec-alert__title">Exact match in your branch.</p>
                  <p className="fec-alert__text">Opening the existing customer profile — do not create a duplicate.</p>
                </div>
              </div>
              {exactMatches.filter((m) => m.same_branch).map((m) => (
                <MatchCard
                  key={m.customer_id}
                  match={m}
                  onOpen={() => openExistingProfile(m.customer_id)}
                />
              ))}
            </>
          ) : null}

          {lookupSummary === 'exact' && !exactSameBranch && exactCrossBranch ? (
            <>
              <div className="fec-alert" role="alert">
                <span className="fec-alert__icon" aria-hidden="true">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
                    <line x1="12" y1="9" x2="12" y2="13" />
                    <line x1="12" y1="17" x2="12.01" y2="17" />
                  </svg>
                </span>
                <div>
                  <p className="fec-alert__title">Customer already exists under another branch.</p>
                  <p className="fec-alert__text">Request a branch transfer — do not create another customer record.</p>
                </div>
              </div>
              {(transferTarget ? [transferTarget] : exactMatches.filter((m) => m.cross_branch || m.same_branch === false)).map((m) => (
                <MatchCard
                  key={m.customer_id}
                  match={m}
                  action={(
                    <button
                      className="button"
                      type="button"
                      disabled={transferBusy}
                      onClick={() => beginTransferRequest(m)}
                    >
                      Request Branch Transfer
                    </button>
                  )}
                />
              ))}
            </>
          ) : null}

          {lookupSummary === 'possible' ? (
            <>
              <div className="fec-alert" role="alert">
                <span className="fec-alert__icon" aria-hidden="true">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
                    <line x1="12" y1="9" x2="12" y2="13" />
                    <line x1="12" y1="17" x2="12.01" y2="17" />
                  </svg>
                </span>
                <div>
                  <p className="fec-alert__title">Possible matches found. Registration cannot continue.</p>
                  <p className="fec-alert__text">
                    Review the profile below — if this is the same person at another branch, use Request Branch Transfer. Do not create a duplicate.
                  </p>
                </div>
              </div>
              <div className="fec-table-card">
                <div className="fec-table-scroll">
                  <table className="fec-table">
                    <thead>
                      <tr>
                        <th>Name</th>
                        <th>Code</th>
                        <th>Mobile</th>
                        <th>Home Branch</th>
                        <th>Status</th>
                        <th>Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {possibleMatches.map((m) => {
                        const statusText = m.status || 'Active';
                        const statusLower = String(statusText).toLowerCase();
                        const pillMod = statusLower === 'active'
                          ? ''
                          : (statusLower.includes('pending') ? ' fec-status-pill--warn' : ' fec-status-pill--inactive');
                        return (
                          <tr key={m.customer_id}>
                            <td>{customerDisplayName(m)}</td>
                            <td>{m.customer_code || '—'}</td>
                            <td>{m.contact_phone_masked || m.contact_phone || '—'}</td>
                            <td>{m.branch_name || '—'}</td>
                            <td>
                              <span className={`fec-status-pill${pillMod}`}>
                                <span className="fec-status-dot" aria-hidden="true" />
                                {statusText}
                              </span>
                            </td>
                            <td>
                              <RowActionMenu
                                label={`Actions for ${customerDisplayName(m)}`}
                                items={[
                                  {
                                    key: 'view',
                                    label: 'View Profile',
                                    onSelect: () => viewPossibleProfile(m),
                                  },
                                  ...(isOtherBranchMatch(m, receivingBranchId) ? [{
                                    key: 'transfer',
                                    label: 'Request Branch Transfer',
                                    onSelect: () => beginTransferRequest(m),
                                  }] : []),
                                ]}
                              />
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          ) : null}
        </div>

        <div className="fec-footer">
          <button className="fec-btn-cancel" type="button" onClick={onClose}>Cancel</button>
          <button
            className="fec-btn-continue"
            type="button"
            disabled={!canContinue}
            onClick={continueToRegister}
            title={lookupSummary === 'possible' ? 'Clear possible matches before registering' : undefined}
          >
            Continue Registration
          </button>
        </div>
      </div>

      <PossibleMatchProfileDrawer
        open={profileOpen}
        loading={profileLoading}
        profile={profileData}
        showTransferAction={isOtherBranchMatch(profileData, receivingBranchId)}
        transferBusy={transferBusy}
        onRequestTransfer={(match) => {
          setProfileOpen(false);
          beginTransferRequest(match);
        }}
        onClose={() => {
          setProfileOpen(false);
          setProfileData(null);
        }}
      />

      <BranchTransferRequestForm
        open={transferFormOpen}
        match={transferFormMatch}
        receivingBranchId={receivingBranchId}
        receivingBranchLabel={receivingBranchLabel}
        mode={transferFormMode}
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
        onSubmit={submitTransferForm}
      />

      <BranchTransferProgressModal
        open={progressOpen}
        transferId={progressTransferId}
        showToast={showToast}
        onClose={() => {
          persistOpenTransferId(null);
          setProgressOpen(false);
        }}
        onOpenProfile={(customerId) => {
          persistOpenTransferId(null);
          setProgressOpen(false);
          openExistingProfile(customerId);
        }}
        onCorrectLocation={(transfer) => {
          setResubmitTransfer(transfer);
          setTransferFormMatch({
            customer_id: transfer.customer_id,
            customer_code: transfer.customer_code,
            first_name: transfer.first_name,
            last_name: transfer.last_name,
            branch_name: transfer.source_branch_name,
          });
          setTransferFormMode('resubmit');
          setProgressOpen(false);
          setTransferFormOpen(true);
        }}
      />
    </div>
  );
}
