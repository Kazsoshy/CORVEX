import { useState } from 'react';
import { ConfirmModal } from '../shared/ConfirmModal';
import { EmptyState } from '../shared/EmptyState';
import { StatusBadge } from '../StatusBadge';
import { formatCurrency, formatDisplayDate, formatDisplayDateTime } from '../../utils/formatters.js';
import { followUpReasonLabel } from '../../utils/fieldActivityReports.js';
import {
  acknowledgeCollectionFollowUp,
  resolveCollectionFollowUp,
} from '../../api/branchManagerService.js';

function ExpandableRemarks({ text }) {
  const [expanded, setExpanded] = useState(false);
  const value = String(text || '').trim();
  if (!value) return <span className="muted">—</span>;
  const long = value.length > 120 || value.includes('\n');
  return (
    <div style={{ maxWidth: 280 }}>
      <div style={{
        whiteSpace: expanded ? 'pre-wrap' : 'nowrap',
        overflow: expanded ? 'visible' : 'hidden',
        textOverflow: expanded ? 'clip' : 'ellipsis',
      }}
      >
        {value}
      </div>
      {long ? (
        <button
          type="button"
          className="button ghost"
          style={{ minHeight: 28, padding: '0 6px', marginTop: 4, fontSize: '0.78rem' }}
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded ? 'Show less' : 'Show more'}
        </button>
      ) : null}
    </div>
  );
}

function manilaToday() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

/**
 * Branch-wide Needs decision + Waiting on follow-up desk (Collector Dispatch).
 * Decisions stay manual — Confirm & Publish is never auto-triggered.
 */
export function CollectionFollowUpDesk({
  deskTab,
  needsDecisionRows = [],
  waitingFollowUpRows = [],
  branchCollectors = [],
  navigate,
  opsBase,
  showToast,
  onChanged,
}) {
  const [busyId, setBusyId] = useState(null);
  const [photoPreview, setPhotoPreview] = useState(null);
  const [followUpAction, setFollowUpAction] = useState(null);
  const [followUpNote, setFollowUpNote] = useState('');
  const [followUpRetryDate, setFollowUpRetryDate] = useState('');
  const [followUpReassignCollectorId, setFollowUpReassignCollectorId] = useState('');

  async function acknowledgeRow(row) {
    const reportId = Number(row?.report_id);
    if (!reportId || busyId) return null;
    if (row.acknowledged_at) return row;
    setBusyId(reportId);
    const res = await acknowledgeCollectionFollowUp(reportId);
    setBusyId(null);
    if (!res.success) {
      showToast?.(res.message || 'Could not acknowledge follow-up.', 'error');
      return null;
    }
    await onChanged?.();
    return { ...row, acknowledged_at: res.data?.acknowledgedAt || new Date().toISOString() };
  }

  async function openDecision(row, action) {
    const acked = await acknowledgeRow(row);
    if (!acked && !row.acknowledged_at) return;
    setFollowUpAction({ ...(acked || row), action });
    setFollowUpNote('');
    setFollowUpRetryDate(action === 'retry_date' ? manilaToday() : '');
    setFollowUpReassignCollectorId('');
  }

  async function submitDecision() {
    const reportId = Number(followUpAction?.report_id);
    const action = followUpAction?.action;
    if (!reportId || !action) return;
    if (!String(followUpNote || '').trim()) {
      showToast?.('A note is required for Branch Manager follow-up decisions.', 'error');
      return;
    }
    if (action === 'retry_date' && !followUpRetryDate) {
      showToast?.('Provide a retry date.', 'error');
      return;
    }
    if (action === 'reassign_note' && !followUpReassignCollectorId) {
      showToast?.('Select a collector for reassignment.', 'error');
      return;
    }
    setBusyId(reportId);
    const res = await resolveCollectionFollowUp(reportId, {
      action,
      note: followUpNote.trim(),
      retry_date: action === 'retry_date' ? followUpRetryDate : undefined,
      reassign_collector_id: action === 'reassign_note' ? Number(followUpReassignCollectorId) : undefined,
    });
    setBusyId(null);
    if (!res.success) {
      showToast?.(res.message || 'Could not save follow-up decision.', 'error');
      return;
    }
    showToast?.(res.message || 'Follow-up decision saved.', 'success');
    setFollowUpAction(null);
    setFollowUpNote('');
    setFollowUpRetryDate('');
    setFollowUpReassignCollectorId('');
    await onChanged?.();
  }

  return (
    <>
      {deskTab === 'needs_decision' ? (
        needsDecisionRows.length ? (
          <div className="corvex-table-wrapper">
            <table className="corvex-table">
              <thead>
                <tr>
                  <th>Customer</th>
                  <th>Reason</th>
                  <th>Status</th>
                  <th>Collector</th>
                  <th>Recorded</th>
                  <th>Remarks</th>
                  <th>Photo</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {needsDecisionRows.map((row) => (
                  <tr key={row.report_id}>
                    <td>
                      <strong>{row.customer_name || 'Customer'}</strong>
                      <div className="muted" style={{ fontSize: '0.8rem' }}>
                        {row.customer_code || `#${row.customer_id}`}
                      </div>
                    </td>
                    <td>
                      <StatusBadge status={followUpReasonLabel(row.follow_up_reason)} />
                      <div className="muted" style={{ fontSize: '0.8rem' }}>{row.activity_type || '—'}</div>
                    </td>
                    <td>
                      <StatusBadge status={row.acknowledged_at ? 'Acknowledged' : 'New'} />
                      {row.acknowledged_by_name ? (
                        <div className="muted" style={{ fontSize: '0.78rem', marginTop: 4 }}>
                          {row.acknowledged_by_name}
                        </div>
                      ) : null}
                    </td>
                    <td>{row.collector_name || '—'}</td>
                    <td>{formatDisplayDateTime(row.created_at)}</td>
                    <td><ExpandableRemarks text={row.remarks} /></td>
                    <td>
                      {row.photo ? (
                        <button
                          type="button"
                          className="button ghost"
                          style={{ padding: 0, minHeight: 0, border: 0 }}
                          onClick={() => setPhotoPreview({
                            src: row.photo,
                            title: `${row.customer_name || 'Customer'} evidence`,
                          })}
                          title="Preview photo"
                        >
                          <img
                            src={row.photo}
                            alt="Evidence"
                            style={{ width: 48, height: 48, objectFit: 'cover', borderRadius: 6, display: 'block' }}
                          />
                        </button>
                      ) : '—'}
                    </td>
                    <td className="table-actions">
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                        <button
                          type="button"
                          className="button ghost"
                          style={{ minHeight: 36 }}
                          onClick={() => navigate(`${opsBase}/field-activity-reports/${row.report_id}`)}
                        >
                          View FAR
                        </button>
                        {!row.acknowledged_at ? (
                          <button
                            type="button"
                            className="button secondary"
                            style={{ minHeight: 36 }}
                            disabled={busyId === row.report_id}
                            onClick={() => acknowledgeRow(row)}
                          >
                            Acknowledge
                          </button>
                        ) : null}
                        <button
                          type="button"
                          className="button"
                          style={{ minHeight: 36 }}
                          disabled={busyId === row.report_id}
                          onClick={() => openDecision(row, 'retry_date')}
                        >
                          Set retry date
                        </button>
                        <button
                          type="button"
                          className="button secondary"
                          style={{ minHeight: 36 }}
                          disabled={busyId === row.report_id}
                          onClick={() => openDecision(row, 'reassign_note')}
                        >
                          Reassign
                        </button>
                        <button
                          type="button"
                          className="button"
                          style={{ minHeight: 36 }}
                          disabled={busyId === row.report_id}
                          onClick={() => openDecision(row, 'hold')}
                        >
                          Hold
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="muted" style={{ marginTop: 8, fontSize: '0.82rem' }}>
              Branch-wide queue across collectors. Acknowledge before deciding. Confirm &amp; Publish stays manual.
            </p>
          </div>
        ) : (
          <EmptyState
            title="No follow-ups need a decision"
            description="Refused, dispute, and 3× Not Available outcomes appear here until you set a retry date, reassign, or hold."
          />
        )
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
                      <button
                        type="button"
                        className="button ghost"
                        style={{ minHeight: 36 }}
                        onClick={() => navigate(`${opsBase}/field-activity-reports/${row.report_id}`)}
                      >
                        View FAR
                      </button>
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
            description="Open PTP and Not Available retries with a future next-visit date are listed here."
          />
        )
      ) : null}

      {followUpAction ? (
        <ConfirmModal
          open
          title={
            followUpAction.action === 'retry_date'
              ? 'Set retry date'
              : followUpAction.action === 'hold'
                ? 'Hold follow-up'
                : 'Reassign'
          }
          description={`${followUpAction.customer_name || 'Customer'} · ${followUpReasonLabel(followUpAction.follow_up_reason)}. Note required. Confirm & Publish stays manual.`}
          confirmLabel="Save decision"
          cancelLabel="Cancel"
          busy={Boolean(busyId)}
          busyLabel="Saving…"
          onCancel={() => {
            if (busyId) return;
            setFollowUpAction(null);
            setFollowUpNote('');
            setFollowUpRetryDate('');
            setFollowUpReassignCollectorId('');
          }}
          onConfirm={submitDecision}
        >
          {followUpAction.action === 'retry_date' ? (
            <label className="form-group" style={{ display: 'block', marginBottom: 12 }}>
              <span>Retry date<span className="required">*</span></span>
              <input
                type="date"
                className="filter-input"
                value={followUpRetryDate}
                min={manilaToday()}
                onChange={(e) => setFollowUpRetryDate(e.target.value)}
              />
            </label>
          ) : null}
          {followUpAction.action === 'reassign_note' ? (
            <label className="form-group" style={{ display: 'block', marginBottom: 12 }}>
              <span>Collector<span className="required">*</span></span>
              <select
                className="filter-select"
                value={followUpReassignCollectorId}
                onChange={(e) => setFollowUpReassignCollectorId(e.target.value)}
              >
                <option value="">Select collector</option>
                {branchCollectors.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
            </label>
          ) : null}
          <label className="form-group" style={{ display: 'block' }}>
            <span>Note<span className="required">*</span></span>
            <textarea
              rows={3}
              className="input"
              value={followUpNote}
              onChange={(e) => setFollowUpNote(e.target.value)}
              placeholder="Required decision note for the audit log"
            />
          </label>
        </ConfirmModal>
      ) : null}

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
  const [followUpAction, setFollowUpAction] = useState(null);
  const [followUpNote, setFollowUpNote] = useState('');
  const [followUpRetryDate, setFollowUpRetryDate] = useState('');
  const [followUpReassignCollectorId, setFollowUpReassignCollectorId] = useState('');

  async function acknowledgeNow() {
    if (!report?.report_id || busy || report.acknowledged_at) return report;
    setBusy(true);
    const res = await acknowledgeCollectionFollowUp(report.report_id);
    setBusy(false);
    if (!res.success) {
      showToast?.(res.message || 'Could not acknowledge follow-up.', 'error');
      return null;
    }
    showToast?.(res.message || 'Follow-up acknowledged.', 'success');
    await onChanged?.();
    return { ...report, acknowledged_at: res.data?.acknowledgedAt || new Date().toISOString() };
  }

  async function openDecision(action) {
    const acked = await acknowledgeNow();
    if (!acked && !report.acknowledged_at) return;
    setFollowUpAction(action);
    setFollowUpNote('');
    setFollowUpRetryDate(action === 'retry_date' ? manilaToday() : '');
    setFollowUpReassignCollectorId('');
  }

  async function submitDecision() {
    if (!followUpAction || !report?.report_id) return;
    if (!String(followUpNote || '').trim()) {
      showToast?.('A note is required for Branch Manager follow-up decisions.', 'error');
      return;
    }
    if (followUpAction === 'retry_date' && !followUpRetryDate) {
      showToast?.('Provide a retry date.', 'error');
      return;
    }
    if (followUpAction === 'reassign_note' && !followUpReassignCollectorId) {
      showToast?.('Select a collector for reassignment.', 'error');
      return;
    }
    setBusy(true);
    const res = await resolveCollectionFollowUp(report.report_id, {
      action: followUpAction,
      note: followUpNote.trim(),
      retry_date: followUpAction === 'retry_date' ? followUpRetryDate : undefined,
      reassign_collector_id: followUpAction === 'reassign_note'
        ? Number(followUpReassignCollectorId)
        : undefined,
    });
    setBusy(false);
    if (!res.success) {
      showToast?.(res.message || 'Could not save follow-up decision.', 'error');
      return;
    }
    showToast?.(res.message || 'Follow-up decision saved.', 'success');
    setFollowUpAction(null);
    setFollowUpNote('');
    setFollowUpRetryDate('');
    setFollowUpReassignCollectorId('');
    await onChanged?.();
  }

  return (
    <>
      <div className="flex flex-wrap gap-2" style={{ marginTop: 12 }}>
        {!report.acknowledged_at ? (
          <button
            className="button"
            type="button"
            style={{ minHeight: 44 }}
            disabled={busy}
            onClick={acknowledgeNow}
          >
            Acknowledge
          </button>
        ) : null}
        <button
          className="button"
          type="button"
          style={{ minHeight: 44 }}
          disabled={busy}
          onClick={() => openDecision('retry_date')}
        >
          Set retry date
        </button>
        <button
          className="button secondary"
          type="button"
          style={{ minHeight: 44 }}
          disabled={busy}
          onClick={() => openDecision('reassign_note')}
        >
          Reassign
        </button>
        <button
          className="button"
          type="button"
          style={{ minHeight: 44 }}
          disabled={busy}
          onClick={() => openDecision('hold')}
        >
          Hold
        </button>
      </div>

      {followUpAction ? (
        <ConfirmModal
          open
          title={
            followUpAction === 'retry_date'
              ? 'Set retry date'
              : followUpAction === 'hold'
                ? 'Hold follow-up'
                : 'Reassign'
          }
          description={`${report.customer_name || 'Customer'} · ${followUpReasonLabel(report.follow_up_reason)}. Note required. Confirm & Publish stays manual.`}
          confirmLabel="Save decision"
          cancelLabel="Cancel"
          busy={busy}
          busyLabel="Saving…"
          onCancel={() => {
            if (busy) return;
            setFollowUpAction(null);
            setFollowUpNote('');
            setFollowUpRetryDate('');
            setFollowUpReassignCollectorId('');
          }}
          onConfirm={submitDecision}
        >
          {followUpAction === 'retry_date' ? (
            <label className="form-group" style={{ display: 'block', marginBottom: 12 }}>
              <span>Retry date<span className="required">*</span></span>
              <input
                type="date"
                className="filter-input"
                value={followUpRetryDate}
                min={manilaToday()}
                onChange={(e) => setFollowUpRetryDate(e.target.value)}
              />
            </label>
          ) : null}
          {followUpAction === 'reassign_note' ? (
            <label className="form-group" style={{ display: 'block', marginBottom: 12 }}>
              <span>Collector<span className="required">*</span></span>
              <select
                className="filter-select"
                value={followUpReassignCollectorId}
                onChange={(e) => setFollowUpReassignCollectorId(e.target.value)}
              >
                <option value="">Select collector</option>
                {branchCollectors.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
            </label>
          ) : null}
          <label className="form-group" style={{ display: 'block' }}>
            <span>Note<span className="required">*</span></span>
            <textarea
              rows={3}
              className="input"
              value={followUpNote}
              onChange={(e) => setFollowUpNote(e.target.value)}
              placeholder="Required decision note for the audit log"
            />
          </label>
        </ConfirmModal>
      ) : null}
    </>
  );
}
