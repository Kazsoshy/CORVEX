import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { EmptyState } from '../shared/EmptyState';
import { LoadingState } from '../shared/LoadingState';
import { ConfirmModal } from '../shared/ConfirmModal';
import { Pagination } from '../shared/Pagination';
import { usePagination } from '../../hooks/usePagination';
import { StatusBadge } from '../StatusBadge';
import { CollapsibleCard } from '../shared/CollapsibleCard';
import { SawBreakdownPanel } from '../shared/SawBreakdown';
import { fetchSawResults } from '../../api/sawResultsService';
import { NavIcon } from '../../navIcons';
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
  fetchCoverSuggestions,
  getSpotCashPickups,
  getCollectionFollowUpNeedsDecision,
  getCollectionFollowUpOnHold,
  getCollectionFollowUpWaiting,
} from '../../api/branchManagerService.js';
import { SpotCashPickupsPanel } from './SpotCashPickupsPanel.jsx';
import { MissedSpotCashPanel } from './MissedSpotCashPanel.jsx';
import { CollectionFollowUpDesk } from './CollectionFollowUpDesk.jsx';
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
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        padding: '3px 10px',
        borderRadius: 999,
        fontSize: '0.85rem',
        border: `1px solid ${warn ? 'var(--warning, #b45309)' : 'var(--border, #E2E8F0)'}`,
        background: warn ? 'rgba(245, 158, 11, 0.14)' : 'var(--sky-08, #eef4fa)',
        color: warn ? 'var(--warning, #b45309)' : 'var(--text, #0B2133)',
        fontWeight: warn ? 700 : 500,
      }}
    >
      <strong>{value}</strong>
      {label}
    </span>
  );
}

const cardStyle = {
  display: 'block',
  padding: 12,
  border: '1px solid var(--border, #E2E8F0)',
  borderRadius: 10,
  background: 'var(--surface, #fff)',
};

function BookCoveragePanel({
  dispatchDate,
  onDispatchDateChange,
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
  const [manageOpen, setManageOpen] = useState(false);
  const [cardOpen, setCardOpen] = useState(null);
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
  const [coverSuggestions, setCoverSuggestions] = useState({
    suggestions: [],
    all_scored: [],
    splitByZone: [],
  });
  const [suggestionsBusy, setSuggestionsBusy] = useState(false);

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
  const hasPendingWork = requestedCount > 0 || confirmedNeedingCover.length > 0;
  const cardIsOpen = cardOpen ?? hasPendingWork;

  const suggestionRank = useMemo(() => {
    const map = new Map();
    (coverSuggestions.suggestions || []).forEach((s, idx) => {
      map.set(Number(s.collector_id), { ...s, rank: idx });
    });
    (coverSuggestions.all_scored || []).forEach((s) => {
      if (!map.has(Number(s.collector_id))) map.set(Number(s.collector_id), s);
    });
    return map;
  }, [coverSuggestions]);

  const coveringCandidates = useMemo(() => {
    const primaryZones = new Set(
      territoryNames(
        (collectors || []).find((c) => String(c.id) === String(form.primary_collector_id))
      ).map((n) => String(n).toLowerCase())
    );
    const list = (collectors || [])
      .filter((c) => String(c.status || 'Active') === 'Active' && !c.unavailable)
      .filter((c) => String(c.id) !== String(form.primary_collector_id))
      .map((c) => {
        const zones = territoryNames(c);
        const shared = zones.filter((n) => primaryZones.has(String(n).toLowerCase()));
        const scored = suggestionRank.get(Number(c.id));
      return {
          ...c,
          _sharedZones: shared,
          _sharedCount: scored?.shared_zone_count ?? shared.length,
          _suggestScore: scored?.score ?? (shared.length ? shared.length / Math.max(primaryZones.size, 1) : 0),
          _suggestReason: scored?.reason || null,
        };
      });
    return [...list].sort((a, b) => {
      if (b._sharedCount !== a._sharedCount) return b._sharedCount - a._sharedCount;
      if (b._suggestScore !== a._suggestScore) return b._suggestScore - a._suggestScore;
      const aEmpty = Number(a.todayStops || 0) === 0 ? 0 : 1;
      const bEmpty = Number(b.todayStops || 0) === 0 ? 0 : 1;
      if (aEmpty !== bEmpty) return aEmpty - bEmpty;
      return Number(a.accountBookSize || 0) - Number(b.accountBookSize || 0);
    });
  }, [collectors, form.primary_collector_id, suggestionRank]);

  const selectedCoverSharedCount = useMemo(() => {
    const hit = coveringCandidates.find((c) => String(c.id) === String(form.covering_collector_id));
    return hit ? Number(hit._sharedCount || 0) : null;
  }, [coveringCandidates, form.covering_collector_id]);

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

  useEffect(() => {
    let cancelled = false;
    async function loadSuggestions() {
      if (!form.primary_collector_id || !form.start_date) {
        setCoverSuggestions({ suggestions: [], all_scored: [], splitByZone: [] });
        return;
      }
      setSuggestionsBusy(true);
      const res = await fetchCoverSuggestions({
        primary_collector_id: form.primary_collector_id,
        date: form.start_date,
      });
      if (cancelled) return;
      setSuggestionsBusy(false);
      if (res.success) {
        const suggestions = res.data?.suggestions || [];
        setCoverSuggestions({
          suggestions,
          all_scored: res.data?.all_scored || [],
          splitByZone: res.data?.splitByZone || [],
        });
        // Prefill best same-zone suggestion; BM still confirms Create cover.
        if (suggestions[0]?.collector_id != null) {
          setForm((prev) => (
            prev.covering_collector_id
              ? prev
              : { ...prev, covering_collector_id: String(suggestions[0].collector_id) }
          ));
        }
      } else {
        setCoverSuggestions({ suggestions: [], all_scored: [], splitByZone: [] });
      }
    }
    loadSuggestions();
    return () => { cancelled = true; };
  }, [form.primary_collector_id, form.start_date]);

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
      setManageOpen(true);
      await refreshLists();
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
      showToast?.(
        'Coverage created. Publish a Collection route for the covering collector — cover alone does not put customers on a route.',
        'success'
      );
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

  const summary = (
    <div className="flex flex-wrap gap-2 items-center">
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
  );

  return (
    <>
      <CollapsibleCard
        title={t('dispatch.coverage.title')}
        subtitle={`${formatDisplayDate(dispatchDate)} · Collectors request leave → you confirm → assign cover → publish the covering collector's route.`}
        summary={summary}
        open={cardIsOpen}
        onToggle={() => setCardOpen(!cardIsOpen)}
        actions={(
          <button className="button secondary" type="button" disabled={loading} onClick={() => setManageOpen(true)}>
            Manage coverage
          </button>
        )}
      >
        {loading ? (
          <p className="muted" style={{ margin: 0 }}>Loading…</p>
        ) : hasPendingWork ? (
          <p style={{ margin: 0 }}>
            {requestedCount ? `${requestedCount} request${requestedCount === 1 ? '' : 's'} awaiting your decision. ` : ''}
            {confirmedNeedingCover.length
              ? `${confirmedNeedingCover.length} confirmed collector${confirmedNeedingCover.length === 1 ? '' : 's'} still need a cover.`
              : ''}
          </p>
        ) : (
          <EmptyState compact icon="schedule" title="No pending coverage work for this work date." />
        )}
      </CollapsibleCard>

      {manageOpen ? (
        <div
          className="modal-overlay modal-overlay--elevated"
          role="dialog"
          aria-modal="true"
          aria-labelledby="coverage-manage-title"
          onClick={() => {
            if (!busy && !confirmRow && !rejectRow && !cancelRow) setManageOpen(false);
          }}
        >
          <div
            className="modal-content"
            style={{ maxWidth: 860, width: '100%', maxHeight: '90vh', overflow: 'auto' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-header" style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'flex-start' }}>
              <div>
                <h3 id="coverage-manage-title" style={{ margin: 0 }}>Manage coverage</h3>
                <p className="muted" style={{ marginTop: 4, marginBottom: 0 }}>
                  Work date {formatDisplayDate(dispatchDate)}
                </p>
              </div>
              <div className="flex flex-wrap gap-2 items-center">
                {onDispatchDateChange ? (
                  <label className="flex flex-col gap-1 text-sm">
                    <input
                      type="date"
                      className="input"
                      aria-label="Work date"
                      value={dispatchDate}
                      disabled={busy}
                      onChange={(e) => e.target.value && onDispatchDateChange(e.target.value)}
                    />
                  </label>
                ) : null}
                <button
                  className="button ghost"
                  type="button"
                  aria-label="Close"
                  title="Close"
                  disabled={busy}
                  onClick={() => setManageOpen(false)}
                  style={{ padding: 6, lineHeight: 0 }}
                >
                  <NavIcon name="close" className="nav-svg" />
                </button>
              </div>
            </div>

            {loading ? (
              <p className="muted">Loading…</p>
            ) : (
              <div className="flex flex-col gap-5">
                <section>
                  <h4 style={{ marginTop: 0 }}>Collector requests</h4>
                  {unavailability.length ? (
                    <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 10 }}>
                      {unavailability.map((row) => {
                        const coverRow = coverage.find(
                          (c) => String(c.primary_collector_id) === String(row.collector_id)
                        );
                        const hasCover = Boolean(coverRow);
                        const stage = coverageStageIndex(row, coverRow);
                        return (
                          <li key={row.unavailability_id} style={cardStyle}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
                              <strong>{row.collector_name}</strong>
                              <StatusBadge status={row.status} />
                            </div>
                            <div style={{ marginTop: 2 }}>{requestDateLabel(row)}</div>
                            <div className="muted" style={{ marginTop: 2, color: 'var(--text-secondary)' }}>
                              {row.reason || 'No reason given'}
                            </div>
                            {row.evidence_photo ? (
                              <div style={{ marginTop: 8 }}>
                                <a href={row.evidence_photo} target="_blank" rel="noreferrer" className="muted" style={{ fontSize: '0.85rem' }}>
                                  View evidence
                                </a>
                                <div>
                                  <img
                                    src={row.evidence_photo}
                                    alt="Request evidence"
                                    style={{ marginTop: 6, maxWidth: 160, maxHeight: 100, objectFit: 'cover', borderRadius: 6, border: '1px solid var(--border, #E2E8F0)' }}
                                  />
                                </div>
                              </div>
                            ) : null}
                            <StageIndicator current={stage} />
                            <div className="flex flex-wrap gap-2 items-center" style={{ marginTop: 10 }}>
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
                                <span className="muted" style={{ color: 'var(--text-secondary)' }}>
                                  Covered by {coverRow.covering_collector_name}
                                </span>
                              ) : null}
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  ) : (
                    <EmptyState compact icon="schedule" title="No collector requests for this work date." />
                  )}
                </section>

                {confirmedNeedingCover.length ? (
                  <section ref={assignFormRef}>
                    <h4>Assign temporary whole-book cover</h4>
                    <form onSubmit={createCoverage}>
                      <div className="flex flex-wrap gap-2 items-end">
                        <label className="flex flex-col gap-1 text-sm">
                          Confirmed request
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
                          Covering collector
                          <select
                            className="filter-select"
                            value={form.covering_collector_id}
                            onChange={(e) => setForm((p) => ({ ...p, covering_collector_id: e.target.value }))}
                          >
                            <option value="">Select…</option>
                            {coveringCandidates.map((c) => {
                              const shared = Number(c._sharedCount || 0);
                              const label = shared > 0
                                ? `${c.name} · ${shared} shared zone${shared === 1 ? '' : 's'}`
                                : `${c.name} · no shared zones`;
                              return (
                                <option key={c.id} value={c.id}>
                                  {label}
                                </option>
                              );
                            })}
                          </select>
                        </label>
                        <label className="flex flex-col gap-1 text-sm">
                          From
                          <input type="date" className="input" value={form.start_date} readOnly />
                        </label>
                        <label className="flex flex-col gap-1 text-sm">
                          To
                          <input type="date" className="input" value={form.end_date} readOnly />
                        </label>
                        <button className="button" type="submit" disabled={busy || !form.unavailability_id}>
                          Create cover
                        </button>
                      </div>
                      {suggestionsBusy ? (
                        <p className="muted" style={{ marginTop: 8, marginBottom: 0 }}>Loading cover suggestions…</p>
                      ) : coverSuggestions.suggestions.length ? (
                        <div style={{ marginTop: 10 }}>
                          <p className="muted" style={{ margin: '0 0 6px', color: 'var(--text-secondary)' }}>
                            Suggested covering collectors (confirm manually — never auto-assigned):
                          </p>
                          <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 6 }}>
                            {coverSuggestions.suggestions.map((s) => (
                              <li key={s.collector_id}>
                                <button
                                  type="button"
                                  className="button ghost"
                                  style={{
                                    width: '100%',
                                    textAlign: 'left',
                                    borderColor: String(form.covering_collector_id) === String(s.collector_id)
                                      ? 'var(--brand, #153450)'
                                      : undefined,
                                  }}
                                  disabled={busy}
                                  onClick={() => setForm((p) => ({
                                    ...p,
                                    covering_collector_id: String(s.collector_id),
                                  }))}
                                >
                                  <strong>{s.collector_name}</strong>
                                  <span className="muted" style={{ display: 'block', fontSize: '0.85rem' }}>
                                    {s.reason}
                                  </span>
                                </button>
                              </li>
                            ))}
                          </ul>
                        </div>
                      ) : null}
                      {selectedCoverSharedCount === 0 && form.covering_collector_id ? (
                        <p role="alert" style={{ marginTop: 8, marginBottom: 0, color: 'var(--warning, #b45309)' }}>
                          Selected covering collector shares no roster zones with the absent collector.
                          Prefer a same-zone suggestion when possible.
                        </p>
                      ) : null}
                      {coverSuggestions.splitByZone?.length ? (
                        <p className="muted" style={{ marginTop: 8, marginBottom: 0, color: 'var(--warning, #b45309)' }}>
                          No single collector covers most of these zones. Consider splitting by zone:{' '}
                          {coverSuggestions.splitByZone.map((z) => z.zone_name).join(', ')}.
                        </p>
                      ) : (
                        <p className="muted" style={{ marginTop: 8, marginBottom: 0, color: 'var(--text-secondary)' }}>
                          Dates are locked to the request. Same-zone collectors are listed first; confirm Create cover manually.
                          Cover does not change Primary ownership — the covering collector only works stops you Confirm &amp; Publish.
                          After cover ends, unfinished Pendings return to the Primary for rebook.
                        </p>
                      )}
                    </form>
                  </section>
                ) : null}

                <section>
                  <h4>Active whole-book covers</h4>
                  {coverage.length ? (
                    <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 10 }}>
                      {coverage.map((row) => {
                        const locked = coveringRoutePublished(row);
                        const publishedStops = Number(row.covering_published_stops || 0);
                        return (
                          <li key={row.coverage_id} style={cardStyle}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
                              <strong>{row.primary_collector_name}</strong>
                              {locked ? (
                                <StatusBadge status="Published" />
                              ) : (
                                <StatusBadge status="Cover — not published" />
                              )}
                            </div>
                            <div style={{ marginTop: 2 }}>
                              Covered by <strong>{row.covering_collector_name}</strong>
                              {' · '}
                              {requestDateLabel(row)}
                            </div>
                            <div className="muted" style={{ marginTop: 2, color: 'var(--text-secondary)' }}>
                              {locked
                                ? `Route published · ${publishedStops} stop${publishedStops === 1 ? '' : 's'}`
                                : 'Cover assigned — route not published'}
                            </div>
                            {!locked ? (
                              <p
                                role="alert"
                                style={{ margin: '8px 0 0', color: 'var(--warning, #b45309)', fontSize: '0.9rem' }}
                              >
                                Cover assigned — route not published for {row.covering_collector_name}.
                                Open their dispatch and Confirm &amp; Publish or this Primary&apos;s book stays unvisited.
                              </p>
                            ) : (
                              <p className="muted" style={{ margin: '8px 0 0', color: 'var(--text-secondary)' }}>
                                Covering collector already has a published route — cancel disabled.
                              </p>
                            )}
                            <div className="flex flex-wrap gap-2 items-center" style={{ marginTop: 10 }}>
                              {navigate && opsBase ? (
                                <button
                                  className={locked ? 'button ghost' : 'button'}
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
                    <EmptyState compact icon="customers" title="No active whole-book covers for this work date." />
                  )}
                </section>
              </div>
            )}
          </div>
        </div>
      ) : null}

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

function RowActionsMenu({ label, items }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState(null);
  const buttonRef = useRef(null);
  const menuRef = useRef(null);

  useLayoutEffect(() => {
    if (!open || !buttonRef.current) return;
    const rect = buttonRef.current.getBoundingClientRect();
    const menuHeight = menuRef.current?.offsetHeight || 0;
    const fitsBelow = rect.bottom + menuHeight + 8 < window.innerHeight;
    setPos({
      top: fitsBelow ? rect.bottom + 4 : Math.max(8, rect.top - menuHeight - 4),
      right: Math.max(8, window.innerWidth - rect.right),
    });
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    const close = (event) => {
      if (menuRef.current?.contains(event.target) || buttonRef.current?.contains(event.target)) return;
      setOpen(false);
    };
    const onKey = (event) => { if (event.key === 'Escape') setOpen(false); };
    const onScroll = () => setOpen(false);
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', onKey);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onScroll);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onScroll);
    };
  }, [open]);

  const visible = items.filter(Boolean);
  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className="button ghost user-row-menu-trigger"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={label}
        onClick={(event) => { event.stopPropagation(); setOpen((v) => !v); }}
      >
        ⋮
      </button>
      {open ? createPortal(
        <div
          ref={menuRef}
          role="menu"
          className="panel user-row-menu"
          style={{ top: pos?.top ?? -9999, right: pos?.right ?? 0 }}
          onClick={(event) => event.stopPropagation()}
        >
          {visible.map((item) => (
            <button
              key={item.key}
              type="button"
              role="menuitem"
              className="button ghost user-row-menu-item"
              disabled={item.disabled}
              title={item.title}
              onClick={() => {
                if (item.disabled) return;
                setOpen(false);
                item.onSelect();
              }}
            >
              {item.label}
            </button>
          ))}
        </div>,
        document.body
      ) : null}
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

function SortableTh({ label, sortKey, sort, onSort }) {
  const active = sort.key === sortKey;
  return (
    <th aria-sort={active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
      <button
        type="button"
        className="button ghost"
        onClick={() => onSort(sortKey)}
        style={{
          padding: 0,
          background: 'none',
          border: 'none',
          font: 'inherit',
          fontWeight: 'inherit',
          color: 'inherit',
          textTransform: 'inherit',
          letterSpacing: 'inherit',
          display: 'inline-flex',
          alignItems: 'center',
          gap: 4,
        }}
      >
        {label}
        <span aria-hidden="true" style={{ opacity: active ? 1 : 0.35, fontSize: '0.75em' }}>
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

function DispatchSawPanel({ navigate, opsBase }) {
  const [rows, setRows] = useState([]);
  useEffect(() => {
    let active = true;
    fetchSawResults({ limit: 100 })
      .then((result) => {
        if (active && result.success) setRows(result.data || []);
      })
      .catch(() => {});
    return () => { active = false; };
  }, []);
  return (
    <SawBreakdownPanel
      rows={rows}
      subtitle="Highest-priority customers in your branch from the latest SAW results."
      actions={(
        <button className="button secondary" type="button" onClick={() => navigate(`${opsBase}/saw-results`)}>
          All SAW results
        </button>
      )}
    />
  );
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
  const [availabilityFilter, setAvailabilityFilter] = useState('all');
  const [activeStatus, setActiveStatus] = useState('all');
  const [territoryFilter, setTerritoryFilter] = useState('all');
  const [sort, setSort] = useState({ key: null, dir: 'asc' });
  const [spotCashWaiting, setSpotCashWaiting] = useState(null);
  const deskFromQuery = typeof window !== 'undefined'
    ? (new URLSearchParams(window.location.search).get('desk') || 'roster')
    : 'roster';
  const initialDesk = ['roster', 'needs_decision', 'on_hold', 'waiting_follow_up'].includes(deskFromQuery)
    ? deskFromQuery
    : 'roster';
  const [deskTab, setDeskTab] = useState(initialDesk);
  const [needsDecisionRows, setNeedsDecisionRows] = useState([]);
  const [onHoldRows, setOnHoldRows] = useState([]);
  const [waitingFollowUpRows, setWaitingFollowUpRows] = useState([]);
  const [followUpLoading, setFollowUpLoading] = useState(false);
  const [followUpError, setFollowUpError] = useState(null);
  const [followUpReloadKey, setFollowUpReloadKey] = useState(0);

  function syncDeskInUrl(nextDesk) {
    const params = new URLSearchParams(window.location.search);
    if (nextDesk && nextDesk !== 'roster') params.set('desk', nextDesk);
    else params.delete('desk');
    const qs = params.toString();
    navigate(`${opsBase}/field-operations/collectors${qs ? `?${qs}` : ''}`);
  }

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

  useEffect(() => {
    let cancelled = false;
    async function loadFollowUps() {
      setFollowUpLoading(true);
      setFollowUpError(null);
      const [needsRes, onHoldRes, waitingRes] = await Promise.all([
        getCollectionFollowUpNeedsDecision({ limit: 100 }),
        getCollectionFollowUpOnHold({ limit: 100 }),
        getCollectionFollowUpWaiting({ limit: 100, as_of: manilaDateInputValue() }),
      ]);
      if (cancelled) return;
      setNeedsDecisionRows(needsRes.success ? (needsRes.data || []) : []);
      setOnHoldRows(onHoldRes.success ? (onHoldRes.data || []) : []);
      setWaitingFollowUpRows(waitingRes.success ? (waitingRes.data || []) : []);
      const failed = [];
      if (!needsRes.success) failed.push(needsRes.message || 'Needs decision failed to load.');
      if (!onHoldRes.success) failed.push(onHoldRes.message || 'On hold failed to load.');
      if (!waitingRes.success) failed.push(waitingRes.message || 'Waiting follow-up failed to load.');
      if (failed.length) {
        const message = failed[0];
        setFollowUpError(message);
        if (deskTab === 'needs_decision' || deskTab === 'on_hold' || deskTab === 'waiting_follow_up') {
          showToast?.(message, 'error');
        }
      } else {
        setFollowUpError(null);
      }
      setFollowUpLoading(false);
    }
    loadFollowUps();
    return () => { cancelled = true; };
  }, [deskTab, followUpReloadKey, showToast]);

  const branchCollectors = useMemo(
    () => (collectors || []).map((c) => ({
      id: c.id ?? c.user_id,
      name: c.name || c.full_name || [c.first_name, c.last_name].filter(Boolean).join(' ') || c.email || `Collector #${c.id}`,
    })).filter((c) => c.id != null),
    [collectors]
  );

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

  const alertLine = useMemo(() => {
    const parts = [];
    if (!orgScope && Number(spotCashWaiting) > 0) {
      parts.push(`${spotCashWaiting} Spot Cash pickup${spotCashWaiting === 1 ? '' : 's'} waiting for assignment`);
    }
    const ptpUnrouted = (collectors || []).filter((c) => {
      if (String(c.status || 'Active') !== 'Active') return false;
      if (c.unavailable) return false;
      if (normalizeRouteStatus(c.todayRouteStatus) !== 'No Route') return false;
      return Boolean(c.hasPtpOrFollowUp);
    }).length;
    if (ptpUnrouted > 0) {
      parts.push(
        `${ptpUnrouted} collector${ptpUnrouted === 1 ? '' : 's'} with Promise to Pay / Follow-up accounts still unrouted`
      );
    }
    return parts;
  }, [collectors, orgScope, spotCashWaiting]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (collectors || []).filter((c) => {
      if (activeStatus !== 'all' && String(c.status || 'Active') !== activeStatus) return false;
      if (availabilityFilter === 'available' && c.unavailable) return false;
      if (availabilityFilter === 'unavailable' && !c.unavailable) return false;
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
  }, [collectors, search, routeStatus, availabilityFilter, activeStatus, territoryFilter]);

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

  const showAccountStatus = activeStatus === 'Inactive'
    || filtered.some((c) => String(c.status || 'Active') !== 'Active');
  const dispatchPath = (id) => `${opsBase}/field-operations/collectors/${id}?date=${encodeURIComponent(dispatchDate)}`;

  if (loading && !hasLoaded) {
    return <LoadingState variant="dashboard" message="Loading collector dispatch roster..." />;
  }

  return (
    <div className="page collector-dispatch-page" aria-busy={loading}>
      <div className="collector-dispatch-page-header">
        <div className="segmented-control" role="tablist" aria-label="Collector Dispatch desk">
          {[
            { key: 'roster', label: 'Collectors' },
            { key: 'needs_decision', label: 'Needs decision', count: needsDecisionRows.length },
            { key: 'on_hold', label: 'On hold', count: onHoldRows.length },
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
      </div>

      <section
        className="panel content-panel collector-dispatch-panel relative overflow-hidden mb-4"
        style={loading ? { opacity: 0.7 } : undefined}
      >
        {deskTab !== 'roster' ? (
          <>
            <div className="collector-dispatch-desk-bar">
              <button
                className="button secondary dispatch-toolbar-btn dispatch-history-btn"
                type="button"
                onClick={() => navigate(`${opsBase}/field-operations/collectors/history`)}
              >
                {t('dispatch.history')}
              </button>
            </div>
            {followUpLoading
              && !needsDecisionRows.length
              && !onHoldRows.length
              && !waitingFollowUpRows.length ? (
              <LoadingState variant="table" message="Loading follow-up desk..." />
            ) : followUpError
              && (
                (deskTab === 'needs_decision' && !needsDecisionRows.length)
                || (deskTab === 'on_hold' && !onHoldRows.length)
                || (deskTab === 'waiting_follow_up' && !waitingFollowUpRows.length)
              ) ? (
              <EmptyState
                title="Could not load this desk"
                description={followUpError}
                actionLabel="Retry"
                onAction={() => setFollowUpReloadKey((k) => k + 1)}
              />
            ) : (
              <CollectionFollowUpDesk
                deskTab={deskTab}
                needsDecisionRows={needsDecisionRows}
                onHoldRows={onHoldRows}
                waitingFollowUpRows={waitingFollowUpRows}
                branchCollectors={branchCollectors}
                navigate={navigate}
                opsBase={opsBase}
                showToast={showToast}
                onChanged={async () => setFollowUpReloadKey((k) => k + 1)}
                onDispatchDateChange={(date) => {
                  if (date) setDispatchDate(date);
                  setDeskTab('roster');
                  syncDeskInUrl('roster');
                }}
              />
            )}
          </>
        ) : null}

        {deskTab === 'roster' ? (
        <>
        <div className="collector-dispatch-toolbar">
          <label className="dispatch-filter-field dispatch-filter-date">
            <span>Work date</span>
            <input
              type="date"
              className="filter-input"
              value={dispatchDate}
              onChange={(e) => e.target.value && setDispatchDate(e.target.value)}
            />
          </label>
          <button
            className="button secondary dispatch-toolbar-btn"
            type="button"
            onClick={() => setDispatchDate(manilaDateInputValue())}
          >
            Today
          </button>
          <label className="dispatch-filter-field dispatch-filter-search">
            <span>Search</span>
            <input
              type="search"
              className="filter-input search"
              placeholder={t('dispatch.searchPlaceholder')}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </label>
          <label className="dispatch-filter-field dispatch-filter-status">
            <select className="filter-select" value={routeStatus} onChange={(e) => setRouteStatus(e.target.value)}>
              <option value="all">{t('dispatch.allRouteStatuses')}</option>
              <option value="No Route">{ts('No Route')}</option>
              <option value="Published">{ts('Published')}</option>
              <option value="In Progress">{ts('In Progress')}</option>
              <option value="Completed">{ts('Completed')}</option>
              <option value="Needs Attention">{ts('Needs Attention')}</option>
            </select>
          </label>
          <label className="dispatch-filter-field dispatch-filter-availability">
          
            <select
              className="filter-select"
              value={availabilityFilter}
              onChange={(e) => setAvailabilityFilter(e.target.value)}
            >
              <option value="all">{t('dispatch.col.availability')}</option>
              <option value="available">{ts('Available')}</option>
              <option value="unavailable">{ts('Unavailable')}</option>
            </select>
          </label>
          <label className="dispatch-filter-field dispatch-filter-account">
            <select
              className="filter-select"
              value={activeStatus}
              onChange={(e) => setActiveStatus(e.target.value)}
              aria-label={t('dispatch.allAccounts')}
            >
              <option value="all">{t('dispatch.allAccounts')}</option>
              <option value="Active">{t('dispatch.activeAccounts')}</option>
              <option value="Inactive">{t('dispatch.inactiveAccounts')}</option>
            </select>
          </label>
          <label className="dispatch-filter-field dispatch-filter-zone">
            <select
              className="filter-select"
              value={territoryFilter}
              onChange={(e) => setTerritoryFilter(e.target.value)}
            >
              <option value="all">{t('dispatch.allZones')}</option>
              <option value="none">{t('dispatch.noZonesAssigned')}</option>
              {territoryOptions.map((t) => (
                <option key={t.id} value={String(t.id)}>{t.name}</option>
              ))}
            </select>
          </label>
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
              ? 'Adjust search, route status, availability, territory, or account status filters.'
              : (orgScope
                ? 'No collectors match the current filters.'
                : 'Contact the Operating Manager to create a Collector account.')}
          />
        ) : (
          <>
            <div className="corvex-table-wrapper">
              <table className="corvex-table">
                <thead>
                  <tr>
                    <SortableTh label={t('dispatch.col.collector')} sortKey="name" sort={sort} onSort={toggleSort} />
                    {orgScope ? <th>Branch</th> : null}
                    <SortableTh label={t('dispatch.col.zones')} sortKey="zones" sort={sort} onSort={toggleSort} />
                    <SortableTh label={t('dispatch.col.portfolio')} sortKey="book" sort={sort} onSort={toggleSort} />
                    <SortableTh label={t('dispatch.col.availability')} sortKey="availability" sort={sort} onSort={toggleSort} />
                    <SortableTh label={t('dispatch.col.todaysRoute')} sortKey="route" sort={sort} onSort={toggleSort} />
                    <SortableTh label={t('dispatch.col.progress')} sortKey="progress" sort={sort} onSort={toggleSort} />
                    {showAccountStatus ? (
                      <SortableTh label={t('dispatch.col.accountStatus')} sortKey="status" sort={sort} onSort={toggleSort} />
                    ) : null}
                    <th>{t('dispatch.col.actions')}</th>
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
                    const coveringForCount = (c.coveringFor || []).length;
                    const needsRoute = noRoute
                      && String(c.status || 'Active') === 'Active'
                      && !isUnavailable
                      && (Number(c.accountBookSize || 0) > 0 || coveringForCount > 0);
                    const covers = coverNotes(c, collectorsById);
                    const unavailNote = isUnavailable || c.unavailabilityRequested ? unavailabilityNote(c) : null;
                    const zones = territoryNames(c);
                    const needsRouteLabel = coveringForCount > 0 && Number(c.accountBookSize || 0) === 0
                      ? 'Needs cover route'
                      : coveringForCount > 0
                        ? 'Needs route (incl. cover)'
                        : t('dispatch.needsRoute');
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
                          <div className="text-ink/70" style={{ fontSize: '0.85rem' }}>{c.employeeCode || '—'}</div>
                        </td>
                        {orgScope ? <td>{c.branchName || '—'}</td> : null}
                        <td>
                          {zones.length ? (
                            <span style={{ display: 'inline-flex', flexWrap: 'wrap', gap: 4 }}>
                              {zones.map((name) => (
                                <span
                                  key={name}
                                  style={{
                                    display: 'inline-block',
                                    padding: '1px 8px',
                                    borderRadius: 999,
                                    fontSize: '0.75rem',
                                    border: '1px solid var(--border, #E2E8F0)',
                                    background: 'var(--sky-08, #eef4fa)',
                                  }}
                                >
                                  {name}
                                </span>
                              ))}
                            </span>
                          ) : (
                            <span className="muted" title="Assign zones in Territories or User Management">
                              {t('dispatch.noZones')}
                            </span>
                          )}
                        </td>
                        <td>{c.accountBookSize ?? 0}</td>
                        <td>
                          <StatusBadge status={avail} />
                          {unavailNote ? (
                            <div style={{ fontSize: '0.8rem', marginTop: 4, color: 'var(--text-secondary)' }}>
                              {unavailNote}
                            </div>
                          ) : null}
                          {covers.map((note) => (
                            <div key={note} style={{ fontSize: '0.8rem', marginTop: 2, color: 'var(--text-secondary)' }}>
                              {note}
                            </div>
                          ))}
                        </td>
                        <td>
                          <StatusBadge status={routeLabel} />
                          {needsRoute ? (
                            <div style={{ marginTop: 4 }}>
                              <span
                                style={{
                                  display: 'inline-block',
                                  padding: '1px 8px',
                                  borderRadius: 999,
                                  fontSize: '0.75rem',
                                  fontWeight: 700,
                                  color: 'var(--warning, #b45309)',
                                  background: 'rgba(245, 158, 11, 0.14)',
                                  border: '1px solid var(--warning, #b45309)',
                                }}
                                title={coveringForCount
                                  ? 'Temporary cover is active. Open this collector and Confirm & Publish a route for today (own book and/or covered book).'
                                  : 'Open dispatch and Confirm & Publish today’s collection route.'}
                              >
                                {needsRouteLabel}
                              </span>
                            </div>
                          ) : null}
                        </td>
                        <td style={{ minWidth: 110 }}>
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
                        <td className="table-actions" onClick={(e) => e.stopPropagation()}>
                          <div className="flex gap-2 items-center justify-end">
                          <RowActionsMenu
                              label={`More actions for ${c.name}`}
                            items={[
                              {
                                  key: 'route',
                                  label: noRoute ? t('dispatch.buildRoute') : t('dispatch.viewRoute'),
                                  disabled: isUnavailable,
                                  title: isUnavailable
                                    ? 'Confirmed unavailable — assign cover to another collector'
                                    : (noRoute ? 'Open SAW priority and publish a route' : 'Open published / draft route'),
                                  onSelect: () => navigate(dispatchPath(c.id)),
                              },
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
        </>
        ) : null}
      </section>

      {deskTab === 'roster' && !orgScope ? <DispatchSawPanel navigate={navigate} opsBase={opsBase} /> : null}
      {deskTab === 'roster' && !orgScope ? (
        <SpotCashPickupsPanel
          showToast={showToast}
          navigate={navigate}
          opsBase={opsBase}
          dispatchDate={dispatchDate}
          onChanged={refreshSpotCashCount}
        />
      ) : null}
      {deskTab === 'roster' && !orgScope ? (
        <MissedSpotCashPanel
          showToast={showToast}
          dispatchDate={dispatchDate}
          onChanged={refreshSpotCashCount}
        />
              ) : null}
      {deskTab === 'roster' && !orgScope ? (
        <BookCoveragePanel
          dispatchDate={dispatchDate}
          onDispatchDateChange={setDispatchDate}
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
                      <td>
                        <button className="button secondary" type="button" onClick={() => openDetails(row)}>
                          View Details
                        </button>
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
