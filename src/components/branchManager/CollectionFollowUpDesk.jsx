import { useEffect, useMemo, useRef, useState } from 'react';
import { EmptyState } from '../shared/EmptyState';
import { StatusBadge } from '../StatusBadge';
import { RowActionMenu } from '../shared/RowActionMenu';
import { useDialogA11y } from '../../hooks/useDialogA11y.js';
import { formatCurrency, formatDisplayDate, formatDisplayDateTime } from '../../utils/formatters.js';
import {
  CASE_DECISION,
  CASE_DECISION_MENU_LABELS,
  CLOSING_REASONS,
  cleanVisitOutcomeRemarks,
  collectionCaseAgeLabel,
  collectionCaseReasonLabel,
  collectionCaseStatusLabel,
  followUpReasonLabel,
  reportPhotoSrc,
} from '../../utils/fieldActivityReports.js';
import {
  acknowledgeCollectionFollowUp,
  getBranchCustomerById,
  resolveCollectionFollowUp,
} from '../../api/branchManagerService.js';

function manilaToday() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function parseRevisionHistory(raw) {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

function decisionActionLabel(action) {
  return CASE_DECISION_MENU_LABELS[action] || String(action || '').replace(/_/g, ' ');
}

function allowedDecisionList(row) {
  const list = Array.isArray(row?.allowed_decisions) ? row.allowed_decisions : [];
  return list
    .map((item) => String(item || '').trim())
    .filter((item) => Object.values(CASE_DECISION).includes(item));
}

function needsDisputeBalance(row, action) {
  return String(row?.reason_group || '') === 'dispute'
    && String(row?.follow_up_reason || '') === 'dispute_hold'
    && [CASE_DECISION.RETURN_VISIT, CASE_DECISION.SEND_COLLECTOR, CASE_DECISION.CLOSE].includes(action);
}

function CaseDecisionForm({
  action,
  row,
  branchCollectors = [],
  note,
  setNote,
  visitDate,
  setVisitDate,
  reviewBy,
  setReviewBy,
  collectorId,
  setCollectorId,
  closingReason,
  setClosingReason,
  balanceChecked,
  setBalanceChecked,
  busy,
}) {
  const today = manilaToday();
  const showBalance = needsDisputeBalance(row, action) || String(row?.reason_group || '') === 'dispute';

  return (
    <div className="flex flex-col gap-3">
      {action === CASE_DECISION.RETURN_VISIT ? (
        <label className="form-group" style={{ display: 'block' }}>
          <span>Return visit date<span className="required">*</span></span>
          <input
            type="date"
            className="filter-input"
            value={visitDate}
            min={today}
            disabled={busy}
            onChange={(e) => setVisitDate(e.target.value)}
          />
        </label>
      ) : null}

      {action === CASE_DECISION.SEND_COLLECTOR ? (
        <>
          <label className="form-group" style={{ display: 'block' }}>
            <span>Collector<span className="required">*</span></span>
            <select
              className="filter-select"
              value={collectorId}
              disabled={busy}
              onChange={(e) => setCollectorId(e.target.value)}
            >
              <option value="">Select collector</option>
              {branchCollectors.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
          </label>
          <label className="form-group" style={{ display: 'block' }}>
            <span>Visit date (optional)</span>
            <input
              type="date"
              className="filter-input"
              value={visitDate}
              min={today}
              disabled={busy}
              onChange={(e) => setVisitDate(e.target.value)}
            />
          </label>
        </>
      ) : null}

      {action === CASE_DECISION.HOLD ? (
        <label className="form-group" style={{ display: 'block' }}>
          <span>Review by<span className="required">*</span></span>
          <input
            type="date"
            className="filter-input"
            value={reviewBy}
            min={today}
            disabled={busy}
            onChange={(e) => setReviewBy(e.target.value)}
          />
        </label>
      ) : null}

      {action === CASE_DECISION.CLOSE ? (
        <label className="form-group" style={{ display: 'block' }}>
          <span>Closing reason<span className="required">*</span></span>
          <select
            className="filter-select"
            value={closingReason}
            disabled={busy}
            onChange={(e) => setClosingReason(e.target.value)}
          >
            <option value="">Select reason</option>
            {CLOSING_REASONS.map((reason) => (
              <option key={reason} value={reason}>{reason}</option>
            ))}
          </select>
        </label>
      ) : null}

      {showBalance ? (
        <label className="flex items-start gap-2" style={{ fontSize: '0.9rem' }}>
          <input
            type="checkbox"
            checked={balanceChecked}
            disabled={busy}
            onChange={(e) => setBalanceChecked(e.target.checked)}
            style={{ marginTop: 3 }}
          />
          <span>
            Balance checked
            {needsDisputeBalance(row, action) ? <span className="required">*</span> : null}
          </span>
        </label>
      ) : null}

      <label className="form-group" style={{ display: 'block' }}>
        <span>
          {String(row?.reason_group || '') === 'dispute' ? 'Note' : 'Note'}
          <span className="required">*</span>
        </span>
        <textarea
          rows={3}
          className="input"
          value={note}
          disabled={busy}
          onChange={(e) => setNote(e.target.value)}
          placeholder={
            String(row?.reason_group || '') === 'dispute'
              ? 'Dispute note for the audit log'
              : 'Required decision note for the audit log'
          }
        />
      </label>
    </div>
  );
}

function isDecisionFormValid({ action, note, visitDate, reviewBy, collectorId, closingReason, balanceChecked, row }) {
  if (!action || !String(note || '').trim()) return false;
  if (action === CASE_DECISION.RETURN_VISIT && !visitDate) return false;
  if (action === CASE_DECISION.SEND_COLLECTOR && !collectorId) return false;
  if (action === CASE_DECISION.HOLD && !reviewBy) return false;
  if (action === CASE_DECISION.CLOSE && !closingReason) return false;
  if (needsDisputeBalance(row, action) && !balanceChecked) return false;
  return true;
}

function CaseSidePanel({
  open,
  row,
  action,
  setAction,
  branchCollectors,
  navigate,
  opsBase,
  customerSummary,
  busy,
  note,
  setNote,
  visitDate,
  setVisitDate,
  reviewBy,
  setReviewBy,
  collectorId,
  setCollectorId,
  closingReason,
  setClosingReason,
  balanceChecked,
  setBalanceChecked,
  onClose,
  onSubmit,
  onPhotoPreview,
  confirmation,
  onClearConfirmation,
  onOpenDispatchDate,
}) {
  const panelRef = useRef(null);
  useDialogA11y({
    active: open,
    containerRef: panelRef,
    onClose: () => {
      if (!busy) onClose?.();
    },
  });

  if (!open || !row) return null;

  const allowed = allowedDecisionList(row);
  const remarks = cleanVisitOutcomeRemarks(row.remarks) || String(row.remarks || '').trim();
  const photo = reportPhotoSrc(row.photo);
  const history = parseRevisionHistory(row.revision_history_json);
  const formValid = action
    ? isDecisionFormValid({
      action,
      note,
      visitDate,
      reviewBy,
      collectorId,
      closingReason,
      balanceChecked,
      row,
    })
    : false;

  return (
    <div
      className="drawer-overlay"
      role="presentation"
      onClick={() => {
        if (!busy) onClose?.();
      }}
    >
      <aside
        ref={panelRef}
        className="invoice-review-drawer"
        role="dialog"
        aria-modal="true"
        aria-labelledby="follow-up-case-title"
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="invoice-review-drawer__header">
          <div>
            <h3 id="follow-up-case-title" style={{ margin: 0 }}>
              {row.customer_name || 'Customer'}
            </h3>
            <p className="muted" style={{ margin: '4px 0 0' }}>
              {row.customer_code || `#${row.customer_id}`}
              {' · '}
              {collectionCaseReasonLabel(row)}
            </p>
          </div>
          <button
            type="button"
            className="button ghost"
            disabled={busy}
            onClick={onClose}
            aria-label="Close case panel"
          >
            Close
          </button>
        </div>

        <div className="invoice-review-drawer__body">
          {confirmation ? (
            <div className="invoice-review-section">
              <div className="invoice-review-warning" role="status">
                <strong>{confirmation.title}</strong>
                <p style={{ margin: '6px 0 0' }}>{confirmation.message}</p>
                {confirmation.dispatchDate ? (
                  <button
                    type="button"
                    className="button"
                    style={{ marginTop: 10, minHeight: 40 }}
                    onClick={() => onOpenDispatchDate?.(confirmation.dispatchDate)}
                  >
                    Open dispatch for {formatDisplayDate(confirmation.dispatchDate)}
                  </button>
                ) : null}
                <button
                  type="button"
                  className="button ghost"
                  style={{ marginTop: 8, minHeight: 36 }}
                  onClick={onClearConfirmation}
                >
                  Dismiss
                </button>
              </div>
            </div>
          ) : null}

          <div className="invoice-review-section">
            <h4>Case</h4>
            <dl style={{ margin: 0, display: 'grid', gap: 8 }}>
              <div>
                <dt className="muted" style={{ fontSize: '0.8rem' }}>Status</dt>
                <dd style={{ margin: 0 }}>
                  <StatusBadge status={collectionCaseStatusLabel(row)} />
                </dd>
              </div>
              <div>
                <dt className="muted" style={{ fontSize: '0.8rem' }}>Collector</dt>
                <dd style={{ margin: 0 }}>{row.collector_name || '—'}</dd>
              </div>
              <div>
                <dt className="muted" style={{ fontSize: '0.8rem' }}>Recorded</dt>
                <dd style={{ margin: 0 }}>{formatDisplayDateTime(row.created_at)}</dd>
              </div>
              {row.review_by ? (
                <div>
                  <dt className="muted" style={{ fontSize: '0.8rem' }}>Review by</dt>
                  <dd style={{ margin: 0 }}>{formatDisplayDate(row.review_by)}</dd>
                </div>
              ) : null}
            </dl>
          </div>

          <div className="invoice-review-section">
            <h4>Remarks</h4>
            <p style={{ margin: 0, whiteSpace: 'pre-wrap' }}>
              {remarks || '—'}
            </p>
          </div>

          {photo ? (
            <div className="invoice-review-section">
              <h4>Photo</h4>
              <button
                type="button"
                className="button ghost"
                style={{ padding: 0, minHeight: 0, border: 0 }}
                onClick={() => onPhotoPreview?.({
                  src: photo,
                  title: `${row.customer_name || 'Customer'} evidence`,
                })}
              >
                <img
                  src={photo}
                  alt="Evidence"
                  style={{
                    width: '100%',
                    maxHeight: 220,
                    objectFit: 'cover',
                    borderRadius: 8,
                    border: '1px solid var(--border, #E2E8F0)',
                    display: 'block',
                  }}
                />
              </button>
            </div>
          ) : null}

          <div className="invoice-review-section">
            <h4>Account</h4>
            {customerSummary?.loading ? (
              <p className="muted" style={{ margin: 0 }}>Loading balance…</p>
            ) : (
              <p style={{ margin: 0 }}>
                Outstanding:{' '}
                <strong>
                  {customerSummary?.outstanding != null
                    ? formatCurrency(customerSummary.outstanding)
                    : '—'}
                </strong>
                {row.customer_id && navigate && opsBase ? (
                  <>
                    {' · '}
                    <button
                      type="button"
                      className="button ghost"
                      style={{ minHeight: 32, padding: '0 6px' }}
                      onClick={() => navigate(`${opsBase}/customers/${row.customer_id}`)}
                    >
                      Open customer
                    </button>
                  </>
                ) : null}
              </p>
            )}
          </div>

          <div className="invoice-review-section">
            <h4>Decision</h4>
            {!allowed.length ? (
              <p className="muted" style={{ margin: 0 }}>No decisions available for this case.</p>
            ) : (
              <>
                <div className="flex flex-wrap gap-2" style={{ marginBottom: 12 }}>
                  {allowed.map((key) => (
                    <button
                      key={key}
                      type="button"
                      className={action === key ? 'button' : 'button secondary'}
                      style={{ minHeight: 36 }}
                      disabled={busy}
                      onClick={() => setAction(key)}
                    >
                      {decisionActionLabel(key)}
                    </button>
                  ))}
                </div>
                {action ? (
                  <CaseDecisionForm
                    action={action}
                    row={row}
                    branchCollectors={branchCollectors}
                    note={note}
                    setNote={setNote}
                    visitDate={visitDate}
                    setVisitDate={setVisitDate}
                    reviewBy={reviewBy}
                    setReviewBy={setReviewBy}
                    collectorId={collectorId}
                    setCollectorId={setCollectorId}
                    closingReason={closingReason}
                    setClosingReason={setClosingReason}
                    balanceChecked={balanceChecked}
                    setBalanceChecked={setBalanceChecked}
                    busy={busy}
                  />
                ) : (
                  <p className="muted" style={{ margin: 0 }}>
                    Choose a decision above, or use the row menu.
                  </p>
                )}
              </>
            )}
          </div>

          <div className="invoice-review-section">
            <h4>Timeline</h4>
            {history.length ? (
              <ol style={{ margin: 0, paddingLeft: 18 }}>
                {history.map((event, idx) => (
                  <li key={`${event.at || idx}-${event.action || 'event'}`} style={{ marginBottom: 8 }}>
                    <strong>{decisionActionLabel(event.action) || event.action || 'Update'}</strong>
                    {event.at ? (
                      <span className="muted"> · {formatDisplayDateTime(event.at)}</span>
                    ) : null}
                    {event.note ? (
                      <div style={{ whiteSpace: 'pre-wrap' }}>{event.note}</div>
                    ) : null}
                  </li>
                ))}
              </ol>
            ) : (
              <p className="muted" style={{ margin: 0 }}>No decision history yet.</p>
            )}
          </div>
        </div>

        {action && !confirmation ? (
          <div className="invoice-review-drawer__footer">
            <button
              type="button"
              className="button ghost"
              disabled={busy}
              onClick={onClose}
            >
              Cancel
            </button>
            <button
              type="button"
              className="button"
              disabled={busy || !formValid}
              onClick={onSubmit}
            >
              {busy ? 'Saving…' : 'Save decision'}
            </button>
          </div>
        ) : null}
      </aside>
    </div>
  );
}

function CaseTable({
  rows,
  emptyTitle,
  emptyDescription,
  collectorsById,
  busyId,
  onOpenCase,
  onMenuAction,
  navigate,
  opsBase,
}) {
  if (!rows.length) {
    return (
      <EmptyState
        title={emptyTitle}
        description={emptyDescription}
      />
    );
  }

  return (
    <div className="corvex-table-wrapper">
      <table className="corvex-table">
        <thead>
          <tr>
            <th>Customer</th>
            <th>Reason</th>
            <th>Collector</th>
            <th>Recorded</th>
            <th>Status</th>
            <th>Age</th>
            <th>Actions</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const allowed = allowedDecisionList(row);
            const menuItems = [
              {
                key: 'view',
                label: 'View case',
                onSelect: () => onOpenCase(row, null),
              },
              ...allowed.map((key) => ({
                key,
                label: decisionActionLabel(key),
                danger: key === CASE_DECISION.CLOSE,
                onSelect: () => onMenuAction(row, key),
              })),
              row.customer_id && navigate && opsBase
                ? {
                  key: 'customer',
                  label: 'Open customer',
                  onSelect: () => navigate(`${opsBase}/customers/${row.customer_id}`),
                }
                : null,
            ];
            return (
              <tr key={row.report_id}>
                <td>
                  <strong>{row.customer_name || 'Customer'}</strong>
                  <div className="muted" style={{ fontSize: '0.8rem' }}>
                    {row.customer_code || `#${row.customer_id}`}
                  </div>
                </td>
                <td>{collectionCaseReasonLabel(row)}</td>
                <td>{row.collector_name || '—'}</td>
                <td>{formatDisplayDateTime(row.created_at)}</td>
                <td>
                  <StatusBadge
                    status={collectionCaseStatusLabel(row, { collectorNameById: collectorsById })}
                  />
                </td>
                <td>{collectionCaseAgeLabel(row.created_at)}</td>
                <td className="table-actions" onClick={(e) => e.stopPropagation()}>
                  <RowActionMenu
                    label={`Case actions for ${row.customer_name || 'customer'}`}
                    items={menuItems}
                    disabled={busyId === row.report_id}
                  />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/**
 * Branch-wide Needs decision + On hold + Waiting desk (Collector Dispatch).
 * Decisions stay manual — Confirm & Publish is never auto-triggered.
 */
export function CollectionFollowUpDesk({
  deskTab,
  needsDecisionRows = [],
  onHoldRows = [],
  waitingFollowUpRows = [],
  branchCollectors = [],
  navigate,
  opsBase,
  showToast,
  onChanged,
  onDispatchDateChange,
}) {
  const [busyId, setBusyId] = useState(null);
  const [photoPreview, setPhotoPreview] = useState(null);
  const [panelRow, setPanelRow] = useState(null);
  const [panelAction, setPanelAction] = useState(null);
  const [note, setNote] = useState('');
  const [visitDate, setVisitDate] = useState('');
  const [reviewBy, setReviewBy] = useState('');
  const [collectorId, setCollectorId] = useState('');
  const [closingReason, setClosingReason] = useState('');
  const [balanceChecked, setBalanceChecked] = useState(false);
  const [customerSummary, setCustomerSummary] = useState({ loading: false, outstanding: null });
  const [confirmation, setConfirmation] = useState(null);

  const collectorsById = useMemo(
    () => new Map((branchCollectors || []).map((c) => [String(c.id), c.name])),
    [branchCollectors]
  );

  useEffect(() => {
    let cancelled = false;
    async function loadCustomer() {
      const customerId = panelRow?.customer_id;
      if (!customerId) {
        setCustomerSummary({ loading: false, outstanding: null });
        return;
      }
      setCustomerSummary({ loading: true, outstanding: null });
      const res = await getBranchCustomerById(customerId);
      if (cancelled) return;
      const data = res?.data || null;
      const outstanding = data?.outstandingBalance
        ?? data?.outstanding_balance
        ?? data?.balance
        ?? null;
      setCustomerSummary({
        loading: false,
        outstanding: outstanding != null ? Number(outstanding) : null,
      });
    }
    loadCustomer();
    return () => { cancelled = true; };
  }, [panelRow?.customer_id]);

  function resetFormFields(action = null) {
    setNote('');
    setVisitDate(action === CASE_DECISION.RETURN_VISIT ? manilaToday() : '');
    setReviewBy(action === CASE_DECISION.HOLD ? manilaToday() : '');
    setCollectorId('');
    setClosingReason('');
    setBalanceChecked(Boolean(panelRow?.balance_checked));
  }

  async function acknowledgeRow(row) {
    const reportId = Number(row?.report_id);
    if (!reportId) return null;
    if (row.acknowledged_at) return row;
    setBusyId(reportId);
    const res = await acknowledgeCollectionFollowUp(reportId);
    setBusyId(null);
    if (!res.success) {
      showToast?.(res.message || 'Could not acknowledge follow-up.', 'error');
      return null;
    }
    const next = {
      ...row,
      acknowledged_at: res.data?.acknowledgedAt || new Date().toISOString(),
      acknowledged_by: res.data?.acknowledgedBy ?? row.acknowledged_by,
      review_badge: 'Acknowledged',
    };
    await onChanged?.();
    return next;
  }

  function openCase(row, action = null) {
    setConfirmation(null);
    setPanelRow(row);
    setPanelAction(action);
    setNote('');
    setVisitDate(action === CASE_DECISION.RETURN_VISIT ? manilaToday() : '');
    setReviewBy(action === CASE_DECISION.HOLD ? manilaToday() : '');
    setCollectorId('');
    setClosingReason('');
    setBalanceChecked(Boolean(row?.balance_checked));
  }

  async function openMenuAction(row, action) {
    const acked = await acknowledgeRow(row);
    if (!acked && !row.acknowledged_at) return;
    openCase(acked || row, action);
  }

  function closePanel() {
    if (busyId) return;
    setPanelRow(null);
    setPanelAction(null);
    setConfirmation(null);
    resetFormFields();
  }

  async function submitDecision() {
    const reportId = Number(panelRow?.report_id);
    const action = panelAction;
    if (!reportId || !action || busyId) return;
    if (!isDecisionFormValid({
      action,
      note,
      visitDate,
      reviewBy,
      collectorId,
      closingReason,
      balanceChecked,
      row: panelRow,
    })) {
      showToast?.('Complete the required fields before saving.', 'error');
      return;
    }

    setBusyId(reportId);
    const body = {
      action,
      note: note.trim(),
    };
    if (action === CASE_DECISION.RETURN_VISIT) {
      body.next_visit_date = visitDate;
    }
    if (action === CASE_DECISION.SEND_COLLECTOR) {
      body.assignee_collector_id = Number(collectorId);
      if (visitDate) body.next_visit_date = visitDate;
    }
    if (action === CASE_DECISION.HOLD) {
      body.review_by = reviewBy;
    }
    if (action === CASE_DECISION.CLOSE) {
      body.closing_reason = closingReason;
    }
    if (balanceChecked || needsDisputeBalance(panelRow, action)) {
      body.balance_checked = Boolean(balanceChecked);
    }

    const res = await resolveCollectionFollowUp(reportId, body);
    setBusyId(null);
    if (!res.success) {
      showToast?.(res.message || 'Could not save follow-up decision.', 'error');
      return;
    }

    const data = res.data || {};
    const dispatchDateNext = data.nextVisitDate || null;
    let nextStep = res.message || 'Decision saved. Confirm & Publish stays manual.';
    if (action === CASE_DECISION.RETURN_VISIT && dispatchDateNext) {
      nextStep = `Return visit set for ${formatDisplayDate(dispatchDateNext)}. Publish the collector route when ready.`;
    } else if (action === CASE_DECISION.SEND_COLLECTOR && dispatchDateNext) {
      const name = collectorsById.get(String(data.assigneeCollectorId || collectorId))
        || `collector #${data.assigneeCollectorId || collectorId}`;
      nextStep = `Sent to ${name} for ${formatDisplayDate(dispatchDateNext)}. Publish manually when ready.`;
    } else if (action === CASE_DECISION.HOLD && data.reviewBy) {
      nextStep = `Held until ${formatDisplayDate(data.reviewBy)}. Case moved to On hold.`;
    } else if (action === CASE_DECISION.CLOSE) {
      nextStep = `Case closed (${data.closingReason || closingReason}).`;
    }

    setConfirmation({
      title: 'Decision saved',
      message: nextStep,
      dispatchDate: [CASE_DECISION.RETURN_VISIT, CASE_DECISION.SEND_COLLECTOR].includes(action)
        ? dispatchDateNext
        : null,
    });
    setPanelAction(null);
    showToast?.(res.message || 'Follow-up decision saved.', 'success');
    await onChanged?.();
  }

  return (
    <>
      {deskTab === 'needs_decision' ? (
        <CaseTable
          rows={needsDecisionRows}
          emptyTitle="No cases need a decision"
          emptyDescription="Refused, dispute, and 3× Not Available outcomes appear here until you decide."
          collectorsById={collectorsById}
          busyId={busyId}
          onOpenCase={openCase}
          onMenuAction={openMenuAction}
          navigate={navigate}
          opsBase={opsBase}
        />
      ) : null}

      {deskTab === 'on_hold' ? (
        <CaseTable
          rows={onHoldRows}
          emptyTitle="No cases on hold"
          emptyDescription="Held dispute cases wait here until you return, send another collector, or close."
          collectorsById={collectorsById}
          busyId={busyId}
          onOpenCase={openCase}
          onMenuAction={openMenuAction}
          navigate={navigate}
          opsBase={opsBase}
        />
      ) : null}

      {deskTab === 'waiting_follow_up' ? (
        waitingFollowUpRows.length ? (
          <div className="corvex-table-wrapper">
            <table className="corvex-table">
              <thead>
                <tr>
                  <th>Customer</th>
                  <th>Reason</th>
                  <th>Return date</th>
                  <th>Promised amount</th>
                  <th>Recorded by</th>
                  <th>Recorded on</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {waitingFollowUpRows.map((row) => (
                  <tr key={row.report_id}>
                    <td>
                      <strong>{row.customer_name || 'Customer'}</strong>
                      <div className="muted" style={{ fontSize: '0.8rem' }}>
                        {row.customer_code || `#${row.customer_id}`}
                      </div>
                    </td>
                    <td>
                      {row.follow_up_reason === 'retry'
                        ? `Retry (${Number(row.not_available_count) || 1} of 3)`
                        : followUpReasonLabel(row.follow_up_reason)}
                    </td>
                    <td>{row.next_visit_date ? formatDisplayDate(row.next_visit_date) : '—'}</td>
                    <td>
                      {row.promised_amount != null && Number(row.promised_amount) > 0
                        ? formatCurrency(row.promised_amount)
                        : '—'}
                    </td>
                    <td>{row.recorded_by_name || row.collector_name || '—'}</td>
                    <td>{formatDisplayDateTime(row.created_at)}</td>
                    <td className="table-actions">
                      <RowActionMenu
                        label={`Actions for ${row.customer_name || 'customer'}`}
                        items={[
                          {
                            key: 'far',
                            label: 'View FAR',
                            onSelect: () => navigate(`${opsBase}/field-activity-reports/${row.report_id}`),
                          },
                          row.customer_id
                            ? {
                              key: 'customer',
                              label: 'Open customer',
                              onSelect: () => navigate(`${opsBase}/customers/${row.customer_id}`),
                            }
                            : null,
                        ]}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="muted" style={{ marginTop: 8, fontSize: '0.82rem' }}>
              These customers stay out of Recommended until the return date — across all collectors.
            </p>
          </div>
        ) : (
          <EmptyState
            title="No customers waiting on follow-up"
            description="Open PTP, Not Available retries, and return visits with a future next-visit date are listed here."
          />
        )
      ) : null}

      <CaseSidePanel
        open={Boolean(panelRow)}
        row={panelRow}
        action={panelAction}
        setAction={(next) => {
          setPanelAction(next);
          setVisitDate(next === CASE_DECISION.RETURN_VISIT ? (visitDate || manilaToday()) : visitDate);
          setReviewBy(next === CASE_DECISION.HOLD ? (reviewBy || manilaToday()) : reviewBy);
          setConfirmation(null);
        }}
        branchCollectors={branchCollectors}
        navigate={navigate}
        opsBase={opsBase}
        customerSummary={customerSummary}
        busy={Boolean(busyId)}
        note={note}
        setNote={setNote}
        visitDate={visitDate}
        setVisitDate={setVisitDate}
        reviewBy={reviewBy}
        setReviewBy={setReviewBy}
        collectorId={collectorId}
        setCollectorId={setCollectorId}
        closingReason={closingReason}
        setClosingReason={setClosingReason}
        balanceChecked={balanceChecked}
        setBalanceChecked={setBalanceChecked}
        onClose={closePanel}
        onSubmit={submitDecision}
        onPhotoPreview={setPhotoPreview}
        confirmation={confirmation}
        onClearConfirmation={() => {
          setConfirmation(null);
          closePanel();
        }}
        onOpenDispatchDate={(date) => {
          if (onDispatchDateChange) onDispatchDateChange(date);
          else if (navigate && opsBase) {
            const params = new URLSearchParams();
            params.set('date', date);
            navigate(`${opsBase}/field-operations/collectors?${params.toString()}`);
          }
          closePanel();
        }}
      />

      {photoPreview ? (
        <div
          className="modal-overlay modal-overlay--elevated"
          role="dialog"
          aria-modal="true"
          aria-label={photoPreview.title || 'Photo preview'}
          onClick={() => setPhotoPreview(null)}
        >
          <div
            className="modal-content"
            style={{ maxWidth: 720, padding: 16 }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h3 style={{ margin: 0 }}>{photoPreview.title || 'Photo preview'}</h3>
              <button type="button" className="button ghost" onClick={() => setPhotoPreview(null)}>Close</button>
            </div>
            <img
              src={photoPreview.src}
              alt={photoPreview.title || 'Evidence'}
              style={{ width: '100%', maxHeight: '70vh', objectFit: 'contain', borderRadius: 8 }}
            />
          </div>
        </div>
      ) : null}
    </>
  );
}

/** Decision actions for a single open BM follow-up on FAR detail. */
export function CollectionFollowUpDetailActions({
  report,
  branchCollectors = [],
  showToast,
  onChanged,
}) {
  const [busy, setBusy] = useState(false);
  const [action, setAction] = useState(null);
  const [note, setNote] = useState('');
  const [visitDate, setVisitDate] = useState('');
  const [reviewBy, setReviewBy] = useState('');
  const [collectorId, setCollectorId] = useState('');
  const [closingReason, setClosingReason] = useState('');
  const [balanceChecked, setBalanceChecked] = useState(Boolean(report?.balance_checked));

  const allowed = useMemo(() => {
    const fromRow = allowedDecisionList(report);
    if (fromRow.length) return fromRow;
    // FAR detail may lack allowed_decisions — mirror dispute/hold defaults safely.
    if (String(report?.follow_up_reason || '') === 'dispute_hold') {
      return [CASE_DECISION.RETURN_VISIT, CASE_DECISION.SEND_COLLECTOR, CASE_DECISION.CLOSE];
    }
    if (String(report?.reason_group || '') === 'dispute'
      || /denies debt|disputes amount/i.test(String(report?.remarks || ''))) {
      return [CASE_DECISION.HOLD];
    }
    return [
      CASE_DECISION.RETURN_VISIT,
      CASE_DECISION.SEND_COLLECTOR,
      CASE_DECISION.HOLD,
      CASE_DECISION.CLOSE,
    ];
  }, [report]);

  async function acknowledgeNow() {
    if (!report?.report_id || busy || report.acknowledged_at) return report;
    setBusy(true);
    const res = await acknowledgeCollectionFollowUp(report.report_id);
    setBusy(false);
    if (!res.success) {
      showToast?.(res.message || 'Could not acknowledge follow-up.', 'error');
      return null;
    }
    showToast?.(res.message || 'Marked seen — decision still open.', 'success');
    await onChanged?.();
    return { ...report, acknowledged_at: res.data?.acknowledgedAt || new Date().toISOString() };
  }

  async function openDecision(nextAction) {
    const acked = await acknowledgeNow();
    if (!acked && !report.acknowledged_at) return;
    setAction(nextAction);
    setNote('');
    setVisitDate(nextAction === CASE_DECISION.RETURN_VISIT ? manilaToday() : '');
    setReviewBy(nextAction === CASE_DECISION.HOLD ? manilaToday() : '');
    setCollectorId('');
    setClosingReason('');
    setBalanceChecked(Boolean(report?.balance_checked));
  }

  async function submitDecision() {
    if (!action || !report?.report_id || busy) return;
    if (!isDecisionFormValid({
      action,
      note,
      visitDate,
      reviewBy,
      collectorId,
      closingReason,
      balanceChecked,
      row: report,
    })) {
      showToast?.('Complete the required fields before saving.', 'error');
      return;
    }
    setBusy(true);
    const body = { action, note: note.trim() };
    if (action === CASE_DECISION.RETURN_VISIT) body.next_visit_date = visitDate;
    if (action === CASE_DECISION.SEND_COLLECTOR) {
      body.assignee_collector_id = Number(collectorId);
      if (visitDate) body.next_visit_date = visitDate;
    }
    if (action === CASE_DECISION.HOLD) body.review_by = reviewBy;
    if (action === CASE_DECISION.CLOSE) body.closing_reason = closingReason;
    if (balanceChecked || needsDisputeBalance(report, action)) {
      body.balance_checked = Boolean(balanceChecked);
    }
    const res = await resolveCollectionFollowUp(report.report_id, body);
    setBusy(false);
    if (!res.success) {
      showToast?.(res.message || 'Could not save follow-up decision.', 'error');
      return;
    }
    const dispatchDateNext = res.data?.nextVisitDate || null;
    const nextVisit = dispatchDateNext ? formatDisplayDate(dispatchDateNext) : null;
    showToast?.(
      nextVisit
        ? `${res.message || 'Decision saved.'} Next visit ${nextVisit}.`
        : (res.message || 'Follow-up decision saved.'),
      'success'
    );
    setAction(null);
    setNote('');
    await onChanged?.();
  }

  const formValid = action
    ? isDecisionFormValid({
      action,
      note,
      visitDate,
      reviewBy,
      collectorId,
      closingReason,
      balanceChecked,
      row: report,
    })
    : false;

  return (
    <div style={{ marginTop: 12 }}>
      <div className="flex flex-wrap gap-2">
        {!report.acknowledged_at ? (
          <button
            className="button secondary"
            type="button"
            style={{ minHeight: 44 }}
            disabled={busy}
            onClick={acknowledgeNow}
          >
            Mark seen
          </button>
        ) : null}
        {allowed.map((key) => (
          <button
            key={key}
            className={action === key ? 'button' : 'button secondary'}
            type="button"
            style={{ minHeight: 44 }}
            disabled={busy}
            onClick={() => openDecision(key)}
          >
            {decisionActionLabel(key)}
          </button>
        ))}
      </div>

      {action ? (
        <div
          className="panel"
          style={{
            marginTop: 12,
            padding: 12,
            border: '1px solid var(--border, #E2E8F0)',
            borderRadius: 8,
          }}
        >
          <h4 style={{ marginTop: 0 }}>{decisionActionLabel(action)}</h4>
          <CaseDecisionForm
            action={action}
            row={report}
            branchCollectors={branchCollectors}
            note={note}
            setNote={setNote}
            visitDate={visitDate}
            setVisitDate={setVisitDate}
            reviewBy={reviewBy}
            setReviewBy={setReviewBy}
            collectorId={collectorId}
            setCollectorId={setCollectorId}
            closingReason={closingReason}
            setClosingReason={setClosingReason}
            balanceChecked={balanceChecked}
            setBalanceChecked={setBalanceChecked}
            busy={busy}
          />
          <div className="flex flex-wrap gap-2" style={{ marginTop: 12 }}>
            <button
              type="button"
              className="button ghost"
              disabled={busy}
              onClick={() => setAction(null)}
            >
              Cancel
            </button>
            <button
              type="button"
              className="button"
              disabled={busy || !formValid}
              onClick={submitDecision}
            >
              {busy ? 'Saving…' : 'Save decision'}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
