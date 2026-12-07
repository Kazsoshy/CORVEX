import { useEffect, useMemo, useState } from 'react';
import { useLocation } from 'react-router-dom';
import {
  fetchFieldActivityReports,
  fetchFieldActivityReportById,
  fetchFieldActivityReportByVisit,
  fetchTodayFieldVisits,
  submitFieldActivityReport,
} from '../../api/collectorService';
import { formatCurrency, formatDisplayDate, formatDisplayDateTime } from '../../utils/formatters.js';
import { usePagination } from '../../hooks/usePagination';
import { isBrowserOnline } from '../../offline/connection.js';
import { saveOfflineRecord } from '../../offline/db.js';
import { DeviceQueue, loadWaiting } from '../../offline/DeviceQueue.jsx';
import { isCollectorAutoSyncEnabled } from '../../offline/prefs.js';
import { EmptyState } from '../shared/EmptyState';
import { LoadingState } from '../shared/LoadingState';
import { DetailRowsTable } from '../shared/DetailRowsTable';
import { Pagination } from '../shared/Pagination';
import { RowActionMenu } from '../shared/RowActionMenu';
import { StatusBadge } from '../StatusBadge';
import {
  cleanVisitOutcomeRemarks,
  formatVisitCode,
  followUpReasonLabel,
  reasonForNoPaymentLabel,
  reportPhotoSrc,
  visitOutcomeChip,
  visitOutcomeDetailPath,
  visitOutcomeListKey,
} from '../../utils/fieldActivityReports.js';

function VisitOutcomeDetailBody({ report, navigate }) {
  const isVisitOnly = report.report_id == null;
  const photoSrc = reportPhotoSrc(report.photo);
  const remarksText = cleanVisitOutcomeRemarks(report.remarks) || '—';

  return (
    <>
      <p className="muted" style={{ marginTop: 0 }}>
        {isVisitOnly
          ? 'Closed from No Payment on Today\'s Route — view only.'
          : 'Recorded outcome — view only. Ordinary closes do not need Branch Manager approval.'}
      </p>
      <DetailRowsTable
        rows={[
          { label: 'Report ID', value: report.report_id != null ? `FAR-${String(report.report_id).padStart(6, '0')}` : '—' },
          { label: 'Route visit', value: formatVisitCode(report.visit_id) },
          { label: 'Customer', value: report.customer_name || '—' },
          {
            label: 'Visit date',
            value: report.scheduled_date ? formatDisplayDate(report.scheduled_date) : '—',
          },
          { label: 'Submitted', value: formatDisplayDateTime(report.created_at) },
          {
            label: 'Outcome',
            value: <StatusBadge status={visitOutcomeChip(report.activity_type || report.visit_outcome)} />,
          },
          {
            label: 'Reason for no payment',
            value: reasonForNoPaymentLabel(report),
          },
          {
            label: 'Follow-up reason',
            value: followUpReasonLabel(report.follow_up_reason),
          },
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
          { label: 'Visit status', value: report.visit_status || '—' },
        ]}
      />

      <div style={{ marginTop: 16 }}>
        <h4 style={{ margin: '0 0 8px' }}>Remarks</h4>
        <p style={{ whiteSpace: 'pre-wrap', margin: 0 }}>{remarksText}</p>
      </div>

      {photoSrc ? (
        <div style={{ marginTop: 16 }}>
          <h4 style={{ margin: '0 0 8px' }}>Photo evidence</h4>
          <a href={photoSrc} target="_blank" rel="noreferrer">
            <img
              src={photoSrc}
              alt="Field evidence"
              style={{ maxWidth: '100%', maxHeight: 320, borderRadius: 8, border: '1px solid #E2E8F0' }}
            />
          </a>
        </div>
      ) : null}

      <div className="flex flex-wrap justify-end gap-2 mt-4">
        <button className="button secondary" type="button" style={{ minHeight: 44 }} onClick={() => navigate('/collector/field-reports')}>
          Back to Visit Outcomes
        </button>
        {report.customer_id ? (
          <button
            className="button ghost"
            type="button"
            style={{ minHeight: 44 }}
            onClick={() => navigate(`/collector/customers/${report.customer_id}?from=route`)}
          >
            Open customer
          </button>
        ) : null}
      </div>
    </>
  );
}

export const COLLECTOR_INCIDENT_ACTIVITIES = [
  'Payment Dispute',
  'Customer Refused',
  'Safety / Aggression',
  'Location Issue',
];

const INCIDENT_REPORT_TYPES = [
  'Safety / Aggression',
  'Location Issue',
];

const INCIDENT_SET = new Set(COLLECTOR_INCIDENT_ACTIVITIES);
const SEVERITIES = ['Low', 'Medium', 'High', 'Critical'];

function manilaToday() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

/** Calendar day in Asia/Manila. Do not use String(date).slice(0, 10) — UTC midnight shifts DATE values back a day. */
function manilaDateKey(value) {
  if (value == null || value === '') return '';
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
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

function isIncidentActivity(activityType) {
  return INCIDENT_SET.has(String(activityType || '').trim());
}

function visitLabel(visit) {
  if (!visit) return '—';
  const date = visit.scheduled_date ? formatDisplayDate(visit.scheduled_date) : '';
  return [visit.customer_name, date, visit.status].filter(Boolean).join(' · ');
}

export function FieldActivityReportsPage({ navigate, showToast }) {
  const location = useLocation();
  const search = new URLSearchParams(location.search);
  const preVisitId = search.get('visitId') || '';
  const preCustomerId = search.get('customer') || search.get('customerId') || '';
  const fromContext = search.get('from') || '';

  const [reports, setReports] = useState([]);
  const [visits, setVisits] = useState([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [listScope, setListScope] = useState('today');
  const [incidentOpen, setIncidentOpen] = useState(false);
  const [form, setForm] = useState({
    visit_id: preVisitId,
    activity_type: '',
    severity: '',
    remarks: '',
    promise_date: '',
    followup_reason: '',
    photo: '',
    photoName: '',
  });
  const [errors, setErrors] = useState({});
  const [deviceReports, setDeviceReports] = useState([]);

  async function loadDeviceReports() {
    try {
      setDeviceReports(await loadWaiting('field_activity_reports'));
    } catch {
      setDeviceReports([]);
    }
  }

  async function loadReports() {
    setLoading(true);
    const [reportsResult, visitsResult] = await Promise.all([
      fetchFieldActivityReports(),
      fetchTodayFieldVisits(),
    ]);

    if (reportsResult.success) setReports(reportsResult.data || []);
    const loadedVisits = visitsResult.success ? visitsResult.data || [] : [];
    setVisits(loadedVisits);

    setForm((prev) => {
      if (prev.visit_id) return prev;
      const matched =
        (preVisitId && loadedVisits.find((v) => String(v.visit_id) === String(preVisitId)))
        || (preCustomerId && loadedVisits.find((v) => String(v.customer_id) === String(preCustomerId)))
        || null;
      if (matched) return { ...prev, visit_id: String(matched.visit_id) };
      if (preVisitId) return { ...prev, visit_id: String(preVisitId) };
      return prev;
    });

    await loadDeviceReports();
    setLoading(false);
  }

  useEffect(() => {
    loadReports();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preVisitId, preCustomerId]);

  function composeRemarks() {
    return [
      form.activity_type === 'Promise to Pay' && form.promise_date
        ? `Promised pay date: ${form.promise_date}`
        : null,
      form.activity_type === 'Follow-up' && String(form.followup_reason || '').trim()
        ? `Follow-up reason: ${String(form.followup_reason).trim()}`
        : null,
      form.remarks.trim(),
    ].filter(Boolean).join('\n');
  }

  async function keepReportOnDevice() {
    const visit = visits.find((row) => String(row.visit_id) === String(form.visit_id));
    await saveOfflineRecord({
      tableName: 'field_activity_reports',
      payload: {
        visit_id: Number(form.visit_id),
        activity_type: form.activity_type,
        severity: isIncidentActivity(form.activity_type) ? form.severity : undefined,
        remarks: composeRemarks(),
        photo: form.photo,
        customer_name: visit?.customer_name || '',
        visit_status: visit?.status || '',
      },
    });
    showToast(
      isCollectorAutoSyncEnabled()
        ? 'Saved on this device. It will sync when you are online.'
        : 'Saved on this device. Send it from Settings while auto-sync is off.',
      'success'
    );
    setForm({
      visit_id: form.visit_id,
      activity_type: '',
      severity: '',
      remarks: '',
      promise_date: '',
      followup_reason: '',
      photo: '',
      photoName: '',
    });
    await loadDeviceReports();
  }

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (submitting) return;

    const nextErrors = {};
    if (!form.visit_id) nextErrors.visit_id = 'Select a customer / route stop.';
    if (!form.activity_type) nextErrors.activity_type = 'Select an activity / outcome.';
    if (isIncidentActivity(form.activity_type) && !form.severity) {
      nextErrors.severity = 'Select a severity for incident/issue activities.';
    }
    if (form.activity_type === 'Promise to Pay' && !form.promise_date) {
      nextErrors.promise_date = 'Enter the promised payment date.';
    }
    if (form.activity_type === 'Follow-up' && !String(form.followup_reason || '').trim()) {
      nextErrors.followup_reason = 'Enter why a follow-up is needed (e.g. customer unavailable).';
    }
    if (!form.remarks.trim()) nextErrors.remarks = 'Remarks are required.';
    if (form.remarks.trim().length > 4000) nextErrors.remarks = 'Remarks must be 4000 characters or fewer.';
    if (!form.photo) nextErrors.photo = 'Photo evidence is required.';
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length) return;

    if (!isBrowserOnline()) {
      await keepReportOnDevice();
      return;
    }

    setSubmitting(true);
    const result = await submitFieldActivityReport({
      visit_id: Number(form.visit_id),
      activity_type: form.activity_type,
      severity: isIncidentActivity(form.activity_type) ? form.severity : undefined,
      remarks: composeRemarks(),
      photo: form.photo,
    });
    setSubmitting(false);

    if (result.success) {
      const reportId = result.data?.report_id;
      showToast(
        result.message || 'Incident recorded. Your Branch Manager can review escalations from here.',
        'success'
      );
      setForm({
        visit_id: form.visit_id,
        activity_type: '',
        severity: '',
        remarks: '',
        promise_date: '',
        followup_reason: '',
        photo: '',
        photoName: '',
      });
      setErrors({});
      if (reportId) {
        navigate(`/collector/field-reports/${reportId}`);
      } else {
        loadReports();
      }
    } else if (result.offline) {
      await keepReportOnDevice();
    } else {
      showToast(result.message || 'Failed to submit report.', 'error');
    }
  };

  const today = manilaToday();
  const filteredReports = useMemo(() => {
    if (listScope === 'all') return reports;
    return reports.filter((report) => {
      // Operational date = visit scheduled_date (same rule as BM Today filter).
      const dateKey = manilaDateKey(report.scheduled_date) || manilaDateKey(report.created_at);
      if (listScope === 'today') return dateKey === today;
      return dateKey && dateKey < today;
    });
  }, [reports, listScope, today]);

  const pagination = usePagination(filteredReports, { resetKey: listScope });
  const showSeverity = isIncidentActivity(form.activity_type);

  if (loading) return <LoadingState message="Loading field activity reports..." />;

  return (
    <div className="page">
      <section className="panel content-panel">
        <div className="panel-section-header">
          <div>
            <h3>Visit Outcomes</h3>
            <p className="muted">
              Closed unpaid stops from No Payment on Today&apos;s Route. Paid stops stay in Collection Log.
              Ordinary outcomes do not need Branch Manager approval.
              {fromContext === 'route' ? ' Opened from Today\'s Route.' : ''}
            </p>
          </div>
          <button
            className="button secondary"
            type="button"
            style={{ minHeight: 44 }}
            onClick={() => setIncidentOpen((open) => !open)}
          >
            {incidentOpen ? 'Hide incident form' : 'Report an incident'}
          </button>
        </div>

        {deviceReports.length ? <DeviceQueue rows={deviceReports} /> : null}

        {incidentOpen ? <form className="field-report-form" onSubmit={handleSubmit}>
          <div className="field-report-filter-row">
            <label className="field-report-field">
              <span>Customer / Route Stop<span className="required">*</span></span>
              <select
                className="filter-select"
                value={form.visit_id}
                onChange={(e) => setForm((p) => ({ ...p, visit_id: e.target.value }))}
              >
                <option value="">Select customer / route stop</option>
                {visits.map((visit) => (
                  <option key={visit.visit_id} value={visit.visit_id}>
                    {visitLabel(visit)}
                  </option>
                ))}
              </select>
              {errors.visit_id ? <p className="form-error">{errors.visit_id}</p> : null}
            </label>

            <label className="field-report-field">
              <span>Incident<span className="required">*</span></span>
              <select
                className="filter-select"
                value={form.activity_type}
                onChange={(e) => {
                  const nextType = e.target.value;
                  setForm((p) => ({
                    ...p,
                    activity_type: nextType,
                    severity: nextType ? p.severity : '',
                    promise_date: '',
                    followup_reason: '',
                  }));
                }}
              >
                <option value="">Select incident</option>
                {INCIDENT_REPORT_TYPES.map((type) => (
                  <option key={type} value={type}>{type}</option>
                ))}
              </select>
              <p className="muted" style={{ margin: '6px 0 0' }}>
                Safety or location only. This does not close the stop or record a payment.
              </p>
              {errors.activity_type ? <p className="form-error">{errors.activity_type}</p> : null}
            </label>
          </div>

          {!visits.length ? (
            <p className="field-report-hint">
              No assigned visits for today. Reports can be filed once a route stop is published for you.
            </p>
          ) : null}

          {showSeverity ? (
            <div className="form-group field-report-block">
              <label>Severity<span className="required">*</span></label>
              <select
                className="filter-select"
                value={form.severity}
                onChange={(e) => setForm((p) => ({ ...p, severity: e.target.value }))}
              >
                <option value="">Select severity</option>
                {SEVERITIES.map((level) => (
                  <option key={level} value={level}>{level}</option>
                ))}
              </select>
              {errors.severity ? <p className="form-error">{errors.severity}</p> : null}
            </div>
          ) : null}

          {form.activity_type === 'Promise to Pay' ? (
            <div className="form-group field-report-block">
              <label>Promised pay date<span className="required">*</span></label>
              <input
                type="date"
                className="input"
                value={form.promise_date}
                min={today}
                onChange={(e) => setForm((p) => ({ ...p, promise_date: e.target.value }))}
              />
              {errors.promise_date ? <p className="form-error">{errors.promise_date}</p> : null}
            </div>
          ) : null}

          {form.activity_type === 'Follow-up' ? (
            <div className="form-group field-report-block">
              <label>Follow-up reason<span className="required">*</span></label>
              <input
                type="text"
                className="input"
                value={form.followup_reason}
                onChange={(e) => setForm((p) => ({ ...p, followup_reason: e.target.value }))}
                placeholder="e.g. Customer unavailable, needs callback, disputed balance"
              />
              {errors.followup_reason ? <p className="form-error">{errors.followup_reason}</p> : null}
            </div>
          ) : null}

          <div className="form-group field-report-block">
            <label>Remarks<span className="required">*</span></label>
            <textarea
              rows={3}
              placeholder="Describe the collection outcome, promise to pay, customer availability, or incident details."
              value={form.remarks}
              onChange={(e) => setForm((p) => ({ ...p, remarks: e.target.value }))}
            />
            {errors.remarks ? <p className="form-error">{errors.remarks}</p> : null}
          </div>

          <div className="form-group field-report-block">
            <label>Photo Evidence<span className="required">*</span></label>
            <p className="muted" style={{ marginTop: 0, marginBottom: 8 }}>
              Capture payment proof, storefront, location issue, or other field evidence.
            </p>
            <input
              type="file"
              accept="image/*"
              capture="environment"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (!file) {
                  setForm((p) => ({ ...p, photo: '', photoName: '' }));
                  return;
                }
                if (!file.type.startsWith('image/')) {
                  setErrors((prev) => ({ ...prev, photo: 'Please select an image file.' }));
                  return;
                }
                if (file.size > 700_000) {
                  setErrors((prev) => ({ ...prev, photo: 'Image must be 700 KB or smaller.' }));
                  return;
                }
                const reader = new FileReader();
                reader.onload = () => {
                  setForm((p) => ({
                    ...p,
                    photo: typeof reader.result === 'string' ? reader.result : '',
                    photoName: file.name,
                  }));
                  setErrors((prev) => {
                    const next = { ...prev };
                    delete next.photo;
                    return next;
                  });
                };
                reader.readAsDataURL(file);
              }}
            />
            {form.photoName ? <p className="muted">Selected: {form.photoName}</p> : null}
            {form.photo ? (
              <img
                src={form.photo}
                alt="Report preview"
                style={{ marginTop: 8, maxWidth: 200, maxHeight: 140, borderRadius: 8, border: '1px solid #E2E8F0' }}
              />
            ) : null}
            {errors.photo ? <p className="form-error">{errors.photo}</p> : null}
          </div>

          <div className="flex justify-end">
            <button className="button" type="submit" disabled={submitting || !visits.length}>
              {submitting ? 'Submitting…' : 'Submit incident'}
            </button>
          </div>
        </form> : null}
      </section>

      <section className="panel content-panel">
        <div className="list-section-header">
          <h3>Closed unpaid stops</h3>
          <div className="segmented-control">
            {[
              { key: 'today', label: 'Today' },
              { key: 'history', label: 'History' },
              { key: 'all', label: 'All' },
            ].map((option) => (
              <button
                key={option.key}
                className={listScope === option.key ? 'segment active' : 'segment'}
                type="button"
                onClick={() => setListScope(option.key)}
              >
                {option.label}
              </button>
            ))}
          </div>
        </div>

        {filteredReports.length ? (
          <>
            <div className="corvex-table-wrapper">
              <table className="corvex-table">
                <thead>
                  <tr>
                    <th>Customer</th>
                    <th>Visit date</th>
                    <th>Outcome</th>
                    <th>Reason for no payment</th>
                    <th>Next visit date</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {pagination.paginatedData.map((report) => {
                    const detailPath = visitOutcomeDetailPath(report);
                    const visitDate = report.scheduled_date
                      ? formatDisplayDate(report.scheduled_date)
                      : (report.created_at ? formatDisplayDate(report.created_at) : '—');
                    return (
                      <tr
                        key={visitOutcomeListKey(report)}
                        className="clickable-row"
                        onClick={() => navigate(detailPath)}
                      >
                        <td>
                          <strong>{report.customer_name || 'Customer'}</strong>
                          <div className="muted" style={{ fontSize: '0.8rem' }}>
                            {formatVisitCode(report.visit_id)}
                          </div>
                        </td>
                        <td>{visitDate}</td>
                        <td>
                          <StatusBadge status={visitOutcomeChip(report.activity_type || report.visit_outcome)} />
                        </td>
                        <td>{reasonForNoPaymentLabel(report)}</td>
                        <td>
                          {report.next_visit_date
                            ? formatDisplayDate(report.next_visit_date)
                            : '—'}
                        </td>
                        <td className="table-actions" onClick={(e) => e.stopPropagation()}>
                          <RowActionMenu
                            label={`Actions for ${report.customer_name || 'outcome'}`}
                            items={[
                              {
                                key: 'view',
                                label: 'View',
                                onSelect: () => navigate(detailPath),
                              },
                              report.customer_id
                                ? {
                                  key: 'customer',
                                  label: 'Open customer (read-only)',
                                  onSelect: () => navigate(`/collector/customers/${report.customer_id}?from=route`),
                                }
                                : null,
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
            title="No visit outcomes yet."
            description={listScope === 'today' ? 'No outcomes for today.' : 'Unpaid stops are recorded with No Payment on Today\'s Route.'}
          />
        )}
      </section>

    </div>
  );
}

export function FieldActivityReportDetailPage({ reportId, visitId, navigate, showToast }) {
  const [report, setReport] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  useEffect(() => {
    async function load() {
      if (!reportId && !visitId) {
        setError('No outcome id provided.');
        setLoading(false);
        return;
      }
      setLoading(true);
      const result = visitId
        ? await fetchFieldActivityReportByVisit(visitId)
        : await fetchFieldActivityReportById(reportId);
      if (result.success && result.data) {
        setReport(result.data);
        setError(null);
      } else {
        setReport(null);
        setError(result.message || 'Outcome not found.');
        showToast?.(result.message || 'Outcome not found.', 'error');
      }
      setLoading(false);
    }
    load();
  }, [reportId, visitId, showToast]);

  if (loading) return <LoadingState message="Loading visit outcome..." />;
  if (error || !report) {
    return (
      <EmptyState
        title="Outcome not found"
        description={error || 'This visit outcome is not on your account.'}
        actionLabel="Back to Visit Outcomes"
        onAction={() => navigate('/collector/field-reports')}
      />
    );
  }

  return (
    <div className="page">
      <section className="panel content-panel">
        <div className="panel-section-header">
          <h3>Visit Outcome</h3>
        </div>
        <VisitOutcomeDetailBody report={report} navigate={navigate} />
      </section>
    </div>
  );
}
