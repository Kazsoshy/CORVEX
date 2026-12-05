import { useEffect, useMemo, useState } from 'react';
import {
  getFieldActivityReports,
  getFieldActivityReport,
  getBranchStaff,
  reviewFieldActivityReport,
  reopenFieldActivityReportEdit,
  acknowledgeCollectionFollowUp,
  getCollectionFollowUpNeedsDecision,
  getCollectionFollowUpWaiting,
} from '../../api/branchManagerService.js';
import { EmptyState } from '../shared/EmptyState';
import { LoadingState } from '../shared/LoadingState';
import { Pagination } from '../shared/Pagination';
import { usePagination } from '../../hooks/usePagination';
import { DetailRowsTable } from '../shared/DetailRowsTable';
import { ConfirmModal } from '../shared/ConfirmModal';
import { RowActionMenu } from '../shared/RowActionMenu';
import { StatusBadge } from '../StatusBadge';
import { formatCurrency, formatDisplayDate, formatDisplayDateTime } from '../../utils/formatters.js';
import {
  FAR_ACTIVITY_FILTER_GROUPS,
  FAR_PERIOD_OPTIONS,
  FAR_ROLE_OPTIONS,
  FAR_SEVERITY_OPTIONS,
  cleanVisitOutcomeRemarks,
  collectionFollowUpAckBadge,
  collectionFollowUpDeskStatus,
  formatVisitCode,
  followUpReasonLabel,
  isIncidentActivity,
  isOpenCollectionFollowUp,
  outcomeLabel,
  reasonForNoPaymentLabel,
  reportPhotoSrc,
  severityTone,
  visitOutcomeChip,
} from '../../utils/fieldActivityReports.js';
import {
  CollectionFollowUpDesk,
  CollectionFollowUpDetailActions,
} from './CollectionFollowUpDesk.jsx';

function farDeskStatusLabel(report, { isCollectorFar = false } = {}) {
  if (isCollectorFar) {
    const followUpStatus = collectionFollowUpDeskStatus(report);
    if (followUpStatus) return followUpStatus;
  }
  const value = String(report?.review_status || 'Submitted').trim();
  if (value === 'Reviewed') return 'Acknowledged';
  return value || 'Submitted';
}

function farDeskDeepLink(opsBase, desk = 'needs_decision') {
  const params = new URLSearchParams({ desk });
  return `${opsBase}/field-activity-reports?${params.toString()}`;
}

function manilaToday() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function toManilaDateKey(value) {
  if (value == null || value === '') return '';
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
    if (/^\d{4}-\d{2}-\d{2}[T\s]/.test(trimmed)) {
      const parsed = new Date(trimmed);
      if (!Number.isNaN(parsed.getTime())) {
        return new Intl.DateTimeFormat('en-CA', {
          timeZone: 'Asia/Manila',
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
        }).format(parsed);
      }
    }
  }
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

function reviewStatusLabel(status) {
  const value = String(status || 'Submitted').trim();
  if (value === 'Reviewed') return 'Acknowledged';
  return value || 'Submitted';
}

function farListStatusLabel(report, isCollectorFar) {
  return farDeskStatusLabel(report, { isCollectorFar });
}

function isAcknowledged(status) {
  return String(status || '') === 'Reviewed';
}

function isSubmitted(status) {
  return String(status || 'Submitted') === 'Submitted';
}

function isNeedsFollowup(status) {
  return String(status || '') === 'Needs Follow-up';
}

function reportIsEditable(report) {
  if (!report) return false;
  if (typeof report.editable === 'boolean') return report.editable;
  if (isAcknowledged(report.review_status)) return false;
  if (report.edit_reopened_until) {
    const reopen = new Date(report.edit_reopened_until);
    if (Number.isFinite(reopen.getTime()) && reopen.getTime() > Date.now()) return true;
  }
  if (report.followup_edit_used) return false;
  const day = String(report.assignment_end_date || report.work_date || report.assignment_work_date || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  return Date.now() <= new Date(`${day}T23:59:59.999+08:00`).getTime();
}

function canAcknowledgeReport(report) {
  return isSubmitted(report?.review_status) && !isAcknowledged(report?.review_status);
}

function canFollowupReport(report) {
  return !isAcknowledged(report?.review_status)
    && (isSubmitted(report?.review_status) || isNeedsFollowup(report?.review_status));
}

function canReopenReport(report) {
  if (!report?.assignment_id) return false;
  if (isAcknowledged(report.review_status)) return false;
  return !reportIsEditable(report);
}

function ContextCell({ report }) {
  if (report.staff_role_slug === 'sales_staff' || report.assignment_id) {
    return (
      <td>
        {report.area_name ? <strong>{report.area_name}</strong> : <span>—</span>}
        {report.customer_name ? <div className="muted">{report.customer_name}</div> : null}
        {report.work_date ? <div className="muted">Work date {formatDisplayDate(report.work_date)}</div> : null}
      </td>
    );
  }
  return (
    <td>
      <strong>{report.customer_name || '—'}</strong>
      {report.customer_code ? <div className="muted">{report.customer_code}</div> : null}
      {report.visit_status ? (
        <div className="muted">Visit: {report.visit_status}</div>
      ) : null}
    </td>
  );
}

function PhotoCell({ report }) {
  if (!report.has_photo) return <td className="muted">None</td>;
  return <td><span title="Photo attached">Attached</span></td>;
}

function FarDecisionModal({
  open,
  actionType,
  report,
  notes,
  onNotesChange,
  busy,
  onConfirm,
  onCancel,
}) {
  if (!open || !actionType || !report) return null;

  if (actionType === 'followup') {
    return (
      <div
        className="modal-overlay modal-overlay--elevated"
        role="dialog"
        aria-modal="true"
        aria-labelledby="far-followup-title"
        onClick={busy ? undefined : onCancel}
      >
        <div className="modal-content modal-content--sm" onClick={(e) => e.stopPropagation()}>
          <div className="modal-header">
            <h3 id="far-followup-title">Mark Needs Follow-up</h3>
          </div>
          <p className="muted modal-confirm-copy">
            The field staff will be notified with your note and can edit once to address it.
            Acknowledge becomes available again only after they resubmit (status returns to Submitted).
          </p>
          <dl className="confirm-modal-details">
            <div className="confirm-modal-details__row">
              <dt>Staff</dt>
              <dd>{report.staff_name || report.collector_name || '—'}</dd>
            </div>
            <div className="confirm-modal-details__row">
              <dt>Activity</dt>
              <dd>{outcomeLabel(report.activity_type) || report.activity_type || '—'}</dd>
            </div>
          </dl>
          <label className="field-label" style={{ display: 'block', marginTop: 8 }}>
            Follow-up note (required)
            <textarea
              className="filter-input"
              rows={4}
              value={notes}
              onChange={(e) => onNotesChange(e.target.value)}
              placeholder="Explain what the staff member should correct or follow up on."
              disabled={busy}
              style={{ display: 'block', width: '100%', marginTop: 6 }}
            />
          </label>
          <div className="modal-actions">
            <button className="button secondary" type="button" disabled={busy} onClick={onCancel}>
              Cancel
            </button>
            <button className="button secondary" type="button" disabled={busy} onClick={onConfirm}>
              {busy ? 'Saving…' : 'Send Follow-up'}
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (actionType === 'acknowledge') {
    return (
      <ConfirmModal
        open
        title="Acknowledge this FAR?"
        description="This confirms you reviewed the report. The staff member is notified, and acknowledgement is locked — Acknowledge, Needs Follow-up, and Reopen Edit cannot be changed afterward."
        details={[
          { label: 'Staff', value: report.staff_name || report.collector_name || '—' },
          { label: 'Activity', value: outcomeLabel(report.activity_type) || report.activity_type || '—' },
          { label: 'Current status', value: reviewStatusLabel(report.review_status) },
        ]}
        confirmLabel="Acknowledge"
        cancelLabel="Cancel"
        busy={busy}
        busyLabel="Saving…"
        onConfirm={onConfirm}
        onCancel={onCancel}
      />
    );
  }

  return (
    <div
      className="modal-overlay modal-overlay--elevated"
      role="dialog"
      aria-modal="true"
      aria-labelledby="far-reopen-title"
      onClick={busy ? undefined : onCancel}
    >
      <div className="modal-content modal-content--sm" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3 id="far-reopen-title">Reopen editing for 24 hours?</h3>
        </div>
        <p className="muted modal-confirm-copy">
          Use this only when the sales agent can no longer edit. They get one edit with your note,
          then the report locks until you Acknowledge or reopen again.
        </p>
        <dl className="confirm-modal-details">
          <div className="confirm-modal-details__row">
            <dt>Staff</dt>
            <dd>{report.staff_name || report.collector_name || '—'}</dd>
          </div>
          <div className="confirm-modal-details__row">
            <dt>Report</dt>
            <dd>#{report.report_id}</dd>
          </div>
        </dl>
        <label className="field-label" style={{ display: 'block', marginTop: 8 }}>
          What to change (required)
          <textarea
            className="filter-input"
            rows={4}
            value={notes}
            onChange={(e) => onNotesChange(e.target.value)}
            placeholder="Tell the sales agent exactly what to correct."
            disabled={busy}
            style={{ display: 'block', width: '100%', marginTop: 6 }}
          />
        </label>
        <div className="modal-actions">
          <button className="button secondary" type="button" disabled={busy} onClick={onCancel}>
            Cancel
          </button>
          <button className="button secondary" type="button" disabled={busy} onClick={onConfirm}>
            {busy ? 'Reopening…' : 'Reopen Edit'}
          </button>
        </div>
      </div>
    </div>
  );
}

export function FieldActivityReportsPage({
  navigate,
  showToast,
  currentUser,
  opsBase,
}) {
  const showBranch = currentUser?.role?.slug === 'operating_manager'
    || currentUser?.role?.slug === 'super_admin';
  const [reports, setReports] = useState([]);
  const [summary, setSummary] = useState(null);
  const [total, setTotal] = useState(0);
  const [staffOptions, setStaffOptions] = useState({ collectors: [], salesAgents: [] });
  const [loading, setLoading] = useState(true);
  const queryParams = typeof window !== 'undefined'
    ? new URLSearchParams(window.location.search)
    : null;
  const customerIdFromQuery = queryParams?.get('customer_id')
    || queryParams?.get('customerId')
    || '';
  const initialScope = queryParams?.get('scope') || 'today';
  const deskFromQuery = queryParams?.get('desk') || queryParams?.get('tab') || 'reports';
  const initialDesk = ['reports', 'needs_decision', 'waiting_follow_up'].includes(deskFromQuery)
    ? deskFromQuery
    : 'reports';
  const [scope, setScope] = useState(
    ['today', 'week', 'all'].includes(initialScope) ? initialScope : 'today'
  );
  const [deskTab, setDeskTab] = useState(initialDesk);
  const [role, setRole] = useState('all');
  const [severity, setSeverity] = useState('all');
  const [activityType, setActivityType] = useState('all');
  const [staffId, setStaffId] = useState('all');
  const [search, setSearch] = useState('');
  const [searchDraft, setSearchDraft] = useState('');
  const [customerIdFilter, setCustomerIdFilter] = useState(customerIdFromQuery);
  const [dateGroup, setDateGroup] = useState('today');
  const [actionBusyId, setActionBusyId] = useState(null);
  const [pendingAction, setPendingAction] = useState(null);
  const [pendingNotes, setPendingNotes] = useState('');
  const [needsDecisionRows, setNeedsDecisionRows] = useState([]);
  const [waitingFollowUpRows, setWaitingFollowUpRows] = useState([]);
  const [followUpLoading, setFollowUpLoading] = useState(false);
  const [followUpReloadKey, setFollowUpReloadKey] = useState(0);

  function syncDeskInUrl(nextDesk) {
    const params = new URLSearchParams(window.location.search);
    if (nextDesk && nextDesk !== 'reports') params.set('desk', nextDesk);
    else params.delete('desk');
    params.delete('tab');
    const qs = params.toString();
    navigate(`${opsBase}/field-activity-reports${qs ? `?${qs}` : ''}`);
  }

  useEffect(() => {
    getBranchStaff().then((result) => {
      if (result.success && result.data) {
        setStaffOptions({
          collectors: result.data.collectors || [],
          salesAgents: result.data.salesAgents || [],
        });
      }
    });
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      const params = {
        scope: dateGroup === 'history' ? 'all' : 'today',
        role,
        severity,
        activity_type: activityType === 'all' ? undefined : activityType,
        staff_id: staffId === 'all' ? undefined : staffId,
        search: search || undefined,
        customer_id: customerIdFilter || undefined,
        limit: 100,
        page: 1,
      };
      const result = await getFieldActivityReports(params);
      if (cancelled) return;
      if (result.success) {
        setReports(result.data || []);
        setTotal(Number(result.total ?? result.data?.length ?? 0));
        setSummary(result.summary || null);
      } else {
        setReports([]);
        setTotal(0);
        showToast?.(result.message || 'Failed to load field activity reports.', 'error');
      }
      setLoading(false);
    }
    load();
    return () => { cancelled = true; };
  }, [dateGroup, role, severity, activityType, staffId, search, customerIdFilter, showToast]);

  useEffect(() => {
    let cancelled = false;
    async function loadFollowUps() {
      setFollowUpLoading(true);
      const [needsRes, waitingRes] = await Promise.all([
        getCollectionFollowUpNeedsDecision({ limit: 100 }),
        getCollectionFollowUpWaiting({ limit: 100, as_of: manilaToday() }),
      ]);
      if (cancelled) return;
      setNeedsDecisionRows(needsRes.success ? (needsRes.data || []) : []);
      setWaitingFollowUpRows(waitingRes.success ? (waitingRes.data || []) : []);
      if (!needsRes.success && deskTab === 'needs_decision') {
        showToast?.(needsRes.message || 'Failed to load Needs decision.', 'error');
      }
      if (!waitingRes.success && deskTab === 'waiting_follow_up') {
        showToast?.(waitingRes.message || 'Failed to load Waiting follow-up.', 'error');
      }
      setFollowUpLoading(false);
    }
    loadFollowUps();
    return () => { cancelled = true; };
  }, [deskTab, followUpReloadKey, showToast]);

  const today = manilaToday();
  const groupedReports = useMemo(() => {
    return reports.filter((report) => {
      const work = toManilaDateKey(report.work_date || report.scheduled_date || report.assignment_work_date);
      if (!work) return dateGroup === 'history';
      if (dateGroup === 'today') return work === today;
      return work < today;
    });
  }, [reports, dateGroup, today]);

  const pagination = usePagination(groupedReports, {
    resetKey: `${dateGroup}-${role}-${severity}-${activityType}-${staffId}-${search}-${customerIdFilter}`,
  });
  const rows = pagination.paginatedData;

  const staffSelectOptions = useMemo(() => {
    if (role === 'collector') return staffOptions.collectors;
    if (role === 'sales') return staffOptions.salesAgents;
    return [...staffOptions.collectors, ...staffOptions.salesAgents];
  }, [role, staffOptions]);

  const closePendingAction = () => {
    if (actionBusyId) return;
    setPendingAction(null);
    setPendingNotes('');
  };

  const confirmPendingAction = async () => {
    const report = pendingAction?.report;
    const actionType = pendingAction?.type;
    if (!report?.report_id || !actionType) return;

    if ((actionType === 'followup' || actionType === 'reopen') && !String(pendingNotes || '').trim()) {
      showToast?.(actionType === 'reopen' ? 'Reopen note is required.' : 'Follow-up note is required.', 'error');
      return;
    }

    setActionBusyId(report.report_id);

    if (actionType === 'reopen') {
      const result = await reopenFieldActivityReportEdit(report.report_id, {
        hours: 24,
        review_notes: pendingNotes.trim(),
      });
      setActionBusyId(null);
      if (!result.success || !result.data) {
        showToast?.(result.message || 'Could not reopen editing.', 'error');
        return;
      }
      setReports((prev) => prev.map((row) => (
        row.report_id === report.report_id ? { ...row, ...result.data } : row
      )));
      setPendingAction(null);
      setPendingNotes('');
      showToast?.(result.message || 'Editing reopened for 24 hours. Staff was notified.', 'success');
      return;
    }

    const reviewStatus = actionType === 'acknowledge' ? 'Reviewed' : 'Needs Follow-up';
    const result = await reviewFieldActivityReport(report.report_id, {
      review_status: reviewStatus,
      review_notes: actionType === 'followup' ? pendingNotes.trim() : '',
    });
    setActionBusyId(null);
    if (!result.success || !result.data) {
      showToast?.(result.message || 'Could not save review.', 'error');
      return;
    }
    setReports((prev) => prev.map((row) => (
      row.report_id === report.report_id ? { ...row, ...result.data } : row
    )));
    setPendingAction(null);
    setPendingNotes('');
    showToast?.(
      actionType === 'acknowledge'
        ? 'FAR acknowledged. Staff notified and this decision is locked.'
        : 'Needs Follow-up saved. Staff notified with your note.',
      'success'
    );
  };

  const branchCollectors = useMemo(
    () => (staffOptions.collectors || []).map((c) => ({
      id: c.id ?? c.user_id,
      name: c.name || c.full_name || [c.first_name, c.last_name].filter(Boolean).join(' ') || c.email || `Collector #${c.id}`,
    })).filter((c) => c.id != null),
    [staffOptions.collectors]
  );

  if (loading && !reports.length && deskTab === 'reports') {
    return <LoadingState message="Loading field activity reports..." />;
  }

  return (
    <div className="page">
      {summary ? (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, marginBottom: 16, fontSize: '0.9rem' }}>
          <span>Today&apos;s reports: <strong>{summary.today_count ?? 0}</strong></span>
          <span>Incidents needing attention: <strong>{summary.incident_attention_count ?? 0}</strong></span>
          <span>Needs decision: <strong>{needsDecisionRows.length}</strong></span>
          <span>Waiting on follow-up: <strong>{waitingFollowUpRows.length}</strong></span>
          <span>Sales agent reports today: <strong>{summary.sales_today_count ?? 0}</strong></span>
          <span>Collector reports today: <strong>{summary.collector_today_count ?? 0}</strong></span>
        </div>
      ) : null}

      <section className="panel content-panel relative overflow-hidden">
        <div className="list-section-header">
          <div>
            <h3>Field Activity Reports</h3>
            <p className="text-ink/70" style={{ margin: '4px 0 0', fontSize: '0.82rem' }}>
              Visit outcomes from collectors and sales agents
              {showBranch ? ' across branches' : ' in your branch'}
              {' '}(field portal label: Visit Outcomes).
              {deskTab === 'reports' && total ? ` ${total} matching report${total === 1 ? '' : 's'}.` : ''}
              {customerIdFilter ? ` Filtered to customer #${customerIdFilter}.` : ''}
            </p>
          </div>
          {customerIdFilter ? (
            <button
              className="button ghost"
              type="button"
              onClick={() => setCustomerIdFilter('')}
            >
              Clear customer filter
            </button>
          ) : null}
        </div>

        <div className="segmented-control" role="tablist" aria-label="FAR desk" style={{ marginBottom: 12 }}>
          {[
            { key: 'reports', label: 'Reports' },
            { key: 'needs_decision', label: 'Needs decision', count: needsDecisionRows.length },
            { key: 'waiting_follow_up', label: 'Waiting on follow-up', count: waitingFollowUpRows.length },
          ].map((item) => (
            <button
              key={item.key}
              type="button"
              role="tab"
              aria-selected={deskTab === item.key}
              className={deskTab === item.key ? 'segment active' : 'segment'}
              onClick={() => {
                setDeskTab(item.key);
                syncDeskInUrl(item.key);
              }}
            >
              {item.label}
              {item.count != null ? ` (${item.count})` : ''}
            </button>
          ))}
        </div>

        {deskTab !== 'reports' ? (
          followUpLoading && !needsDecisionRows.length && !waitingFollowUpRows.length ? (
            <LoadingState message="Loading follow-up desk..." />
          ) : (
            <CollectionFollowUpDesk
              deskTab={deskTab}
              needsDecisionRows={needsDecisionRows}
              waitingFollowUpRows={waitingFollowUpRows}
              branchCollectors={branchCollectors}
              navigate={navigate}
              opsBase={opsBase}
              showToast={showToast}
              onChanged={async () => setFollowUpReloadKey((k) => k + 1)}
            />
          )
        ) : (
          <>
            <div className="list-section-toolbar">
              <div className="list-section-controls" style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                <div className="segmented-control" role="group" aria-label="Current vs history">
                  <button
                    type="button"
                    className={dateGroup === 'today' ? 'segment active' : 'segment'}
                    onClick={() => {
                      setDateGroup('today');
                      setScope('today');
                    }}
                  >
                    Today
                  </button>
                  <button
                    type="button"
                    className={dateGroup === 'history' ? 'segment active' : 'segment'}
                    onClick={() => {
                      setDateGroup('history');
                      setScope('all');
                    }}
                  >
                    History
                  </button>
                </div>
                <select className="filter-select" value={scope} onChange={(e) => setScope(e.target.value)} aria-label="Reporting period">
                  {FAR_PERIOD_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>{option.label}</option>
                  ))}
                </select>
                <select className="filter-select" value={role} onChange={(e) => { setRole(e.target.value); setStaffId('all'); }} aria-label="Staff role">
                  {FAR_ROLE_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>{option.label}</option>
                  ))}
                </select>
                <select className="filter-select" value={severity} onChange={(e) => setSeverity(e.target.value)} aria-label="Severity">
                  {FAR_SEVERITY_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>{option.label}</option>
                  ))}
                </select>
                <select className="filter-select" value={staffId} onChange={(e) => setStaffId(e.target.value)} aria-label="Staff member">
                  <option value="all">All Staff</option>
                  {staffSelectOptions.map((person) => (
                    <option key={person.id} value={person.id}>{person.name}</option>
                  ))}
                </select>
                <select className="filter-select" value={activityType} onChange={(e) => setActivityType(e.target.value)} aria-label="Activity type">
                  <option value="all">All Activities</option>
                  {FAR_ACTIVITY_FILTER_GROUPS.map((group) => (
                    <optgroup key={group.label} label={group.label}>
                      {group.options.map((type) => (
                        <option key={type} value={type}>{type}</option>
                      ))}
                    </optgroup>
                  ))}
                </select>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    setSearch(searchDraft.trim());
                  }}
                  style={{ display: 'flex', gap: 8 }}
                >
                  <input
                    className="filter-input search"
                    type="search"
                    placeholder="Search staff, customer, area, remarks"
                    value={searchDraft}
                    onChange={(e) => setSearchDraft(e.target.value)}
                  />
                  <button className="button secondary" type="submit">Search</button>
                </form>
              </div>
            </div>

            {rows.length ? (
              <>
                <div className="corvex-table-wrapper">
                  <table className="corvex-table">
                    <thead>
                      <tr>
                        <th>Staff</th>
                        {showBranch ? <th>Branch</th> : null}
                        <th>Context</th>
                        <th>Outcome</th>
                        <th>Reason for no payment</th>
                        <th>Status</th>
                        <th>Severity</th>
                        <th>Work Date</th>
                        <th>Submitted</th>
                        <th>Photo</th>
                        <th>Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((report) => {
                        const tone = severityTone(report.severity);
                        const locked = isAcknowledged(report.review_status);
                        const showAck = canAcknowledgeReport(report);
                        const showFollowup = canFollowupReport(report);
                        const showReopen = canReopenReport(report);
                        const isCollectorFar = report.staff_role_slug === 'collector'
                          || (!report.assignment_id && report.visit_id);
                        return (
                          <tr
                            key={report.report_id}
                            style={tone === 'critical'
                              ? { background: 'rgba(220, 38, 38, 0.06)' }
                              : tone === 'high'
                                ? { background: 'rgba(217, 119, 6, 0.06)' }
                                : undefined}
                          >
                            <td>
                              <strong>{report.staff_name || report.collector_name}</strong>
                              {report.staff_role ? <div className="muted">{report.staff_role}</div> : null}
                            </td>
                            {showBranch ? <td>{report.branch_name || '—'}</td> : null}
                            <ContextCell report={report} />
                            <td>
                              {isCollectorFar
                                ? <StatusBadge status={visitOutcomeChip(report.activity_type)} />
                                : (report.activity_type || '—')}
                            </td>
                            <td>
                              {isCollectorFar
                                ? reasonForNoPaymentLabel(report)
                                : '—'}
                            </td>
                            <td>
                              <StatusBadge status={farListStatusLabel(report, isCollectorFar)} />
                              {isCollectorFar && collectionFollowUpAckBadge(report) ? (
                                <div className="muted" style={{ fontSize: '0.78rem', marginTop: 4 }}>
                                  {collectionFollowUpAckBadge(report)}
                                </div>
                              ) : null}
                            </td>
                            <td>
                              {report.severity
                                ? <StatusBadge status={report.severity} />
                                : <span className="muted">—</span>}
                            </td>
                            <td>{formatDisplayDate(report.work_date || report.scheduled_date)}</td>
                            <td>{formatDisplayDateTime(report.created_at)}</td>
                            <PhotoCell report={report} />
                            <td className="table-actions" onClick={(e) => e.stopPropagation()}>
                              <RowActionMenu
                                label="FAR actions"
                                items={[
                                  {
                                    key: 'view',
                                    label: 'View',
                                    disabled: actionBusyId === report.report_id,
                                    onSelect: () => navigate(`${opsBase}/field-activity-reports/${report.report_id}`),
                                  },
                                  isCollectorFar && isOpenCollectionFollowUp(report) ? {
                                    key: 'open-needs',
                                    label: 'Open Needs decision',
                                    disabled: actionBusyId === report.report_id,
                                    title: 'Open branch Needs decision desk',
                                    onSelect: () => {
                                      setDeskTab('needs_decision');
                                      syncDeskInUrl('needs_decision');
                                    },
                                  } : null,
                                  !isCollectorFar && showAck ? {
                                    key: 'acknowledge',
                                    label: 'Acknowledge',
                                    disabled: actionBusyId === report.report_id,
                                    title: 'Acknowledge and lock this FAR',
                                    onSelect: () => {
                                      setPendingNotes('');
                                      setPendingAction({ type: 'acknowledge', report });
                                    },
                                  } : null,
                                  !isCollectorFar && showFollowup ? {
                                    key: 'followup',
                                    label: 'Needs Follow-up',
                                    disabled: actionBusyId === report.report_id,
                                    title: 'Request staff follow-up with a note',
                                    onSelect: () => {
                                      setPendingNotes(report.review_notes || '');
                                      setPendingAction({ type: 'followup', report });
                                    },
                                  } : null,
                                  !isCollectorFar && showReopen ? {
                                    key: 'reopen',
                                    label: 'Reopen Edit (24h)',
                                    disabled: actionBusyId === report.report_id || locked,
                                    title: 'Reopen one edit for the sales agent with a change note',
                                    onSelect: () => {
                                      setPendingNotes(report.review_notes || '');
                                      setPendingAction({ type: 'reopen', report });
                                    },
                                  } : null,
                                ]}
                              />
                            </td>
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
                title={dateGroup === 'today' ? 'No reports for today' : 'No report history yet'}
                description="No reports match these filters. Field staff submit these as Visit Outcomes from Collector and Sales portals."
              />
            )}
          </>
        )}
      </section>

      <FarDecisionModal
        open={Boolean(pendingAction)}
        actionType={pendingAction?.type}
        report={pendingAction?.report}
        notes={pendingNotes}
        onNotesChange={setPendingNotes}
        busy={Boolean(actionBusyId)}
        onConfirm={confirmPendingAction}
        onCancel={closePendingAction}
      />
    </div>
  );
}

export function FieldActivityReportDetailPage({
  reportId,
  navigate,
  showToast,
  opsBase,
  currentUser,
}) {
  const showBranch = currentUser?.role?.slug === 'operating_manager'
    || currentUser?.role?.slug === 'super_admin';
  const [report, setReport] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [reviewNotes, setReviewNotes] = useState('');
  const [actionFeedback, setActionFeedback] = useState('');
  const [pendingAction, setPendingAction] = useState(null);
  const [branchCollectors, setBranchCollectors] = useState([]);

  async function refreshReport() {
    const refreshed = await getFieldActivityReport(reportId);
    if (refreshed.success && refreshed.data) {
      setReport(refreshed.data);
      setReviewNotes(refreshed.data.review_notes || '');
    }
  }

  useEffect(() => {
    getBranchStaff().then((result) => {
      if (result.success && result.data) {
        setBranchCollectors((result.data.collectors || []).map((c) => ({
          id: c.id ?? c.user_id,
          name: c.name || c.full_name || [c.first_name, c.last_name].filter(Boolean).join(' ') || c.email || `Collector #${c.id}`,
        })).filter((c) => c.id != null));
      }
    });
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      const result = await getFieldActivityReport(reportId);
      if (cancelled) return;
      if (result.success && result.data) {
        let next = result.data;
        const isCollector = next.staff_role_slug === 'collector'
          || (!next.assignment_id && next.visit_id);
        if (isCollector && isOpenCollectionFollowUp(next) && !next.acknowledged_at) {
          const ack = await acknowledgeCollectionFollowUp(next.report_id);
          if (!cancelled && ack.success) {
            const refreshed = await getFieldActivityReport(reportId);
            if (refreshed.success && refreshed.data) next = refreshed.data;
          }
        }
        if (cancelled) return;
        setReport(next);
        setReviewNotes(next.review_notes || '');
      } else {
        setReport(null);
        showToast?.(result.message || 'Report not found.', 'error');
      }
      setLoading(false);
    }
    load();
    return () => { cancelled = true; };
  }, [reportId, showToast]);

  if (loading) return <LoadingState message="Loading field activity report..." />;
  if (!report) {
    return (
      <EmptyState
        title="Report not found"
        description="This report may not belong to your branch or no longer exists."
        actionLabel="Back to reports"
        onAction={() => navigate(`${opsBase}/field-activity-reports`)}
      />
    );
  }

  const isSales = report.staff_role_slug === 'sales_staff' || Boolean(report.assignment_id);
  const photoSrc = reportPhotoSrc(report.photo);
  const staffPath = isSales
    ? `${opsBase}/field-operations/sales/${report.staff_id || report.collector_id}`
    : `${opsBase}/field-operations/collectors/${report.staff_id || report.collector_id}`;
  const locked = isAcknowledged(report.review_status);
  const showAck = canAcknowledgeReport(report);
  const showFollowup = canFollowupReport(report);
  const showReopen = canReopenReport(report);
  const showDecisionActions = showAck || showFollowup || showReopen;
  const isCollectorFar = report.staff_role_slug === 'collector'
    || (!report.assignment_id && report.visit_id);
  const openCollectionFollowUp = isCollectorFar && isOpenCollectionFollowUp(report);
  const deskStatus = farDeskStatusLabel(report, { isCollectorFar });
  const ackBadge = collectionFollowUpAckBadge(report);

  const closePendingAction = () => {
    if (busy) return;
    setPendingAction(null);
  };

  const confirmPendingAction = async () => {
    if (!pendingAction) return;

    if ((pendingAction === 'followup' || pendingAction === 'reopen') && !String(reviewNotes || '').trim()) {
      showToast?.(pendingAction === 'reopen' ? 'Reopen note is required.' : 'Follow-up note is required.', 'error');
      return;
    }

    setBusy(true);

    if (pendingAction === 'reopen') {
      const result = await reopenFieldActivityReportEdit(reportId, {
        hours: 24,
        review_notes: reviewNotes.trim(),
      });
      setBusy(false);
      if (result.success && result.data) {
        setReport(result.data);
        setReviewNotes(result.data.review_notes || reviewNotes);
        setPendingAction(null);
        setActionFeedback(
          result.data?.edit_reopened_until
            ? `Editing reopened until ${formatDisplayDateTime(result.data.edit_reopened_until)}. Staff notified.`
            : 'Editing reopened. Staff notified.'
        );
        showToast?.(result.message || 'Editing reopened.', 'success');
      } else {
        showToast?.(result.message || 'Could not reopen editing.', 'error');
      }
      return;
    }

    const reviewStatus = pendingAction === 'acknowledge' ? 'Reviewed' : 'Needs Follow-up';
    const result = await reviewFieldActivityReport(reportId, {
      review_status: reviewStatus,
      review_notes: reviewNotes.trim(),
    });
    setBusy(false);
    if (result.success && result.data) {
      setReport(result.data);
      setPendingAction(null);
      setActionFeedback(
        pendingAction === 'acknowledge'
          ? 'FAR acknowledged and locked. Staff was notified.'
          : 'Needs Follow-up saved. Staff was notified with your note.'
      );
      showToast?.(
        pendingAction === 'acknowledge'
          ? 'FAR acknowledged. Staff notified and this decision is locked.'
          : 'Needs Follow-up saved. Staff notified with your note.',
        'success'
      );
    } else {
      showToast?.(result.message || 'Could not save review.', 'error');
    }
  };

  return (
    <div className="page">
      <section className="panel dashboard-greeting">
        <div className="flex flex-col gap-1">
          <p className="text-[0.82rem] font-bold tracking-widest uppercase text-navy/60 m-0">
            {report.branch_name || 'Field Activity Report'}
          </p>
          <h2>{outcomeLabel(report.activity_type) || 'Field Activity Report'}</h2>
          <p className="text-ink/70">
            {report.staff_name || report.collector_name}
            {report.staff_role ? ` · ${report.staff_role}` : ''}
            {report.severity ? ` · ${report.severity}` : ''}
            {` · ${deskStatus}`}
          </p>
        </div>
      </section>

      <section className="panel content-panel relative overflow-hidden">
        <h3>Staff Information</h3>
        <DetailRowsTable rows={[
          { label: 'Staff Name', value: report.staff_name || report.collector_name || '—' },
          { label: 'Staff Role', value: report.staff_role || '—' },
          ...(showBranch ? [{ label: 'Branch', value: report.branch_name || '—' }] : []),
        ]} />
        <div className="flex justify-end gap-2 mt-3">
          <button className="button secondary" type="button" onClick={() => navigate(staffPath)}>
            Open Staff Profile
          </button>
        </div>
      </section>

      <section className="panel content-panel relative overflow-hidden">
        <h3>Field Activity Context</h3>
        {isSales ? (
          <DetailRowsTable rows={[
            { label: 'Assigned Area', value: report.area_name || '—' },
            { label: 'Assignment ID', value: report.assignment_id || '—' },
            { label: 'Assignment Status', value: report.assignment_status || '—' },
            { label: 'Work Date', value: formatDisplayDate(report.work_date || report.assignment_work_date) },
          ]} />
        ) : (
          <DetailRowsTable rows={[
            { label: 'Customer', value: report.customer_name || '—' },
            { label: 'Customer Code', value: report.customer_code || '—' },
            { label: 'Route visit', value: formatVisitCode(report.visit_id) },
            { label: 'Scheduled Date', value: formatDisplayDate(report.visit_scheduled_date || report.work_date) },
            { label: 'Visit Status', value: report.visit_status || '—' },
            { label: 'Visit Type', value: report.visit_type || '—' },
          ]} />
        )}
        {report.customer_id ? (
          <div className="flex justify-end gap-2 mt-3">
            <button
              className="button secondary"
              type="button"
              onClick={() => navigate(`${opsBase}/customers/${report.customer_id}`)}
            >
              Open Customer
            </button>
          </div>
        ) : null}
      </section>

      <section className="panel content-panel relative overflow-hidden">
        <h3>Report Information</h3>
        <DetailRowsTable rows={[
          {
            label: isSales ? 'Overall Outcome' : 'Outcome',
            value: isCollectorFar
              ? <StatusBadge status={visitOutcomeChip(report.activity_type)} />
              : outcomeLabel(report.activity_type),
          },
          ...(isCollectorFar ? [
            { label: 'Reason for no payment', value: reasonForNoPaymentLabel(report) },
            { label: 'Follow-up reason', value: followUpReasonLabel(report.follow_up_reason) },
            {
              label: 'Promise date',
              value: report.promise_date ? formatDisplayDate(report.promise_date) : '—',
            },
            {
              label: 'Promised amount',
              value: report.promised_amount != null && Number(report.promised_amount) > 0
                ? formatCurrency(report.promised_amount)
                : '—',
            },
            {
              label: 'Next visit date',
              value: report.next_visit_date ? formatDisplayDate(report.next_visit_date) : '—',
            },
            {
              label: 'Not available count',
              value: report.not_available_count != null ? String(report.not_available_count) : '—',
            },
          ] : []),
          {
            label: 'Severity',
            value: isIncidentActivity(report.activity_type)
              ? (report.severity || '—')
              : 'Not applicable',
          },
          { label: 'Status', value: <StatusBadge status={deskStatus} /> },
          ...(ackBadge ? [{ label: 'BM review', value: ackBadge }] : []),
          { label: 'Reviewed At', value: report.reviewed_at ? formatDisplayDateTime(report.reviewed_at) : '—' },
          { label: 'Review Notes', value: report.review_notes || '—' },
          { label: 'Edit Reopened Until', value: report.edit_reopened_until ? formatDisplayDateTime(report.edit_reopened_until) : '—' },
          { label: 'Work Date', value: formatDisplayDate(report.work_date || report.scheduled_date) },
          { label: 'Submitted', value: formatDisplayDateTime(report.created_at) },
          { label: 'Last Updated', value: formatDisplayDateTime(report.updated_at || report.created_at) },
          { label: 'Device Sync Status', value: report.sync_status || '—' },
          {
            label: 'Remarks',
            value: cleanVisitOutcomeRemarks(report.remarks) || '—',
          },
          { label: 'Photo Exception', value: report.photo_exception_reason || '—' },
        ]} />
        {(report.revision_history || []).length ? (
          <div style={{ marginTop: 12 }}>
            <h4>Revision history</h4>
            <ul>
              {(report.revision_history || []).slice().reverse().map((rev, idx) => (
                <li key={`${rev.at}-${idx}`}>
                  {formatDisplayDateTime(rev.at)} · {outcomeLabel(rev.activity_type)}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </section>

      {photoSrc ? (
        <section className="panel content-panel relative overflow-hidden">
          <h3>Photo Evidence</h3>
          <a href={photoSrc} target="_blank" rel="noreferrer">
            <img
              src={photoSrc}
              alt="Report evidence"
              style={{ maxWidth: '100%', maxHeight: 420, borderRadius: 8, border: '1px solid #E2E8F0' }}
            />
          </a>
        </section>
      ) : null}

      {isCollectorFar && (report.follow_up_reason || openCollectionFollowUp) ? (
        <section className="panel content-panel relative overflow-hidden">
          <h3>Collection follow-up</h3>
          <p className="muted" style={{ marginTop: 0 }}>
            Decide here on Field Activity Reports (branch-wide). Confirm &amp; Publish on Collector Dispatch stays manual.
          </p>
          <DetailRowsTable rows={[
            { label: 'Outcome', value: <StatusBadge status={visitOutcomeChip(report.activity_type)} /> },
            { label: 'Reason for no payment', value: reasonForNoPaymentLabel(report) },
            { label: 'Status', value: <StatusBadge status={deskStatus} /> },
            { label: 'BM review', value: ackBadge || '—' },
            { label: 'Follow-up reason', value: followUpReasonLabel(report.follow_up_reason) },
            {
              label: 'Next visit date',
              value: report.next_visit_date ? formatDisplayDate(report.next_visit_date) : 'Waiting on BM decision',
            },
          ]} />
          {openCollectionFollowUp ? (
            <>
              <CollectionFollowUpDetailActions
                report={report}
                branchCollectors={branchCollectors}
                showToast={showToast}
                onChanged={refreshReport}
              />
              <div className="flex flex-wrap gap-2" style={{ marginTop: 12 }}>
                <button
                  className="button secondary"
                  type="button"
                  style={{ minHeight: 44 }}
                  onClick={() => navigate(farDeskDeepLink(opsBase, 'needs_decision'))}
                >
                  Open Needs decision desk
                </button>
              </div>
            </>
          ) : (
            <p className="muted" style={{ marginTop: 12 }}>
              {report.follow_up_status === 'open' && report.next_visit_date
                ? `Waiting until ${formatDisplayDate(report.next_visit_date)} — no BM decision needed yet.`
                : 'No open BM follow-up decision on this report.'}
            </p>
          )}
        </section>
      ) : null}

      {!isCollectorFar && !report.is_superseded ? (
        <section className="panel content-panel relative overflow-hidden">
          <h3>Branch Manager Acknowledgement</h3>
          {locked ? (
            <p className="muted" style={{ marginBottom: 8 }}>
              This FAR is acknowledged and locked. No further review actions are available.
            </p>
          ) : (
            <>
              <p className="muted" style={{ marginBottom: 8 }}>
                Choose a decision for this FAR. Staff is notified.
              </p>
              <ul className="muted" style={{ margin: '0 0 12px', paddingLeft: 18, fontSize: '0.9rem' }}>
                <li><strong>Acknowledge</strong> — final confirmation after the agent submits/resubmits (Submitted only); locks the FAR.</li>
                <li><strong>Needs Follow-up</strong> — send a note; agent may edit once, then you Acknowledge after resubmit.</li>
                <li><strong>Reopen Edit (24h)</strong> — only when agent edit is closed; requires a change note; grants one edit.</li>
              </ul>
            </>
          )}
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, marginTop: 8, marginBottom: 8 }}>
            <span className="muted">Current status: <StatusBadge status={reviewStatusLabel(report.review_status)} /></span>
            {report.reviewed_at ? (
              <span className="muted">Reviewed at: {formatDisplayDateTime(report.reviewed_at)}</span>
            ) : null}
            {report.edit_reopened_until ? (
              <span className="muted">Reopened until: {formatDisplayDateTime(report.edit_reopened_until)}</span>
            ) : null}
            <span className="muted">
              Agent edit: {reportIsEditable(report) ? 'Open' : 'Closed'}
            </span>
          </div>
          {showDecisionActions ? (
            <>
              <label className="field-label" style={{ display: 'block', marginTop: 8 }}>
                Review notes
                <textarea
                  className="filter-input"
                  rows={3}
                  value={reviewNotes}
                  onChange={(e) => setReviewNotes(e.target.value)}
                  placeholder="Optional for Acknowledge. Required for Needs Follow-up and Reopen."
                  disabled={busy}
                  style={{ display: 'block', width: '100%', marginTop: 6 }}
                />
              </label>
              <div className="flex flex-wrap gap-2 mt-3">
                {showAck ? (
                  <button
                    className="button"
                    type="button"
                    disabled={busy}
                    onClick={() => setPendingAction('acknowledge')}
                  >
                    Acknowledge
                  </button>
                ) : null}
                {showFollowup ? (
                  <button
                    className="button secondary"
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      if (!String(reviewNotes || '').trim()) {
                        showToast?.('Follow-up note is required for Needs Follow-up.', 'error');
                        return;
                      }
                      setPendingAction('followup');
                    }}
                  >
                    Needs Follow-up
                  </button>
                ) : null}
                {showReopen ? (
                  <button
                    className="button ghost"
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      if (!String(reviewNotes || '').trim()) {
                        showToast?.('Reopen note is required.', 'error');
                        return;
                      }
                      setPendingAction('reopen');
                    }}
                  >
                    Reopen Edit (24h)
                  </button>
                ) : null}
              </div>
            </>
          ) : null}
          {actionFeedback ? (
            <p className="muted" style={{ marginTop: 10 }}>{actionFeedback}</p>
          ) : null}
        </section>
      ) : null}

      <div className="flex justify-end gap-2 mt-4">
        <button className="button ghost" type="button" onClick={() => navigate(`${opsBase}/field-activity-reports`)}>
          Back
        </button>
      </div>

      <FarDecisionModal
        open={Boolean(pendingAction)}
        actionType={pendingAction}
        report={report}
        notes={reviewNotes}
        onNotesChange={setReviewNotes}
        busy={busy}
        onConfirm={confirmPendingAction}
        onCancel={closePendingAction}
      />
    </div>
  );
}
