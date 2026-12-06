import { useEffect, useMemo, useState } from 'react';
import { useLocation } from 'react-router-dom';
import {
  fetchSalesAreaAssignments,
  fetchSalesAreaAssignmentById,
  fetchSalesFieldReportById,
  fetchSalesFieldReports,
  submitSalesFieldReport,
  updateSalesFieldReport,
} from '../../api/salesService';
import { formatDisplayDate, formatDisplayDateTime } from '../../utils/formatters.js';
import { usePagination } from '../../hooks/usePagination';
import { isBrowserOnline } from '../../offline/connection.js';
import { saveOfflineRecord } from '../../offline/db.js';
import { DeviceQueue, loadWaiting } from '../../offline/DeviceQueue.jsx';
import { isSalesAutoSyncEnabled, isSalesOfflineEnabled } from '../../offline/prefs.js';
import { SALES_ASSIGNMENT_OUTCOMES, outcomeLabel, reportPhotoSrc } from '../../utils/fieldActivityReports.js';
import { EmptyState } from '../shared/EmptyState';
import { LoadingState } from '../shared/LoadingState';
import { DetailRowsTable } from '../shared/DetailRowsTable';
import { Pagination } from '../shared/Pagination';
import { RowActionMenu } from '../shared/RowActionMenu';
import { StatusBadge } from '../StatusBadge';
import { FarSubmitModal } from './fieldReports/FarSubmitModal';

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

function canEditSalesFar(report) {
  if (!report || report.is_superseded) return false;
  if (String(report.review_status || '') === 'Reviewed') return false;
  return report.editable !== false;
}

function reportAreaLabel(report) {
  if (report.area_name) {
    const date = report.work_date || report.scheduled_date;
    return [report.area_name, date ? formatDisplayDate(date) : null].filter(Boolean).join(' · ');
  }
  return '—';
}

function emptyForm(assignmentId = '') {
  return {
    assignment_id: assignmentId ? String(assignmentId) : '',
    overall_outcome: '',
    remarks: '',
    photo: '',
    photoName: '',
    photo_exception: false,
    photo_exception_reason: '',
  };
}

function normalizeFarSummary(raw) {
  if (!raw) return null;
  if (Object.prototype.hasOwnProperty.call(raw, 'customers_visited_count')) {
    return raw;
  }

  const salesRows = Array.isArray(raw.sales) ? raw.sales : [];
  const customerRows = Array.isArray(raw.customers) ? raw.customers : [];
  const handledMap = new Map();
  for (const row of [...salesRows, ...customerRows]) {
    const id = Number(row?.customer_id);
    if (!Number.isInteger(id) || id <= 0 || handledMap.has(id)) continue;
    handledMap.set(id, row?.customer_name || 'Customer');
  }
  const amount = salesRows.reduce((sum, row) => sum + Number(row?.total_amount || 0), 0);
  return {
    sales_logged: Number(raw.sales_logged || salesRows.length || 0),
    new_accounts_created: Number(raw.new_customers || customerRows.length || 0),
    total_sales_amount: Number(amount.toFixed(2)),
    customers_visited_count: handledMap.size,
    customers_visited_names: [...handledMap.values()].slice(0, 25),
    new_accounts_names: customerRows
      .map((row) => row?.customer_name || 'Customer')
      .filter(Boolean)
      .slice(0, 25),
    assignment_progress: {
      covered: handledMap.size,
      total: customerRows.length,
    },
  };
}

async function readImageAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Could not read image.'));
    reader.readAsDataURL(file);
  });
}

export function FieldActivityReportsPage({ navigate, showToast }) {
  const location = useLocation();
  const searchParams = new URLSearchParams(location.search);
  const preselectedAssignmentId = searchParams.get('assignmentId') || '';
  const mode = searchParams.get('mode') || '';

  const [reports, setReports] = useState([]);
  const [assignments, setAssignments] = useState([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [listScope, setListScope] = useState('today');
  const [statusFilter, setStatusFilter] = useState('all');
  const [formOpen, setFormOpen] = useState(Boolean(preselectedAssignmentId) || mode === 'new');
  const [editingId, setEditingId] = useState(null);
  const [form, setForm] = useState(emptyForm(preselectedAssignmentId));
  const [errors, setErrors] = useState({});
  const [deviceReports, setDeviceReports] = useState([]);
  const [modalSummary, setModalSummary] = useState(null);

  async function loadDeviceReports() {
    try {
      setDeviceReports(await loadWaiting('field_activity_reports'));
    } catch {
      setDeviceReports([]);
    }
  }

  async function loadReports() {
    setLoading(true);
    const [reportsResult, todayAssignments, historyAssignments] = await Promise.all([
      fetchSalesFieldReports(),
      fetchSalesAreaAssignments({ scope: 'today' }),
      fetchSalesAreaAssignments({ scope: 'history' }),
    ]);

    if (reportsResult.success) setReports(reportsResult.data || []);
    const combined = [
      ...(todayAssignments.success ? todayAssignments.data || [] : []),
      ...(historyAssignments.success ? (historyAssignments.data || []).slice(0, 30) : []),
    ];
    const deduped = [];
    const seen = new Set();
    for (const row of combined) {
      const id = String(row.assignment_id);
      if (seen.has(id)) continue;
      seen.add(id);
      deduped.push(row);
    }
    setAssignments(deduped);
    setLoading(false);
    await loadDeviceReports();
  }

  useEffect(() => {
    loadReports();
  }, []);

  useEffect(() => {
    if (!preselectedAssignmentId) {
      if (mode === 'new') setFormOpen(true);
      return;
    }
    const existing = reports.find(
      (r) => String(r.assignment_id) === String(preselectedAssignmentId) && !r.is_superseded
    );
    if (existing) {
      if (!canEditSalesFar(existing)) {
        setFormOpen(false);
        setEditingId(null);
        showToast?.(
          String(existing.review_status || '') === 'Reviewed'
            ? 'This report was acknowledged and can no longer be edited.'
            : 'Editing is closed for this report. Ask your Branch Manager to reopen if needed.',
          'error'
        );
        return;
      }
      setEditingId(existing.report_id);
      setForm({
        assignment_id: String(preselectedAssignmentId),
        overall_outcome: existing.activity_type || '',
        remarks: existing.remarks || '',
        photo: '',
        photoName: '',
        photo_exception: Boolean(existing.photo_exception_reason),
        photo_exception_reason: existing.photo_exception_reason || '',
      });
      setFormOpen(true);
    } else {
      setEditingId(null);
      setForm((prev) => ({ ...prev, assignment_id: String(preselectedAssignmentId) }));
      setFormOpen(true);
    }
  }, [preselectedAssignmentId, mode, reports, showToast]);

  const reportsByAssignment = useMemo(() => {
    const map = new Map();
    for (const report of reports) {
      if (report.is_superseded) continue;
      if (report.assignment_id) map.set(String(report.assignment_id), report);
    }
    return map;
  }, [reports]);

  const eligibleForCreate = useMemo(
    () => assignments.filter((a) => {
      if (a.status !== 'In Progress') return false;
      return !reportsByAssignment.has(String(a.assignment_id));
    }),
    [assignments, reportsByAssignment]
  );

  const today = manilaToday();
  const filteredReports = useMemo(() => {
    const active = reports.filter((r) => !r.is_superseded);
    const byDate = active.filter((r) => {
      const work = toManilaDateKey(r.work_date || r.scheduled_date || r.end_date);
      const created = toManilaDateKey(r.created_at);
      const day = work || created;
      if (listScope === 'today') return day === today;
      return Boolean(day) && day < today;
    });
    const byStatus = statusFilter === 'all'
      ? byDate
      : byDate.filter((r) => {
        const status = String(r.review_status || 'Submitted');
        if (statusFilter === 'acknowledged') return status === 'Reviewed';
        if (statusFilter === 'followup') return status === 'Needs Follow-up';
        return status === 'Submitted';
      });
    return [...byStatus].sort((a, b) => {
      const dayA = toManilaDateKey(a.work_date || a.scheduled_date || a.created_at);
      const dayB = toManilaDateKey(b.work_date || b.scheduled_date || b.created_at);
      if (dayA !== dayB) return dayB.localeCompare(dayA);
      return String(b.created_at || '').localeCompare(String(a.created_at || ''));
    });
  }, [reports, listScope, statusFilter, today]);

  const pagination = usePagination(filteredReports, {
    resetKey: `${listScope}-${statusFilter}`,
  });

  const updateField = (key, value) => {
    setForm((prev) => ({ ...prev, [key]: value }));
    setErrors((prev) => ({ ...prev, [key]: undefined }));
  };

  useEffect(() => {
    async function loadAssignmentSummary() {
      if (!formOpen || !form.assignment_id) {
        setModalSummary(null);
        return;
      }
      const assignmentId = Number(form.assignment_id);
      if (!Number.isInteger(assignmentId) || assignmentId <= 0) {
        setModalSummary(null);
        return;
      }
      const result = await fetchSalesAreaAssignmentById(assignmentId);
      if (result.success) {
        setModalSummary(normalizeFarSummary(result.data?.outcomes));
      } else {
        setModalSummary(null);
      }
    }
    loadAssignmentSummary();
  }, [formOpen, form.assignment_id]);

  const onPhotoChange = async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    if (!String(file.type || '').startsWith('image/')) {
      setErrors((prev) => ({ ...prev, photo: 'Choose an image file (JPG, PNG, or WebP).' }));
      return;
    }
    if (file.size > 700_000) {
      setErrors((prev) => ({ ...prev, photo: 'Image must be 700KB or smaller.' }));
      return;
    }
    try {
      const dataUrl = await readImageAsDataUrl(file);
      updateField('photo', dataUrl);
      updateField('photoName', file.name);
      updateField('photo_exception', false);
      updateField('photo_exception_reason', '');
    } catch {
      setErrors((prev) => ({ ...prev, photo: 'Could not read that image.' }));
    }
  };

  const validate = () => {
    const next = {};
    if (!form.assignment_id) next.assignment_id = 'Select an assigned area.';
    if (!form.overall_outcome) next.overall_outcome = 'Select an overall assignment outcome.';
    if (!String(form.remarks || '').trim()) next.remarks = 'Remarks are required.';
    if (form.photo_exception) {
      if (!String(form.photo_exception_reason || '').trim()) {
        next.photo_exception_reason = 'Explain why photo evidence cannot be provided.';
      }
    } else if (!editingId && !form.photo) {
      next.photo = 'Photo evidence is required, or mark a photo exception.';
    } else if (editingId && !form.photo && !form.photo_exception) {
      // Keep existing photo on edit unless exception is chosen / new photo uploaded.
    }
    setErrors(next);
    return Object.keys(next).length === 0;
  };

  const buildPayload = () => ({
    assignment_id: Number(form.assignment_id),
    overall_outcome: form.overall_outcome,
    activity_type: form.overall_outcome,
    remarks: String(form.remarks || '').trim(),
    photo: form.photo_exception ? undefined : (form.photo || undefined),
    photo_exception_reason: form.photo_exception
      ? String(form.photo_exception_reason || '').trim()
      : (form.photo ? null : undefined),
  });

  const handleSubmit = async () => {
    if (!validate()) return;
    setSubmitting(true);
    const payload = buildPayload();

    if (!isBrowserOnline()) {
      if (!isSalesOfflineEnabled()) {
        showToast?.('Turn on offline mode in Settings to save this report on the device.', 'error');
        setSubmitting(false);
        return;
      }
      await saveOfflineRecord({
        tableName: 'field_activity_reports',
        payload: { ...payload, saved_offline: true },
      });
      showToast?.(
        isSalesAutoSyncEnabled()
          ? 'Saved on this device. It will sync when you are online.'
          : 'Saved on this device. Send it from Settings while auto-sync is off.',
        'success'
      );
      setForm(emptyForm());
      setFormOpen(false);
      setEditingId(null);
      await loadDeviceReports();
      setSubmitting(false);
      return;
    }

    let result;
    if (editingId) {
      result = await updateSalesFieldReport(editingId, payload);
    } else {
      result = await submitSalesFieldReport(payload);
      if (!result.success && result.status === 409 && result.data?.report_id) {
        showToast?.(result.message || 'A report already exists. Opening it for edit.', 'error');
        navigate(`/sales/field-reports/${result.data.report_id}`);
        setSubmitting(false);
        return;
      }
    }

    setSubmitting(false);
    if (result.success) {
      showToast?.(result.message || (editingId ? 'Visit outcome updated.' : 'Visit outcome submitted.'), 'success');
      const reportId = result.data?.report_id || editingId;
      setForm(emptyForm());
      setFormOpen(false);
      setEditingId(null);
      await loadReports();
      if (reportId) navigate(`/sales/field-reports/${reportId}`);
    } else {
      showToast?.(result.message || 'Could not save report.', 'error');
    }
  };

  const startCreate = () => {
    setEditingId(null);
    setForm(emptyForm(eligibleForCreate[0]?.assignment_id || ''));
    setErrors({});
    setFormOpen(true);
  };

  const startEdit = (report) => {
    if (!canEditSalesFar(report)) {
      showToast?.(
        String(report.review_status || '') === 'Reviewed'
          ? 'This report was acknowledged and can no longer be edited.'
          : 'Editing is closed for this report. Ask your Branch Manager to reopen if needed.',
        'error'
      );
      return;
    }
    setEditingId(report.report_id);
    setForm({
      assignment_id: String(report.assignment_id || ''),
      overall_outcome: SALES_ASSIGNMENT_OUTCOMES.includes(report.activity_type)
        ? report.activity_type
        : '',
      remarks: report.remarks || '',
      photo: '',
      photoName: '',
      photo_exception: Boolean(report.photo_exception_reason) && !report.has_photo,
      photo_exception_reason: report.photo_exception_reason || '',
    });
    setErrors({});
    setFormOpen(true);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  if (loading) return <LoadingState message="Loading visit outcomes..." />;

  return (
    <div className="page">
      <DeviceQueue rows={deviceReports} />

      <section className="panel content-panel">
        <div className="list-section-header">
          <div>
            <h3>Visit Outcomes</h3>
            <p className="muted" style={{ marginTop: 4 }}>
              One consolidated outcome per assigned area. Submit before marking the assignment Done.
            </p>
          </div>
          <div className="list-section-actions flex flex-wrap gap-2">
            <button
              className="button"
              type="button"
              onClick={startCreate}
              disabled={!eligibleForCreate.length}
            >
              Submit outcome
            </button>
          </div>
        </div>

        <FarSubmitModal
          open={formOpen}
          editingId={editingId}
          lockAssignedArea={Boolean(preselectedAssignmentId)}
          form={form}
          errors={errors}
          submitting={submitting}
          assignments={assignments}
          eligibleForCreate={eligibleForCreate}
          summary={modalSummary}
          formatDisplayDate={formatDisplayDate}
          onClose={() => { setFormOpen(false); setEditingId(null); setModalSummary(null); }}
          onSubmit={handleSubmit}
          onPhotoChange={onPhotoChange}
          updateField={updateField}
        />
      </section>

      <section className="panel content-panel">
        <div className="list-section-header">
          <div>
            <h3>My Outcomes</h3>
            <p className="muted" style={{ margin: '4px 0 0', fontSize: '0.82rem' }}>
              Submitted visit outcomes for your assignments. Use filters to find items that need follow-up.
            </p>
          </div>
        </div>
        <div className="list-section-toolbar">
          <div className="list-section-controls" style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            <div className="segmented-control" role="group" aria-label="Today or history">
              <button
                type="button"
                className={listScope === 'today' ? 'segment active' : 'segment'}
                onClick={() => setListScope('today')}
              >
                Today
              </button>
              <button
                type="button"
                className={listScope === 'history' ? 'segment active' : 'segment'}
                onClick={() => setListScope('history')}
              >
                History
              </button>
            </div>
            <select
              className="filter-select"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              aria-label="Review status"
            >
              <option value="all">All statuses</option>
              <option value="submitted">Submitted</option>
              <option value="followup">Needs Follow-up</option>
              <option value="acknowledged">Acknowledged</option>
            </select>
          </div>
        </div>

        {filteredReports.length ? (
          <>
            <div className="corvex-table-wrapper">
              <table className="corvex-table">
                <thead>
                  <tr>
                    <th>Assigned Area</th>
                    <th>Work Date</th>
                    <th>Overall Outcome</th>
                    <th>Activity Summary</th>
                    <th>Outcome Status</th>
                    <th>Submitted At</th>
                    <th>Last Updated</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {pagination.paginatedData.map((report) => (
                    <tr key={report.report_id}>
                      <td>{reportAreaLabel(report)}</td>
                      <td>{report.work_date ? formatDisplayDate(report.work_date) : '—'}</td>
                      <td>{outcomeLabel(report.activity_type)}</td>
                      <td>
                        {report.activity_summary
                          ? `Sales ${report.activity_summary.sales_logged || 0} · New ${report.activity_summary.new_accounts_created || 0} · Customers ${report.activity_summary.customers_visited_count || 0}`
                          : '—'}
                      </td>
                      <td><StatusBadge status={reviewStatusLabel(report.review_status)} /></td>
                      <td>{formatDisplayDateTime(report.created_at)}</td>
                      <td>{formatDisplayDateTime(report.updated_at || report.created_at)}</td>
                      <td className="table-actions" onClick={(e) => e.stopPropagation()}>
                        <RowActionMenu
                          label="Outcome actions"
                          items={[
                            {
                              key: 'view',
                              label: 'View',
                              onSelect: () => navigate(`/sales/field-reports/${report.report_id}`),
                            },
                            canEditSalesFar(report) ? {
                              key: 'edit',
                              label: 'Edit',
                              onSelect: () => startEdit(report),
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
            title={listScope === 'today' ? 'No visit outcome submitted today' : 'No historical outcomes'}
            description={
              eligibleForCreate.length
                ? 'Submit a visit outcome for an In Progress assignment.'
                : 'No outcomes match these filters. Start an In Progress assignment from your schedule when you need a new visit outcome.'
            }
            actionLabel={eligibleForCreate.length ? 'Submit outcome' : undefined}
            onAction={eligibleForCreate.length ? startCreate : undefined}
          />
        )}
      </section>
    </div>
  );
}

export function FieldActivityReportDetailPage({ reportId, navigate, showToast }) {
  const [report, setReport] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    async function load() {
      setLoading(true);
      const result = await fetchSalesFieldReportById(reportId);
      if (result.success) setReport(result.data);
      else {
        setReport(null);
        showToast?.(result.message || 'Report not found.', 'error');
      }
      setLoading(false);
    }
    load();
  }, [reportId, showToast]);

  if (loading) return <LoadingState message="Loading visit outcome..." />;
  if (!report) {
    return (
      <EmptyState
        title="Outcome not found"
        actionLabel="Back to Visit Outcomes"
        onAction={() => navigate('/sales/field-reports')}
      />
    );
  }

  const photoSrc = reportPhotoSrc(report.photo);
  const canEdit = canEditSalesFar(report);
  const acknowledged = String(report.review_status || '') === 'Reviewed';
  const needsFollowup = String(report.review_status || '') === 'Needs Follow-up';
  const summary = report.activity_summary || null;
  const bmNotes = String(report.review_notes || '').trim();

  return (
    <div className="page">
      <section className="panel content-panel">
        <div className="panel-section-header">
          <h3>Visit Outcome</h3>
          <StatusBadge status={reviewStatusLabel(report.review_status)} />
        </div>
        <DetailRowsTable
          rows={[
            { label: 'Assigned Area', value: report.area_name || '—' },
            { label: 'Work Date', value: report.work_date ? formatDisplayDate(report.work_date) : '—' },
            { label: 'Assignment', value: report.assignment_id ? `#${report.assignment_id}` : '—' },
            { label: 'Overall Outcome', value: outcomeLabel(report.activity_type) },
            { label: 'Remarks', value: report.remarks || '—' },
            { label: 'Branch Manager Notes', value: bmNotes || '—' },
            { label: 'Photo Exception', value: report.photo_exception_reason || '—' },
            { label: 'Submitted', value: formatDisplayDateTime(report.created_at) },
            { label: 'Last Updated', value: formatDisplayDateTime(report.updated_at || report.created_at) },
            {
              label: 'Activity Summary',
              value: summary
                ? `Sales ${summary.sales_logged || 0} · New accounts ${summary.new_accounts_created || 0} · Customers ${summary.customers_visited_count || 0} · Amount PHP ${Number(summary.total_sales_amount || 0).toFixed(2)}`
                : '—',
            },
          ]}
        />
        {acknowledged ? (
          <p className="muted" style={{ marginTop: 12 }}>
            This report was acknowledged by your Branch Manager. No further edits are allowed.
          </p>
        ) : null}
        {(needsFollowup || (bmNotes && canEdit)) ? (
          <div className="panel" style={{ marginTop: 12, padding: 12 }}>
            <h4 style={{ margin: '0 0 6px' }}>Branch Manager follow-up</h4>
            <p style={{ margin: 0, whiteSpace: 'pre-wrap' }}>{bmNotes || 'Follow-up requested.'}</p>
            {canEdit ? (
              <p className="muted" style={{ margin: '8px 0 0' }}>
                You can edit this report once based on the note above, then wait for Branch Manager acknowledgement.
              </p>
            ) : (
              <p className="muted" style={{ margin: '8px 0 0' }}>
                Waiting for Branch Manager review. Ask BM to reopen if another change is needed.
              </p>
            )}
          </div>
        ) : null}
        {!canEdit && !acknowledged && !needsFollowup ? (
          <p className="muted" style={{ marginTop: 12 }}>
            Editing is closed for this report. Ask your Branch Manager to reopen editing if another change is needed.
          </p>
        ) : null}
        {photoSrc ? (
          <div style={{ marginTop: 12 }}>
            <p className="muted">Photo evidence</p>
            <a href={photoSrc} target="_blank" rel="noreferrer">
              <img src={photoSrc} alt="Field evidence" style={{ maxWidth: 320, borderRadius: 8 }} />
            </a>
          </div>
        ) : null}
        {(report.revision_history || []).length ? (
          <div style={{ marginTop: 16 }}>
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
        {summary ? (
          <div style={{ marginTop: 16 }}>
            <h4 style={{ marginBottom: 8 }}>System Activity Summary</h4>
            <p className="muted" style={{ margin: '4px 0' }}>
              New accounts: {(summary.new_accounts_names || []).slice(0, 8).join(', ') || 'None yet'}
            </p>
            <p className="muted" style={{ margin: '4px 0' }}>
              Assignment progress: {summary.assignment_progress?.covered || 0}/{summary.assignment_progress?.total || 0}
            </p>
          </div>
        ) : null}
        <div className="flex flex-wrap justify-end gap-2 mt-4">
          <button className="button secondary" type="button" onClick={() => navigate('/sales/field-reports')}>
            Back
          </button>
          {report.assignment_id ? (
            <button
              className="button secondary"
              type="button"
              onClick={() => navigate(`/sales/schedule/${report.assignment_id}`)}
            >
              Open Assignment
            </button>
          ) : null}
          {canEdit ? (
            <button
              className="button"
              type="button"
              onClick={() => navigate(`/sales/field-reports?assignmentId=${report.assignment_id}&mode=edit`)}
            >
              Edit Outcome
            </button>
          ) : null}
        </div>
      </section>
    </div>
  );
}
