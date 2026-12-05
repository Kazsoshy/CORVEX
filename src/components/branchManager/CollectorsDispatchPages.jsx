import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { EmptyState } from '../shared/EmptyState';
import { LoadingState } from '../shared/LoadingState';
import { ConfirmModal } from '../shared/ConfirmModal';
import { Pagination } from '../shared/Pagination';
import { usePagination } from '../../hooks/usePagination';
import { StatusBadge } from '../StatusBadge';
import { StatsGrid } from '../shared/StatsGrid';
import { RowActionsMenu } from '../shared/RowActionMenu';
import { formatCurrency, formatDisplayDate } from '../../utils/formatters.js';
import { getCurrentUser } from '../../api/authService.js';
import {
  getBranchStaff,
  getCollectorRouteHistory,
  getCollectorRouteDetail,
  fetchCollectorUnavailability,
  updateCollectorUnavailability,
  fetchCollectorBookCoverage,
  createCollectorBookCoverage,
  cancelCollectorBookCoverage,
  getSpotCashPickups,
} from '../../api/branchManagerService.js';
import { SpotCashPickupsPanel } from './SpotCashPickupsPanel.jsx';
import { useI18n } from '../../i18n/I18nProvider.jsx';

function manilaDateInputValue() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function isOrgScopeUser(user) {
  return ['operating_manager', 'super_admin'].includes(user?.role?.slug);
}

function normalizeRouteStatus(status) {
  const value = String(status || 'No Route');
  if (value === 'Done') return 'Completed';
  return value;
}

function hasMapableStops(collector) {
  return Number(collector?.todayStops || 0) > 0 || Boolean(collector?.hasMapStops);
}

function availabilityLabel(collector) {
  if (collector?.unavailable) return 'Unavailable';
  if (collector?.unavailabilityRequested) return 'Requested';
  if ((collector?.coveringFor || []).length) return 'Covering';
  if ((collector?.coveredBy || []).length) return 'Covered';
  return 'Available';
}

function primaryHasActiveCover(coverageList, primaryId) {
  return (coverageList || []).some((row) => String(row.primary_collector_id) === String(primaryId));
}

function coveringRoutePublished(row) {
  return Number(row?.covering_published_stops || 0) > 0;
}

function dayCountLabel(start, end) {
  const s = new Date(`${String(start || '').slice(0, 10)}T00:00:00`);
  const e = new Date(`${String(end || start || '').slice(0, 10)}T00:00:00`);
  if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime())) return '';
  const n = Math.max(1, Math.round((e - s) / 86400000) + 1);
  return `${n} day${n === 1 ? '' : 's'}`;
}

function requestDateLabel(row) {
  const days = dayCountLabel(row.start_date, row.end_date);
  return `${formatDisplayDate(row.start_date)}${days ? ` · ${days}` : ''}`;
}

const COVERAGE_STAGES = ['Requested', 'Confirmed', 'Cover assigned', 'Route published'];

function coverageStageIndex(row, coverRow) {
  if (coverRow) return coveringRoutePublished(coverRow) ? 3 : 2;
  return row.status === 'Confirmed' ? 1 : 0;
}

function StageIndicator({ current }) {
  return (
    <ol
      aria-label="Coverage progress"
      style={{
        display: 'flex',
        flexWrap: 'wrap',
        gap: 6,
        listStyle: 'none',
        padding: 0,
        margin: '8px 0 0',
        fontSize: '0.78rem',
      }}
    >
      {COVERAGE_STAGES.map((label, idx) => {
        const done = idx < current;
        const active = idx === current;
        return (
          <li
            key={label}
            aria-current={active ? 'step' : undefined}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              padding: '2px 8px',
              borderRadius: 999,
              border: '1px solid var(--border, #E2E8F0)',
              background: active ? 'var(--brand, #153450)' : done ? 'var(--sky-08, #eef4fa)' : 'transparent',
              color: active ? '#fff' : done ? 'var(--text, #0B2133)' : 'var(--text-secondary)',
              fontWeight: active ? 700 : 500,
            }}
          >
            {done ? '✓ ' : ''}
            {label}
          </li>
        );
      })}
    </ol>
  );
}

function SummaryPill({ label, value, tone = 'neutral' }) {
  const warn = tone === 'warn';
  return (
    <span className={`dispatch-summary-pill${warn ? ' dispatch-summary-pill--warn' : ''}`}>
      <strong>{value}</strong>
      {label}
    </span>
  );
}

function BookCoveragePanel({
  dispatchDate,
  collectors,
  showToast,
  onChanged,
  opsBase,
  navigate,
}) {
  const { t } = useI18n();
  const [unavailability, setUnavailability] = useState([]);
  const [coverage, setCoverage] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [confirmRow, setConfirmRow] = useState(null);
  const [rejectRow, setRejectRow] = useState(null);
  const [cancelRow, setCancelRow] = useState(null);
  const [rejectReason, setRejectReason] = useState('');
  const assignFormRef = useRef(null);
  const [form, setForm] = useState({
    primary_collector_id: '',
    covering_collector_id: '',
    start_date: '',
    end_date: '',
    notes: '',
    unavailability_id: '',
  });

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      const [uRes, cRes] = await Promise.all([
        fetchCollectorUnavailability({ date: dispatchDate }),
        fetchCollectorBookCoverage({ date: dispatchDate }),
      ]);
      if (cancelled) return;
      setUnavailability(uRes.success ? (uRes.data || []) : []);
      setCoverage(cRes.success ? (cRes.data || []) : []);
      setLoading(false);
    }
    load();
    return () => { cancelled = true; };
  }, [dispatchDate]);

  const requestedCount = unavailability.filter((row) => row.status === 'Requested').length;
  const confirmedUnavailability = unavailability.filter((row) => row.status === 'Confirmed');
  const confirmedNeedingCover = confirmedUnavailability.filter(
    (row) => !primaryHasActiveCover(coverage, row.collector_id)
  );

  const coveringCandidates = useMemo(() => {
    const list = (collectors || [])
      .filter((c) => String(c.status || 'Active') === 'Active' && !c.unavailable)
      .filter((c) => String(c.id) !== String(form.primary_collector_id));
    return [...list].sort((a, b) => {
      const aEmpty = Number(a.todayStops || 0) === 0 ? 0 : 1;
      const bEmpty = Number(b.todayStops || 0) === 0 ? 0 : 1;
      if (aEmpty !== bEmpty) return aEmpty - bEmpty;
      return Number(a.accountBookSize || 0) - Number(b.accountBookSize || 0);
    });
  }, [collectors, form.primary_collector_id]);

  useEffect(() => {
    if (!confirmedNeedingCover.length) return;
    if (form.unavailability_id) {
      const selected = confirmedNeedingCover.find(
        (r) => String(r.unavailability_id) === String(form.unavailability_id)
      );
      if (!selected) {
        setForm((prev) => ({
          ...prev,
          unavailability_id: '',
          primary_collector_id: '',
          covering_collector_id: '',
          start_date: '',
          end_date: '',
        }));
        return;
      }
      const start = selected.start_date?.slice(0, 10) || '';
      const end = selected.end_date?.slice(0, 10) || '';
      if (form.start_date === start && form.end_date === end) return;
      setForm((prev) => ({ ...prev, start_date: start, end_date: end }));
      return;
    }
    if (confirmedNeedingCover.length === 1) {
      const only = confirmedNeedingCover[0];
      setForm((prev) => ({
        ...prev,
        unavailability_id: String(only.unavailability_id),
        primary_collector_id: String(only.collector_id),
        start_date: only.start_date?.slice(0, 10) || '',
        end_date: only.end_date?.slice(0, 10) || '',
      }));
    }
  }, [confirmedNeedingCover, form.unavailability_id, form.start_date, form.end_date]);

  async function refreshLists() {
    const [uRes, cRes] = await Promise.all([
      fetchCollectorUnavailability({ date: dispatchDate }),
      fetchCollectorBookCoverage({ date: dispatchDate }),
    ]);
    setUnavailability(uRes.success ? (uRes.data || []) : []);
    setCoverage(cRes.success ? (cRes.data || []) : []);
    onChanged?.();
  }

  function startAssign(row) {
    setForm({
      primary_collector_id: String(row.collector_id),
      covering_collector_id: '',
      start_date: row.start_date?.slice(0, 10) || '',
      end_date: row.end_date?.slice(0, 10) || '',
      notes: '',
      unavailability_id: String(row.unavailability_id),
    });
    window.setTimeout(() => {
      assignFormRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 50);
  }

  async function runConfirm() {
    if (!confirmRow) return;
    const confirmed = confirmRow;
    setBusy(true);
    const res = await updateCollectorUnavailability(confirmed.unavailability_id, { status: 'Confirmed' });
    setBusy(false);
    if (res.success) {
      showToast?.(res.message || 'Unavailability confirmed.', 'success');
      setConfirmRow(null);
      setForm((prev) => ({
        ...prev,
        primary_collector_id: String(confirmed.collector_id),
        start_date: confirmed.start_date?.slice(0, 10) || '',
        end_date: confirmed.end_date?.slice(0, 10) || '',
        unavailability_id: String(confirmed.unavailability_id),
        covering_collector_id: '',
      }));
      await refreshLists();
      window.setTimeout(() => {
        assignFormRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 60);
    } else {
      showToast?.(res.message || 'Could not confirm.', 'error');
    }
  }

  async function runReject() {
    const notes = rejectReason.trim();
    if (!rejectRow) return;
    if (!notes) {
      showToast?.('Enter a reason for declining.', 'error');
      return;
    }
    setBusy(true);
    const res = await updateCollectorUnavailability(rejectRow.unavailability_id, {
      status: 'Rejected',
      review_notes: notes,
    });
    setBusy(false);
    if (res.success) {
      showToast?.(res.message || 'Unavailability declined.', 'success');
      setRejectRow(null);
      setRejectReason('');
      await refreshLists();
    } else {
      showToast?.(res.message || 'Could not decline.', 'error');
    }
  }

  async function createCoverage(e) {
    e.preventDefault();
    if (!form.unavailability_id || !form.primary_collector_id || !form.covering_collector_id || !form.start_date) {
      showToast?.('Select a confirmed request and a covering collector.', 'error');
      return;
    }
    if (primaryHasActiveCover(coverage, form.primary_collector_id)) {
      showToast?.('This collector already has an active whole-book cover.', 'error');
      return;
    }
    setBusy(true);
    const res = await createCollectorBookCoverage({
      primary_collector_id: Number(form.primary_collector_id),
      covering_collector_id: Number(form.covering_collector_id),
      start_date: form.start_date,
      end_date: form.end_date || form.start_date,
      notes: form.notes || undefined,
      unavailability_id: Number(form.unavailability_id),
    });
    setBusy(false);
    if (res.success) {
      showToast?.(res.message || 'Coverage created.', 'success');
      const coveringId = form.covering_collector_id;
      setForm({
        primary_collector_id: '',
        covering_collector_id: '',
        start_date: '',
        end_date: '',
        notes: '',
        unavailability_id: '',
      });
      await refreshLists();
      if (coveringId && navigate && opsBase) {
        navigate(`${opsBase}/field-operations/collectors/${coveringId}?date=${encodeURIComponent(dispatchDate)}`);
      }
    } else {
      showToast?.(res.message || 'Could not create coverage.', 'error');
    }
  }

  async function runCancelCoverage() {
    const row = cancelRow;
    if (!row) return;
    if (coveringRoutePublished(row)) {
      showToast?.('Cannot cancel cover after the covering collector has a published route.', 'error');
      setCancelRow(null);
      return;
    }
    setBusy(true);
    const res = await cancelCollectorBookCoverage(row.coverage_id);
    setBusy(false);
    if (res.success) {
      showToast?.(res.message || 'Coverage cancelled.', 'success');
      setCancelRow(null);
      await refreshLists();
    } else {
      showToast?.(res.message || 'Could not cancel coverage.', 'error');
    }
  }

  function openDispatch(collectorId) {
    if (!navigate || !opsBase) return;
    navigate(`${opsBase}/field-operations/collectors/${collectorId}?date=${encodeURIComponent(dispatchDate)}`);
  }

  return (
    <>
      <section className="panel content-panel collector-dispatch-panel relative overflow-hidden" aria-busy={loading}>
        <div className="dispatch-section-header">
          <div className="dispatch-section-heading">
            <h3>{t('dispatch.coverage.title')}</h3>
            <p className="dispatch-section-subtitle">
              {formatDisplayDate(dispatchDate)} · Review collector leave requests, confirm unavailability, assign temporary whole-book cover, and publish the covering collector&apos;s route.
            </p>
          </div>
          <div className="dispatch-section-actions">
            <div className="dispatch-summary-pills">
              <SummaryPill label="Requested" value={requestedCount} tone={requestedCount > 0 ? 'warn' : 'neutral'} />
              <SummaryPill
                label="Confirmed"
                value={confirmedUnavailability.length}
                tone={confirmedNeedingCover.length > 0 ? 'warn' : 'neutral'}
              />
              <SummaryPill label="Active covers" value={coverage.length} />
              {confirmedNeedingCover.length ? (
                <SummaryPill label="need cover" value={confirmedNeedingCover.length} tone="warn" />
              ) : null}
            </div>
          </div>
        </div>

        {loading ? (
          <LoadingState message="Loading unavailability and coverage…" />
        ) : (
          <>
            {confirmedNeedingCover.length ? (
              <div ref={assignFormRef} className="coverage-assign-box">
                <h4 className="coverage-assign-box__title">Assign Temporary Whole-Book Cover</h4>
                <form onSubmit={createCoverage}>
                  <div className="coverage-assign-form">
                    <label className="flex flex-col gap-1 text-sm">
                      <span>Confirmed request</span>
                      <select
                        className="filter-select"
                        value={form.unavailability_id}
                        onChange={(e) => {
                          const id = e.target.value;
                          const row = confirmedNeedingCover.find((r) => String(r.unavailability_id) === id);
                          setForm((p) => ({
                            ...p,
                            unavailability_id: id,
                            primary_collector_id: row ? String(row.collector_id) : '',
                            covering_collector_id: '',
                            start_date: row?.start_date?.slice(0, 10) || '',
                            end_date: row?.end_date?.slice(0, 10) || '',
                          }));
                        }}
                      >
                        <option value="">Select confirmed request…</option>
                        {confirmedNeedingCover.map((row) => (
                          <option key={row.unavailability_id} value={row.unavailability_id}>
                            {row.collector_name}
                            {' · '}
                            {requestDateLabel(row)}
                            {row.reason ? ` · ${row.reason}` : ''}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="flex flex-col gap-1 text-sm">
                      <span>Covering collector</span>
                      <select
                        className="filter-select"
                        value={form.covering_collector_id}
                        onChange={(e) => setForm((p) => ({ ...p, covering_collector_id: e.target.value }))}
                      >
                        <option value="">Select collector…</option>
                        {coveringCandidates.map((c) => {
                          const suggested = Number(c.todayStops || 0) === 0;
                          return (
                            <option key={c.id} value={c.id}>
                              {suggested ? `${c.name} (suggested — no route today)` : c.name}
                            </option>
                          );
                        })}
                      </select>
                    </label>
                    <label className="flex flex-col gap-1 text-sm">
                      <span>From</span>
                      <input type="date" className="input" value={form.start_date} readOnly />
                    </label>
                    <label className="flex flex-col gap-1 text-sm">
                      <span>To</span>
                      <input type="date" className="input" value={form.end_date} readOnly />
                    </label>
                    <button className="button" type="submit" disabled={busy || !form.unavailability_id}>
                      Create cover
                    </button>
                  </div>
                  <p className="dispatch-cell-meta" style={{ marginTop: 8, marginBottom: 0 }}>
                    Dates are locked to the confirmed request. Collectors with no published route today are listed first as suggestions.
                  </p>
                </form>
              </div>
            ) : null}

            <div className="coverage-grid">
              <div className="coverage-column">
                <div className="coverage-column__header">
                  <h4>Collector Unavailability Requests</h4>
                  <span className="coverage-column__count">{unavailability.length}</span>
                </div>
                {unavailability.length ? (
                  <ul className="coverage-list">
                    {unavailability.map((row) => {
                      const coverRow = coverage.find(
                        (c) => String(c.primary_collector_id) === String(row.collector_id)
                      );
                      const hasCover = Boolean(coverRow);
                      const stage = coverageStageIndex(row, coverRow);
                      return (
                        <li key={row.unavailability_id} className="coverage-item-card">
                          <div className="coverage-item-card__head">
                            <strong>{row.collector_name}</strong>
                            <StatusBadge status={row.status} />
                          </div>
                          <div style={{ marginTop: 4, fontSize: '0.86rem' }}>{requestDateLabel(row)}</div>
                          <div className="dispatch-cell-meta">
                            {row.reason || 'No reason given'}
                          </div>
                          <StageIndicator current={stage} />
                          {(row.status === 'Requested' || (row.status === 'Confirmed' && !hasCover) || hasCover) ? (
                            <div className="coverage-item-card__actions">
                              {row.status === 'Requested' ? (
                                <>
                                  <button className="button" type="button" disabled={busy} onClick={() => setConfirmRow(row)}>
                                    Confirm
                                  </button>
                                  <button
                                    className="button ghost"
                                    type="button"
                                    disabled={busy}
                                    onClick={() => {
                                      setRejectReason('');
                                      setRejectRow(row);
                                    }}
                                  >
                                    Decline
                                  </button>
                                </>
                              ) : null}
                              {row.status === 'Confirmed' && !hasCover ? (
                                <button className="button" type="button" disabled={busy} onClick={() => startAssign(row)}>
                                  Assign cover
                                </button>
                              ) : null}
                              {hasCover ? (
                                <span className="dispatch-cell-meta" style={{ marginTop: 0 }}>
                                  Covered by <strong>{coverRow.covering_collector_name}</strong>
                                </span>
                              ) : null}
                            </div>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <div className="dispatch-empty-inline">
                    <p className="dispatch-empty-inline__title">No unavailability requests</p>
                    <p className="dispatch-empty-inline__desc">
                      Collector leave or unavailability requests for {formatDisplayDate(dispatchDate)} will appear here.
                    </p>
                  </div>
                )}
              </div>

              <div className="coverage-column">
                <div className="coverage-column__header">
                  <h4>Temporary Book Coverage</h4>
                  <span className="coverage-column__count">{coverage.length}</span>
                </div>
                {coverage.length ? (
                  <ul className="coverage-list">
                    {coverage.map((row) => {
                      const locked = coveringRoutePublished(row);
                      const publishedStops = Number(row.covering_published_stops || 0);
                      return (
                        <li key={row.coverage_id} className="coverage-item-card">
                          <div className="coverage-item-card__head">
                            <strong>{row.primary_collector_name}</strong>
                            <StatusBadge status={locked ? 'Published' : 'No Route'} />
                          </div>
                          <div style={{ marginTop: 4, fontSize: '0.86rem' }}>
                            Covered by <strong>{row.covering_collector_name}</strong>
                            {' · '}
                            {requestDateLabel(row)}
                          </div>
                          <div className="dispatch-cell-meta">
                            {locked
                              ? `Route published · ${publishedStops} stop${publishedStops === 1 ? '' : 's'}`
                              : 'Route not published yet'}
                          </div>
                          {!locked ? (
                            <p
                              role="alert"
                              style={{ margin: '8px 0 0', color: 'var(--warning, #b45309)', fontSize: '0.82rem', lineHeight: 1.4 }}
                            >
                              No published route for {row.covering_collector_name} yet — customers on this book are not on any route.
                            </p>
                          ) : (
                            <p className="dispatch-cell-meta" style={{ margin: '6px 0 0' }}>
                              Covering collector already has a published route — cancel disabled.
                            </p>
                          )}
                          <div className="coverage-item-card__actions">
                            {navigate && opsBase ? (
                              <button
                                className={locked ? 'button secondary' : 'button'}
                                type="button"
                                onClick={() => openDispatch(row.covering_collector_id)}
                              >
                                View {row.covering_collector_name}&apos;s dispatch
                              </button>
                            ) : null}
                            {!locked ? (
                              <button className="button danger" type="button" disabled={busy} onClick={() => setCancelRow(row)}>
                                Cancel cover
                              </button>
                            ) : null}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <div className="dispatch-empty-inline">
                    <p className="dispatch-empty-inline__title">No active whole-book covers</p>
                    <p className="dispatch-empty-inline__desc">
                      Once an unavailability request is confirmed, assign a covering collector to temporarily cover their portfolio.
                    </p>
                  </div>
                )}
              </div>
            </div>
          </>
        )}
      </section>

      <ConfirmModal
        open={Boolean(confirmRow)}
        title="Confirm unavailability"
        description="Confirm this collector request so you can assign temporary whole-book cover."
        details={confirmRow ? [
          { label: 'Collector', value: confirmRow.collector_name },
          { label: 'From', value: formatDisplayDate(confirmRow.start_date) },
          { label: 'To', value: formatDisplayDate(confirmRow.end_date) },
          { label: 'Reason', value: confirmRow.reason || 'No reason given', fullWidth: true },
        ] : []}
        confirmLabel="Confirm request"
        busy={busy}
        onConfirm={runConfirm}
        onCancel={() => !busy && setConfirmRow(null)}
      />

      <ConfirmModal
        open={Boolean(rejectRow)}
        title="Decline unavailability"
        description="Tell the collector why this request is declined."
        details={rejectRow ? [
          { label: 'Collector', value: rejectRow.collector_name },
          { label: 'From', value: formatDisplayDate(rejectRow.start_date) },
          { label: 'To', value: formatDisplayDate(rejectRow.end_date) },
          { label: 'Their reason', value: rejectRow.reason || 'No reason given', fullWidth: true },
        ] : []}
        confirmLabel="Decline request"
        confirmTone="danger"
        busy={busy}
        onConfirm={runReject}
        onCancel={() => {
          if (busy) return;
          setRejectRow(null);
          setRejectReason('');
        }}
      >
        <label className="flex flex-col gap-1 text-sm" style={{ marginBottom: 12 }}>
          Reason for declining
          <textarea
            className="input"
            rows={3}
            value={rejectReason}
            onChange={(e) => setRejectReason(e.target.value)}
            placeholder="Required"
            disabled={busy}
          />
        </label>
      </ConfirmModal>

      <ConfirmModal
        open={Boolean(cancelRow)}
        title="Cancel temporary cover"
        description="The covering collector will no longer cover this book. This cannot be undone."
        details={cancelRow ? [
          { label: 'Collector on leave', value: cancelRow.primary_collector_name },
          { label: 'Covered by', value: cancelRow.covering_collector_name },
          { label: 'Dates', value: requestDateLabel(cancelRow), fullWidth: true },
        ] : []}
        confirmLabel="Cancel cover"
        cancelLabel="Keep cover"
        confirmTone="danger"
        busy={busy}
        busyLabel="Cancelling…"
        onConfirm={runCancelCoverage}
        onCancel={() => !busy && setCancelRow(null)}
      />
    </>
  );
}

function territoryNames(collector) {
  return (collector?.territories || [])
    .map((t) => t.territory_name || t.name)
    .filter(Boolean);
}

function zonesLabel(collector) {
  const names = territoryNames(collector);
  return names.length ? names.join(', ') : '';
}

const ROSTER_SORTERS = {
  name: (c) => String(c.name || '').toLowerCase(),
  book: (c) => Number(c.accountBookSize || 0),
  zones: (c) => zonesLabel(c).toLowerCase(),
  availability: (c) => availabilityLabel(c),
  route: (c) => normalizeRouteStatus(c.todayRouteStatus),
  progress: (c) => {
    const stops = Number(c.todayStops || 0);
    return stops > 0 ? Number(c.todayCompleted || 0) / stops : -1;
  },
  status: (c) => String(c.status || 'Active'),
};

function SortableTh({ label, sortKey, sort, onSort, className = '' }) {
  const active = sort.key === sortKey;
  return (
    <th
      className={className || undefined}
      aria-sort={active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}
    >
      <button
        type="button"
        className="dispatch-sort-btn"
        onClick={() => onSort(sortKey)}
      >
        <span>{label}</span>
        <span aria-hidden="true" className={`dispatch-sort-icon${active ? ' is-active' : ''}`}>
          {active ? (sort.dir === 'asc' ? '▲' : '▼') : '↕'}
        </span>
      </button>
    </th>
  );
}

function unavailabilityNote(collector) {
  const list = collector?.unavailability || [];
  const row = list.find((r) => r.status === 'Confirmed') || list[0];
  if (!row) return null;
  const dates = row.start_date === row.end_date || !row.end_date
    ? formatDisplayDate(row.start_date)
    : `${formatDisplayDate(row.start_date)} – ${formatDisplayDate(row.end_date)}`;
  return `${row.reason || 'No reason given'} · ${dates}`;
}

function coverNotes(collector, collectorsById) {
  const notes = [];
  (collector?.coveredBy || []).forEach((row) => {
    const name = collectorsById.get(String(row.covering_collector_id))?.name;
    notes.push(`Covered by ${name || `collector #${row.covering_collector_id}`}`);
  });
  (collector?.coveringFor || []).forEach((row) => {
    const name = collectorsById.get(String(row.primary_collector_id))?.name;
    notes.push(`Covering ${name || `collector #${row.primary_collector_id}`}`);
  });
  return notes;
}

function openSpotCashCount(result) {
  if (!result?.success) return null;
  return (result.data || []).filter(
    (row) => String(row.invoice_status || row.status || '') === 'Confirmed'
      && String(row.spot_cash_settlement || '') === 'awaiting_pickup'
      && !row.assigned_collector_id
  ).length;
}

export function CollectorsDispatchRoster({ navigate, opsBase, showToast }) {
  const { t, ts } = useI18n();
  const currentUser = getCurrentUser();
  const orgScope = isOrgScopeUser(currentUser);
  const [dispatchDate, setDispatchDate] = useState(manilaDateInputValue);
  const [collectors, setCollectors] = useState([]);
  const [loading, setLoading] = useState(true);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [search, setSearch] = useState('');
  const [routeStatus, setRouteStatus] = useState('all');
  const [activeStatus, setActiveStatus] = useState('Active');
  const [territoryFilter, setTerritoryFilter] = useState('all');
  const [sort, setSort] = useState({ key: null, dir: 'asc' });
  const [spotCashWaiting, setSpotCashWaiting] = useState(null);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      const result = await getBranchStaff({ date: dispatchDate });
      if (cancelled) return;
      if (result.success) {
        setCollectors(result.data?.collectors || []);
      } else {
        setCollectors([]);
        showToast?.('Failed to load collectors.', 'error');
      }
      setHasLoaded(true);
      setLoading(false);
    }
    load();
    return () => { cancelled = true; };
  }, [dispatchDate, showToast]);

  const refreshSpotCashCount = useCallback(async () => {
    if (orgScope) return;
    const result = await getSpotCashPickups();
    setSpotCashWaiting(openSpotCashCount(result));
  }, [orgScope]);

  useEffect(() => {
    let cancelled = false;
    getSpotCashPickups().then((result) => {
      if (!cancelled && !orgScope) setSpotCashWaiting(openSpotCashCount(result));
    });
    return () => { cancelled = true; };
  }, [orgScope]);

  const collectorsById = useMemo(
    () => new Map((collectors || []).map((c) => [String(c.id), c])),
    [collectors]
  );

  const territoryOptions = useMemo(() => {
    const map = new Map();
    (collectors || []).forEach((c) => {
      (c.territories || []).forEach((t) => {
        const id = Number(t.territory_id);
        const name = t.territory_name || t.name;
        if (id && name && !map.has(id)) map.set(id, name);
      });
    });
    return [...map.entries()]
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [collectors]);

  const kpis = useMemo(() => {
    const active = (collectors || []).filter((c) => String(c.status || 'Active') === 'Active');
    const noRoute = (c) => normalizeRouteStatus(c.todayRouteStatus) === 'No Route';
    const stats = [
      { label: t('dispatch.kpi.available'), value: active.filter((c) => !c.unavailable).length, icon: 'users' },
      { label: t('dispatch.kpi.published'), value: active.filter((c) => !noRoute(c)).length, icon: 'route' },
      { label: t('dispatch.kpi.unrouted'), value: active.filter(noRoute).length, icon: 'alert-triangle' },
    ];
    if (!orgScope) {
      stats.push({
        label: t('dispatch.kpi.spotCash'),
        value: spotCashWaiting == null ? '—' : spotCashWaiting,
        icon: 'philippine-peso',
        title: t('dispatch.kpi.spotCash'),
      });
    }
    return stats;
  }, [collectors, orgScope, spotCashWaiting, t]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (collectors || []).filter((c) => {
      if (activeStatus !== 'all' && String(c.status || 'Active') !== activeStatus) return false;
      const status = normalizeRouteStatus(c.todayRouteStatus);
      if (routeStatus !== 'all') {
        const wanted = normalizeRouteStatus(routeStatus);
        if (status !== wanted) return false;
      }
      if (territoryFilter === 'none') {
        if ((c.territories || []).length) return false;
      } else if (territoryFilter !== 'all') {
        const tid = Number(territoryFilter);
        const covers = (c.territories || []).some((t) => Number(t.territory_id) === tid);
        if (!covers) return false;
      }
      if (!q) return true;
      const hay = [c.name, c.email, c.employeeCode, c.phone, c.branchName, zonesLabel(c)]
        .map((v) => String(v || '').toLowerCase())
        .join(' ');
      return hay.includes(q);
    });
  }, [collectors, search, routeStatus, activeStatus, territoryFilter]);

  const sorted = useMemo(() => {
    const getValue = sort.key ? ROSTER_SORTERS[sort.key] : null;
    if (!getValue) return filtered;
    const factor = sort.dir === 'asc' ? 1 : -1;
    return [...filtered].sort((a, b) => {
      const av = getValue(a);
      const bv = getValue(b);
      if (av < bv) return -1 * factor;
      if (av > bv) return 1 * factor;
      return 0;
    });
  }, [filtered, sort]);

  const pagination = usePagination(sorted, { resetKey: `${sort.key}:${sort.dir}` });
  const rows = pagination.paginatedData;

  function toggleSort(key) {
    setSort((prev) => (prev.key === key
      ? { key, dir: prev.dir === 'asc' ? 'desc' : 'asc' }
      : { key, dir: 'asc' }));
  }

  const showAccountStatus = activeStatus !== 'Active';
  const dispatchPath = (id) => `${opsBase}/field-operations/collectors/${id}?date=${encodeURIComponent(dispatchDate)}`;

  if (loading && !hasLoaded) {
    return <LoadingState variant="dashboard" message="Loading collector dispatch roster..." />;
  }

  return (
    <div className="page collector-dispatch-page" aria-busy={loading}>
      <StatsGrid stats={kpis} />

      <section
        className="panel content-panel collector-dispatch-panel relative overflow-hidden"
        style={loading ? { opacity: 0.7 } : undefined}
      >
        <div className="dispatch-section-header dispatch-section-header--compact">
          <div className="dispatch-section-heading">
            <h3>{t('dispatch.rosterTitle')}</h3>
            <p className="dispatch-section-subtitle">
              {t('dispatch.rosterSubtitle', { date: formatDisplayDate(dispatchDate) })}
              {' '}
              {orgScope
                ? t('dispatch.orgWide')
                : t('dispatch.branchLabel', { name: currentUser?.branch?.name || '—' })}
            </p>
          </div>
        </div>

        <div className="collector-dispatch-toolbar">
          <input
            className="filter-input search dispatch-filter-search"
            type="search"
            placeholder={t('dispatch.searchPlaceholder')}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label={t('dispatch.searchPlaceholder')}
          />
          <select
            className="filter-select dispatch-filter-status"
            value={routeStatus}
            onChange={(e) => setRouteStatus(e.target.value)}
            aria-label={t('dispatch.allRouteStatuses')}
          >
            <option value="all">{t('dispatch.allRouteStatuses')}</option>
            <option value="No Route">{ts('No Route')}</option>
            <option value="Published">{ts('Published')}</option>
            <option value="In Progress">{ts('In Progress')}</option>
            <option value="Completed">{ts('Completed')}</option>
            <option value="Needs Attention">{ts('Needs Attention')}</option>
          </select>
          <select
            className="filter-select dispatch-filter-account"
            value={activeStatus}
            onChange={(e) => setActiveStatus(e.target.value)}
            aria-label={t('dispatch.activeAccounts')}
          >
            <option value="Active">{t('dispatch.activeAccounts')}</option>
            <option value="Inactive">{t('dispatch.inactiveAccounts')}</option>
            <option value="all">{t('dispatch.allAccounts')}</option>
          </select>
          <select
            className="filter-select dispatch-filter-zone"
            value={territoryFilter}
            onChange={(e) => setTerritoryFilter(e.target.value)}
            aria-label={t('dispatch.allZones')}
          >
            <option value="all">{t('dispatch.allZones')}</option>
            <option value="none">{t('dispatch.noZonesAssigned')}</option>
            {territoryOptions.map((zone) => (
              <option key={zone.id} value={String(zone.id)}>{zone.name}</option>
            ))}
          </select>
          <input
            type="date"
            className="filter-input dispatch-filter-date"
            value={dispatchDate}
            onChange={(e) => e.target.value && setDispatchDate(e.target.value)}
            aria-label={t('action.today')}
          />
          <button
            className="button secondary dispatch-toolbar-btn"
            type="button"
            disabled={dispatchDate === manilaDateInputValue()}
            onClick={() => setDispatchDate(manilaDateInputValue())}
          >
            {t('action.today')}
          </button>
          <button
            className="button secondary dispatch-toolbar-btn dispatch-history-btn"
            type="button"
            onClick={() => navigate(`${opsBase}/field-operations/collectors/history`)}
          >
            {t('dispatch.history')}
          </button>
        </div>

        {!filtered.length ? (
          <EmptyState
            title={collectors.length ? 'No collectors match the current filters' : 'No collectors are currently assigned to your branch'}
            description={collectors.length
              ? 'Adjust search, route status, territory, or account status filters.'
              : (orgScope
                ? 'No collectors match the current filters.'
                : 'Contact the Operating Manager to create a Collector account.')}
          />
        ) : (
          <>
            <div className={`corvex-table-wrapper${pagination.totalPages > 1 ? '' : ' dispatch-table-flush'}`}>
              <table className="corvex-table collector-dispatch-table">
                <thead>
                  <tr>
                    <SortableTh label={t('dispatch.col.collector')} sortKey="name" sort={sort} onSort={toggleSort} />
                    {orgScope ? <th>{t('shell.branch')}</th> : null}
                    <SortableTh label={t('dispatch.col.zones')} sortKey="zones" sort={sort} onSort={toggleSort} className="col-zones" />
                    <SortableTh label={t('dispatch.col.portfolio')} sortKey="book" sort={sort} onSort={toggleSort} className="col-num" />
                    <SortableTh label={t('dispatch.col.availability')} sortKey="availability" sort={sort} onSort={toggleSort} className="col-availability" />
                    <SortableTh label={t('dispatch.col.todaysRoute')} sortKey="route" sort={sort} onSort={toggleSort} />
                    <SortableTh label={t('dispatch.col.progress')} sortKey="progress" sort={sort} onSort={toggleSort} className="col-progress" />
                    {showAccountStatus ? (
                      <SortableTh label={ts('Active')} sortKey="status" sort={sort} onSort={toggleSort} />
                    ) : null}
                    <th className="table-actions col-actions">{t('dispatch.col.actions')}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((c) => {
                    const routeLabel = normalizeRouteStatus(c.todayRouteStatus);
                    const noRoute = routeLabel === 'No Route';
                    const canMap = hasMapableStops(c);
                    const avail = availabilityLabel(c);
                    const isUnavailable = Boolean(c.unavailable);
                    const stops = Number(c.todayStops || 0);
                    const completed = Number(c.todayCompleted || 0);
                    const pct = stops > 0 ? Math.min(100, Math.round((completed / stops) * 100)) : 0;
                    const needsRoute = noRoute
                      && Number(c.accountBookSize || 0) > 0
                      && String(c.status || 'Active') === 'Active'
                      && !isUnavailable;
                    const covers = coverNotes(c, collectorsById);
                    const unavailNote = isUnavailable || c.unavailabilityRequested ? unavailabilityNote(c) : null;
                    const zones = territoryNames(c);
                    return (
                      <tr
                        key={c.id}
                        className={isUnavailable ? undefined : 'clickable-row'}
                        style={isUnavailable ? { opacity: 0.85 } : undefined}
                        onClick={isUnavailable ? undefined : () => navigate(dispatchPath(c.id))}
                        title={isUnavailable ? 'Confirmed unavailable for this work date' : undefined}
                      >
                        <td>
                          <strong>{c.name}</strong>
                          <div className="dispatch-cell-meta">{c.employeeCode || '—'}</div>
                        </td>
                        {orgScope ? <td>{c.branchName || '—'}</td> : null}
                        <td className="col-zones">
                          {zones.length ? (
                            <span className="dispatch-zone-list">
                              {zones.map((name) => (
                                <span key={name} className="dispatch-zone-chip">
                                  {name}
                                </span>
                              ))}
                            </span>
                          ) : (
                            <span className="muted" title={t('dispatch.noZonesAssigned')}>
                              {t('dispatch.noZones')}
                            </span>
                          )}
                        </td>
                        <td className="col-num">{c.accountBookSize ?? 0}</td>
                        <td className="col-availability">
                          <StatusBadge status={avail} />
                          {unavailNote ? (
                            <div className="dispatch-cell-meta">{unavailNote}</div>
                          ) : null}
                          {covers.map((note) => (
                            <div key={note} className="dispatch-cell-meta">{note}</div>
                          ))}
                        </td>
                        <td>
                          <StatusBadge status={routeLabel} />
                          {needsRoute ? (
                            <div>
                              <span className="dispatch-needs-route-pill">{t('dispatch.needsRoute')}</span>
                            </div>
                          ) : null}
                        </td>
                        <td className="col-progress">
                          {stops > 0 ? (
                            <>
                              <div style={{ fontWeight: 600 }}>{completed}/{stops}</div>
                              <div
                                className="progress-bar"
                                role="progressbar"
                                aria-valuemin={0}
                                aria-valuemax={stops}
                                aria-valuenow={completed}
                                aria-label={`${completed} of ${stops} stops completed`}
                                style={{ height: 4, marginTop: 4, maxWidth: 100 }}
                              >
                                <div className="progress-fill" style={{ width: `${pct}%` }} />
                              </div>
                            </>
                          ) : (
                            <span className="muted">—</span>
                          )}
                        </td>
                        {showAccountStatus ? <td><StatusBadge status={c.status || 'Active'} /></td> : null}
                        <td className="table-actions col-actions" onClick={(e) => e.stopPropagation()}>
                          <div className="dispatch-row-actions">
                            <button
                              className={`${noRoute ? 'button' : 'button secondary'} dispatch-route-btn`}
                              type="button"
                              disabled={isUnavailable}
                              title={isUnavailable
                                ? 'Confirmed unavailable — assign cover to another collector'
                                : undefined}
                              onClick={() => navigate(dispatchPath(c.id))}
                            >
                              {noRoute ? t('dispatch.buildRoute') : t('dispatch.viewRoute')}
                            </button>
                            <RowActionsMenu
                              label={`More actions for ${c.name}`}
                              items={[
                                {
                                  key: 'map',
                                  label: canMap ? 'Map' : 'Map (no route)',
                                  disabled: isUnavailable || !canMap,
                                  title: isUnavailable
                                    ? 'Confirmed unavailable for this work date'
                                    : canMap
                                      ? 'Open Field Map for this collector'
                                      : 'No published route stops for this date',
                                  onSelect: () => navigate(`${opsBase}/leaflet?staff=${encodeURIComponent(c.id)}&date=${encodeURIComponent(dispatchDate)}`),
                                },
                                {
                                  key: 'history',
                                  label: 'Route History',
                                  onSelect: () => navigate(`${opsBase}/field-operations/collectors/${c.id}/history`),
                                },
                              ]}
                            />
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {pagination.totalPages > 1 ? <Pagination {...pagination} /> : null}
          </>
        )}
      </section>

      {!orgScope ? (
        <SpotCashPickupsPanel
          showToast={showToast}
          navigate={navigate}
          opsBase={opsBase}
          dispatchDate={dispatchDate}
          onChanged={refreshSpotCashCount}
        />
      ) : null}
      {!orgScope ? (
        <BookCoveragePanel
          dispatchDate={dispatchDate}
          collectors={collectors}
          showToast={showToast}
          opsBase={opsBase}
          navigate={navigate}
          onChanged={() => {
            getBranchStaff({ date: dispatchDate }).then((result) => {
              if (result.success) setCollectors(result.data?.collectors || []);
            });
          }}
        />
      ) : null}
    </div>
  );
}

export { CollectorDispatchDetailPage } from './CollectorDispatchDetailPage.jsx';

export function CollectorRouteHistoryPage({
  navigate,
  opsBase,
  showToast,
  collectorId = null,
}) {
  const today = manilaDateInputValue();
  const [from, setFrom] = useState(() => {
    const d = new Date(`${today}T00:00:00`);
    d.setDate(d.getDate() - 14);
    return d.toISOString().slice(0, 10);
  });
  const [to, setTo] = useState(today);
  const [status, setStatus] = useState('all');
  const [search, setSearch] = useState('');
  const [collectorFilter, setCollectorFilter] = useState(collectorId ? String(collectorId) : 'all');
  const [collectors, setCollectors] = useState([]);
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);

  useEffect(() => {
    if (collectorId) setCollectorFilter(String(collectorId));
  }, [collectorId]);

  useEffect(() => {
    let cancelled = false;
    async function loadMeta() {
      const staffResult = await getBranchStaff({ date: today });
      if (cancelled) return;
      if (staffResult.success) setCollectors(staffResult.data?.collectors || []);
    }
    loadMeta();
    return () => { cancelled = true; };
  }, [today]);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      const params = {
        from,
        to,
        search: search.trim() || undefined,
        status: status === 'all' ? undefined : status,
        collector_id: collectorFilter !== 'all' ? collectorFilter : undefined,
        limit: 300,
      };
      const result = await getCollectorRouteHistory(params);
      if (cancelled) return;
      if (result.success) setRows(result.data || []);
      else {
        setRows([]);
        showToast?.(result.message || 'Failed to load route history.', 'error');
      }
      setLoading(false);
    }
    load();
    return () => { cancelled = true; };
  }, [from, to, status, collectorFilter, search, showToast]);

  const pagination = usePagination(rows);

  async function openDetails(row) {
    setDetailLoading(true);
    const result = await getCollectorRouteDetail(row.collector_id, row.work_date);
    setDetailLoading(false);
    if (result.success) setSelected(result.data);
    else showToast?.(result.message || 'Failed to load route detail.', 'error');
  }

  if (loading) return <LoadingState variant="dashboard" message="Loading collector route history..." />;

  return (
    <div className="page">
      <section className="panel content-panel relative overflow-hidden">
        <div className="list-section-header" style={{ alignItems: 'flex-start' }}>
          <div>
            <h3>Collector Route History</h3>
            <p className="muted" style={{ marginTop: 4, marginBottom: 0 }}>
              One record per dispatched collection route (collector + work date). Read-only. Visit outcomes are separate from payment posting.
            </p>
          </div>
          <button
            className="button secondary"
            type="button"
            onClick={() => navigate(collectorId
              ? `${opsBase}/field-operations/collectors/${collectorId}`
              : `${opsBase}/field-operations/collectors`)}
          >
            Back to Dispatch
          </button>
        </div>

        <div className="flex flex-wrap gap-2 items-end mb-4">
          <label className="flex flex-col gap-1 text-sm">
            From
            <input type="date" className="input" value={from} onChange={(e) => setFrom(e.target.value)} />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            To
            <input type="date" className="input" value={to} onChange={(e) => setTo(e.target.value)} />
          </label>
          {!collectorId ? (
            <label className="flex flex-col gap-1 text-sm">
              Collector
              <select className="filter-select" value={collectorFilter} onChange={(e) => setCollectorFilter(e.target.value)}>
                <option value="all">All</option>
                {collectors.map((c) => (
                  <option key={c.id} value={String(c.id)}>{c.name}</option>
                ))}
              </select>
            </label>
          ) : null}
          <label className="flex flex-col gap-1 text-sm">
            Route status
            <select className="filter-select" value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="all">All</option>
              <option value="Published">Published</option>
              <option value="In Progress">In Progress</option>
              <option value="Completed">Completed</option>
              <option value="Needs Attention">Needs Attention</option>
            </select>
          </label>
          <label className="flex flex-col gap-1 text-sm" style={{ minWidth: 200 }}>
            Search
            <input
              className="input"
              placeholder="Collector name or EMP id"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </label>
        </div>

        {!rows.length ? (
          <EmptyState
            title="No collection routes in this range"
            description="Published routes for past work dates appear here as route-level records."
          />
        ) : (
          <>
            <div className="corvex-table-wrapper">
              <table className="corvex-table">
                <thead>
                  <tr>
                    <th>Work Date</th>
                    <th>Collector</th>
                    <th>Planned Stops</th>
                    <th>Completed</th>
                    <th>Remaining</th>
                    <th>Route Status</th>
                    <th>Published By</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {pagination.paginatedData.map((row) => (
                    <tr key={`${row.collector_id}-${row.work_date}`}>
                      <td>{formatDisplayDate(row.work_date)}</td>
                      <td>
                        <div>{row.collector_name}</div>
                        <div className="text-ink/70" style={{ fontSize: '0.85rem' }}>{row.collector_employee_id || '—'}</div>
                      </td>
                      <td>{row.planned_stops}</td>
                      <td>{row.completed}</td>
                      <td>{row.remaining}</td>
                      <td><StatusBadge status={normalizeRouteStatus(row.route_status)} /></td>
                      <td>{row.published_by || '—'}</td>
                      <td className="table-actions" onClick={(e) => e.stopPropagation()}>
                        <RowActionsMenu
                          label={`Actions for ${row.collector_name || 'route'}`}
                          items={[
                            {
                              key: 'view',
                              label: 'View Details',
                              onSelect: () => openDetails(row),
                            },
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
        )}
      </section>

      {detailLoading ? (
        <LoadingState variant="detail" message="Loading route detail..." />
      ) : null}

      {selected ? (
        <section className="panel content-panel relative overflow-hidden">
          <div className="list-section-header">
            <div>
              <h3>Route Details — {formatDisplayDate(selected.work_date)}</h3>
              <p className="muted" style={{ marginTop: 4, marginBottom: 0 }}>
                {selected.collector_name}
                {' · '}
                <StatusBadge status={normalizeRouteStatus(selected.route_status)} />
                {' · '}
                {selected.planned_stops} stops
                {selected.completed_at ? ` · Completed ${formatDisplayDate(selected.completed_at)}` : ''}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                className="button secondary"
                type="button"
                onClick={() => navigate(`${opsBase}/field-operations/collectors/${selected.collector_id}?date=${encodeURIComponent(selected.work_date)}`)}
              >
                Open Daily Dispatch
              </button>
              <button className="button ghost" type="button" onClick={() => setSelected(null)}>Close</button>
            </div>
          </div>
          <div className="corvex-table-wrapper">
            <table className="corvex-table">
              <thead>
                <tr>
                  <th>Stop</th>
                  <th>Customer</th>
                  <th>Address</th>
                  <th>Visit Status</th>
                  <th>Visit Outcome</th>
                  <th>Field Reports</th>
                  <th>Payment Amount</th>
                  <th>Outstanding</th>
                </tr>
              </thead>
              <tbody>
                {(selected.stops || []).map((stop) => (
                  <tr key={stop.visit_id}>
                    <td><strong>#{stop.stop_number}</strong></td>
                    <td>
                      <div>{stop.customer_name}</div>
                      <div className="text-ink/70" style={{ fontSize: '0.85rem' }}>{stop.customer_code || '—'}</div>
                    </td>
                    <td>{stop.address || '—'}</td>
                    <td><StatusBadge status={stop.status} /></td>
                    <td>{stop.visit_outcome || '—'}</td>
                    <td>{stop.field_report_count || 0}</td>
                    <td>{stop.payment_amount ? formatCurrency(stop.payment_amount) : '—'}</td>
                    <td>{formatCurrency(stop.outstanding_balance || 0)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="muted" style={{ marginTop: 12 }}>
            Visit outcome records field results. Payment amount reflects posted/pending collection transactions and is not required for a completed visit.
          </p>
        </section>
      ) : null}
    </div>
  );
}
