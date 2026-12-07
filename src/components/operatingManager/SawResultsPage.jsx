import { useEffect, useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import LeafletMap from '../common/LeafletMap';
import { Pagination } from '../shared/Pagination';
import { usePagination } from '../../hooks/usePagination';
import { EmptyState } from '../shared/EmptyState';
import { InfoTip } from '../shared/InfoTip';
import { LoadingState } from '../shared/LoadingState';
import { ConfirmModal } from '../shared/ConfirmModal';
import { RowActionMenu } from '../shared/RowActionMenu';
import { NavIcon } from '../../navIcons';
import { fetchSawResults, recomputeOrgSawResults } from '../../api/sawResultsService';
import { formatCurrency, formatDisplayDate, formatDisplayDateTime } from '../../utils/formatters.js';
import { downloadCsv, downloadPdf } from '../../utils/dataExport.js';
import { chartSeries } from '../../theme/palette.js';
import { ChartDrilldownModal } from '../shared/ChartDrilldownModal.jsx';
import { InfoTip } from '../shared/InfoTip.jsx';
import { useChartDrilldown } from '../../hooks/useChartDrilldown.js';

const BRANCH_COLORS = chartSeries;

const SAW_FORMULA_TIP =
  'Collector visit priority only (not sales). Score = 40% balance + 30% days overdue + 30% distance (closer is better). One company-wide cohort, so OM and BM see the same score for the same customer.';

const SAW_SCORE_TIP =
  'Preference score 0–1 after company-wide normalization. High ≥ 0.75 · Medium 0.45–0.749 · Lower < 0.45. Distance uses min ÷ actual. Customers without GPS are excluded before scoring.';

function weightedPts(weight, norm) {
  if (!Number.isFinite(Number(weight)) || !Number.isFinite(Number(norm))) return null;
  return Math.round(Number(weight) * Number(norm) * 1000) / 1000;
}

function buildRankExplanation(row) {
  if (!hasStoredFactors(row)) {
    return 'Saved factor values are incomplete for this row. Recompute org SAW to refresh the breakdown.';
  }
  const parts = [
    {
      key: 'balance',
      label: 'Balance',
      why: 'Higher unpaid balance raises priority',
      raw: formatSavedMoney(row.outstanding_balance),
      norm: Number(row.balance_norm),
      weight: Number(row.weight_balance),
      pts: weightedPts(row.weight_balance, row.balance_norm),
    },
    {
      key: 'days',
      label: 'Days overdue',
      why: 'More days past due raises priority',
      raw: finite(row.days_overdue) == null ? '—' : `${Math.round(Number(row.days_overdue))} day${Math.round(Number(row.days_overdue)) === 1 ? '' : 's'}`,
      norm: Number(row.days_norm),
      weight: Number(row.weight_days),
      pts: weightedPts(row.weight_days, row.days_norm),
    },
    {
      key: 'distance',
      label: 'Distance',
      why: 'Closer to the branch raises priority',
      raw: finite(row.distance_km) == null ? '—' : `${Number(row.distance_km).toFixed(2)} km`,
      norm: Number(row.distance_norm),
      weight: Number(row.weight_distance),
      pts: weightedPts(row.weight_distance, row.distance_norm),
    },
  ];
  const strongest = [...parts]
    .filter((p) => p.pts != null)
    .sort((a, b) => b.pts - a.pts)[0];
  const score = finite(row.score);
  const rank = row.ranking != null ? `#${row.ranking}` : '—';
  const lead = strongest
    ? `Rank ${rank} mainly from ${strongest.label.toLowerCase()} (${strongest.pts.toFixed(3)} of ${(score || 0).toFixed(3)}).`
    : `Rank ${rank} from the 40/30/30 preference score.`;
  return { lead, parts, score, matches: scoreMatchesStoredFactors(row) };
}

const SAW_BAND_LEGEND = [
  { key: 'high', className: 'high', label: 'High priority ≥ 0.75' },
  { key: 'mid', className: 'mid', label: 'Medium 0.45–0.749' },
  { key: 'low', className: 'low', label: 'Lower < 0.45' },
];

function scoreTone(score) {
  const value = Number(score) || 0;
  if (value >= 0.75) return 'high';
  if (value >= 0.45) return 'mid';
  return 'low';
}

function hasCoords(lat, lng) {
  const a = Number(lat);
  const b = Number(lng);
  return Number.isFinite(a) && Number.isFinite(b) && !(a === 0 && b === 0);
}

function finite(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function round2(n) {
  return Math.round(Number(n) * 100) / 100;
}

function round3(n) {
  return Math.round(Number(n) * 1000) / 1000;
}

function hasStoredFactors(row) {
  return [
    'outstanding_balance',
    'days_overdue',
    'distance_km',
    'balance_norm',
    'days_norm',
    'distance_norm',
    'weight_balance',
    'weight_days',
    'weight_distance',
  ].every((key) => finite(row?.[key]) != null);
}

function recomputedScore(row) {
  if (!hasStoredFactors(row)) return null;
  return round3(
    Number(row.weight_balance) * Number(row.balance_norm)
    + Number(row.weight_days) * Number(row.days_norm)
    + Number(row.weight_distance) * Number(row.distance_norm)
  );
}

function scoreMatchesStoredFactors(row) {
  const next = recomputedScore(row);
  const stored = finite(row?.score);
  if (next == null || stored == null) return null;
  return Math.abs(next - stored) < 0.0005;
}

function expectedNorms(row) {
  const maxBalance = finite(row?.cohort_max_balance);
  const maxDays = finite(row?.cohort_max_days);
  const minDistance = finite(row?.cohort_min_distance);
  const balance = finite(row?.outstanding_balance);
  const days = finite(row?.days_overdue);
  const distance = finite(row?.distance_km);
  if ([maxBalance, maxDays, minDistance, balance, days, distance].some((n) => n == null)) return null;
  return {
    balance_norm: maxBalance > 0 ? round2(balance / maxBalance) : 0,
    days_norm: maxDays > 0 ? round2(days / maxDays) : 0,
    distance_norm: distance > 0 && minDistance > 0 ? round2(minDistance / distance) : 0,
  };
}

function normsMatchCohort(row) {
  const expected = expectedNorms(row);
  if (!expected || !hasStoredFactors(row)) return null;
  return ['balance_norm', 'days_norm', 'distance_norm'].every(
    (key) => Math.abs(expected[key] - Number(row[key])) < 0.001
  );
}

function formatSavedMoney(value) {
  const n = finite(value);
  if (n == null) return '—';
  return formatCurrency(n);
}

function ranksFollowScores(rows) {
  const ordered = [...rows].sort(
    (a, b) => Number(b.score) - Number(a.score) || Number(a.customer_id) - Number(b.customer_id)
  );
  return ordered.every((row, index) => Number(row.ranking) === index + 1);
}

function buildExportRows(rows) {
  return rows.map((row) => ({
    Rank: row.ranking,
    Customer: row.customer_name || '',
    Branch: row.branch_name || '',
    Territory: row.territory_name || '',
    Collector: row.collector_name || '',
    Address: row.address || '',
    Balance: finite(row.outstanding_balance) == null ? '' : formatCurrency(row.outstanding_balance),
    Overdue: finite(row.days_overdue) == null ? '' : `${Math.round(Number(row.days_overdue))} days`,
    'Distance km': finite(row.distance_km) == null ? '' : Number(row.distance_km).toFixed(3),
    Score: Number(row.score) || 0,
  }));
}

function exportSawPdf(rows) {
  return downloadPdf(buildExportRows(rows), {
    filename: `saw-priority-${new Date().toISOString().slice(0, 10)}.pdf`,
    title: 'SAW Collection Priority',
    subtitle: 'Customer prioritization ranking',
  });
}

function exportSawCsv(rows) {
  const list = buildExportRows(rows);
  if (!list.length) return false;
  downloadCsv(list, `saw-priority-${new Date().toISOString().slice(0, 10)}.csv`);
  return true;
}

function ScoreBreakdownModal({ row, open, onClose }) {
  if (!open || !row) return null;
  const explanation = buildRankExplanation(row);
  const next = recomputedScore(row);
  return (
    <ConfirmModal
      open={open}
      title="Why this rank?"
      description={`${row.customer_name || `Customer #${row.customer_id}`} · Rank #${row.ranking ?? '—'}`}
      confirmLabel="Close"
      showCancel={false}
      onConfirm={onClose}
      onCancel={onClose}
    >
      <div className="saw-breakdown">
        <p className="saw-breakdown-lead">{typeof explanation === 'string' ? explanation : explanation.lead}</p>
        {typeof explanation !== 'string' ? (
          <>
            <ul className="saw-breakdown-list">
              {explanation.parts.map((part) => {
                const maxPts = Number(part.weight) || 0;
                const pct = maxPts > 0 && part.pts != null
                  ? Math.min(100, Math.round((part.pts / maxPts) * 100))
                  : 0;
                return (
                  <li key={part.key}>
                    <div className="saw-breakdown-row">
                      <strong>{part.label}</strong>
                      <span>{part.raw}</span>
                    </div>
                    <p className="saw-breakdown-why">{part.why}</p>
                    <div className="saw-breakdown-meter" aria-hidden="true">
                      <span style={{ width: `${pct}%` }} />
                    </div>
                    <p className="saw-breakdown-math">
                      {part.pts == null
                        ? 'Contribution unavailable'
                        : `${Math.round(part.weight * 100)}% × ${part.norm.toFixed(2)} norm = ${part.pts.toFixed(3)} pts`}
                    </p>
                  </li>
                );
              })}
            </ul>
            <p className="saw-breakdown-total">
              Preference score{' '}
              <strong>{explanation.score == null ? '—' : explanation.score.toFixed(3)}</strong>
              {next != null ? ` · checks out as ${next.toFixed(3)}` : ''}
              {' · '}company-wide cohort
            </p>
          </>
        ) : null}
      </div>
    </ConfirmModal>
  );
}

export function SawResultsPage({
  navigate,
  showToast,
  lockedBranchId = null,
  allowRecompute = true,
  customersBasePath = '/operating-manager/operations/customers',
  mapPath = '/operating-manager/leaflet',
}) {
  const { drilldown, closeDrilldown, openLocalDrilldown } = useChartDrilldown({ showToast });
  const branchLocked = lockedBranchId != null && lockedBranchId !== '';
  const canOrgRecompute = allowRecompute !== false && !branchLocked;
  const [results, setResults] = useState([]);
  const [summary, setSummary] = useState(null);
  const [byBranch, setByBranch] = useState([]);
  const [weights, setWeights] = useState({ balance: 0.4, daysOverdue: 0.3, distance: 0.3 });
  const [normalizationNote, setNormalizationNote] = useState('');
  const [loading, setLoading] = useState(true);
  const [recomputing, setRecomputing] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [search, setSearch] = useState('');
  const [branchId, setBranchId] = useState(branchLocked ? String(lockedBranchId) : 'all');
  const [collectorFilter, setCollectorFilter] = useState('all');
  const [sortKey, setSortKey] = useState('ranking');
  const [scoreBand, setScoreBand] = useState('all');
  const [exportOpen, setExportOpen] = useState(false);
  const [exportFormat, setExportFormat] = useState('csv');
  const [exportBusy, setExportBusy] = useState(false);
  const [breakdownRow, setBreakdownRow] = useState(null);

  useEffect(() => {
    if (branchLocked) setBranchId(String(lockedBranchId));
  }, [branchLocked, lockedBranchId]);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      try {
        const params = {};
        if (search.trim()) params.search = search.trim();
        if (branchLocked) params.branch_id = lockedBranchId;
        else if (branchId !== 'all') params.branch_id = branchId;
        params.limit = 5000;
        const result = await fetchSawResults(params);
        if (cancelled) return;
        if (result.success) {
          setResults(result.data || []);
          setSummary(result.summary || null);
          setByBranch(result.byBranch || []);
          if (result.weights) setWeights(result.weights);
          setNormalizationNote(result.meta?.normalizationNote || '');
        } else {
          setResults([]);
          showToast?.(result.message || 'Failed to load SAW results.', 'error');
        }
      } catch {
        if (!cancelled) showToast?.('Failed to load SAW results.', 'error');
      }
      if (!cancelled) {
        setLoading(false);
        setRecomputing(false);
      }
    }
    const timer = setTimeout(load, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [search, branchId, showToast, reloadKey, branchLocked, lockedBranchId]);

  async function handleRecompute() {
    if (!canOrgRecompute) {
      showToast?.('Only Operating Managers can recompute org-wide SAW scores.', 'error');
      return;
    }
    setRecomputing(true);
    try {
      const result = await recomputeOrgSawResults();
      if (result.success) {
        showToast?.(result.message || 'SAW results refreshed.', 'success');
        setReloadKey((key) => key + 1);
      } else {
        showToast?.(result.message || 'Failed to recompute SAW.', 'error');
      }
    } catch {
      showToast?.('Failed to recompute SAW.', 'error');
    } finally {
      setRecomputing(false);
    }
  }

  function handleReloadView() {
    setReloadKey((key) => key + 1);
  }

  const collectorOptions = useMemo(() => {
    const names = new Set();
    results.forEach((row) => {
      const name = String(row.collector_name || '').trim();
      if (name) names.add(name);
    });
    return [...names].sort((a, b) => a.localeCompare(b));
  }, [results]);

  const sorted = useMemo(() => {
    let rows = results.filter((r) => Number(r.days_overdue) >= 0);
    if (collectorFilter !== 'all') {
      rows = rows.filter((r) => String(r.collector_name || '').trim() === collectorFilter);
    }
    if (scoreBand === 'high') rows = rows.filter((r) => Number(r.score) >= 0.75);
    else if (scoreBand === 'mid') rows = rows.filter((r) => Number(r.score) >= 0.45 && Number(r.score) < 0.75);
    else if (scoreBand === 'low') rows = rows.filter((r) => Number(r.score) < 0.45);

    if (sortKey === 'score') {
      rows.sort((a, b) => Number(b.score) - Number(a.score));
    } else if (sortKey === 'balance') {
      rows.sort((a, b) => Number(b.outstanding_balance) - Number(a.outstanding_balance));
    } else {
      rows.sort((a, b) => Number(a.ranking) - Number(b.ranking) || Number(b.score) - Number(a.score));
    }
    return rows;
  }, [results, sortKey, scoreBand, collectorFilter]);

  const pagination = usePagination(sorted);
  const rows = pagination.paginatedData;

  const bandCounts = useMemo(() => {
    const base = results.filter((r) => {
      if (collectorFilter === 'all') return true;
      return String(r.collector_name || '').trim() === collectorFilter;
    });
    const high = base.filter((r) => Number(r.score) >= 0.75).length;
    const mid = base.filter((r) => Number(r.score) >= 0.45 && Number(r.score) < 0.75).length;
    const low = base.filter((r) => Number(r.score) < 0.45).length;
    return { high, mid, low };
  }, [results, collectorFilter]);

  const scoreHistogram = useMemo(() => {
    const buckets = [
      { name: '0–0.25', min: 0, max: 0.25, count: 0 },
      { name: '0.25–0.5', min: 0.25, max: 0.5, count: 0 },
      { name: '0.5–0.75', min: 0.5, max: 0.75, count: 0 },
      { name: '0.75–1.0', min: 0.75, max: 1.01, count: 0 },
    ];
    sorted.forEach((row) => {
      const score = Number(row.score) || 0;
      const bucket = buckets.find((b) => score >= b.min && score < b.max);
      if (bucket) bucket.count += 1;
    });
    return buckets;
  }, [sorted]);

  const mapMarkers = useMemo(
    () => sorted
      .filter((row) => hasCoords(row.latitude, row.longitude))
      .slice(0, 60)
      .map((row) => ({
        id: row.result_id || row.customer_id,
        position: [Number(row.latitude), Number(row.longitude)],
        label: String(row.ranking || '#'),
        color: scoreTone(row.score) === 'high' ? '#b91c1c' : scoreTone(row.score) === 'mid' ? '#c2410c' : '#153450',
        popup: `#${row.ranking} · ${row.customer_name} · ${Number(row.score).toFixed(3)} · ${row.branch_name || ''}`,
      })),
    [sorted]
  );

  const mapBounds = mapMarkers.map((marker) => marker.position);
  const mapCenter = mapBounds[0] || [6.7534, 125.6558];
  const mappedCount = mapMarkers.length;
  const missingFactors = Number(summary?.missingFactors ?? results.filter((row) => !hasStoredFactors(row)).length);
  const fullQueueLoaded = !search.trim()
    && (branchLocked || branchId === 'all')
    && collectorFilter === 'all'
    && scoreBand === 'all'
    && results.length > 0
    && results.length === Number(summary?.total || 0);
  const scoresCheckOut = fullQueueLoaded && results.every((row) => scoreMatchesStoredFactors(row) && normsMatchCohort(row));
  const ranksCheckOut = fullQueueLoaded && ranksFollowScores(results);
  const showMismatchWarning = results.length > 0 && fullQueueLoaded && !(scoresCheckOut && ranksCheckOut) && missingFactors === 0;

  async function runExport() {
    setExportBusy(true);
    try {
      const ok = exportFormat === 'pdf' ? exportSawPdf(sorted) : exportSawCsv(sorted);
      if (ok) {
        showToast?.(
          exportFormat === 'pdf' ? 'SAW priority exported as PDF.' : 'SAW priority exported as CSV.',
          'success'
        );
        setExportOpen(false);
      } else {
        showToast?.('Nothing to export for the current filters.', 'error');
      }
    } catch (err) {
      console.error('[SawResults] export failed:', err);
      showToast?.('Export failed. Please try again.', 'error');
    } finally {
      setExportBusy(false);
    }
  }

  const calculatedLabel = summary?.calculatedFor
    ? formatDisplayDate(summary.calculatedFor)
    : (summary?.lastGeneratedAt ? formatDisplayDate(summary.lastGeneratedAt) : '—');
  const savedLabel = summary?.savedAt || summary?.lastGeneratedAt
    ? formatDisplayDateTime(summary.savedAt || summary.lastGeneratedAt)
    : '—';

  if (loading && !results.length) return <LoadingState variant="chart" message="Loading SAW results…" />;

  return (
    <div className="page saw-results-page">
      <section className="panel content-panel relative saw-hero">
        <div className="saw-hero-glow" aria-hidden="true" />
        <div className="saw-results-toolbar">
          <div>
            <h3 style={{ margin: 0, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              SAW Collection Priority
              <InfoTip placement="above" label="How SAW works" text={SAW_FORMULA_TIP} />
            </h3>
            <p className="text-ink/70" style={{ margin: '6px 0 0', fontSize: '0.88rem', maxWidth: 620 }}>
              {branchLocked
                ? 'Read-only branch view of company-wide collection priority scores.'
                : 'Org-wide collector visit priority from the latest SAW refresh.'}
            </p>
            <p className="muted" style={{ margin: '8px 0 0', fontSize: '0.85rem' }}>
              Calculated for {calculatedLabel}
              {' · '}
              Saved {savedLabel}
              {summary && summary.isFreshToday === false ? (
                <span className="status-text status-text-warning" style={{ marginLeft: 8 }}>
                  Not refreshed today
                </span>
              ) : null}
              {missingFactors > 0 ? ` · ${missingFactors} row${missingFactors === 1 ? '' : 's'} missing factors` : ''}
            </p>
          </div>
          <div className="saw-results-actions">
            {canOrgRecompute ? (
              <button
                className="button"
                type="button"
                onClick={handleRecompute}
                disabled={recomputing || loading}
              >
                {recomputing ? 'Recomputing…' : 'Recompute'}
              </button>
            ) : (
              <button
                className="button secondary"
                type="button"
                onClick={handleReloadView}
                disabled={loading}
                title="Reload the saved priority list. Org-wide recompute is reserved for Operating Managers."
              >
                Reload
              </button>
            )}
            <button
              className="button secondary"
              type="button"
              onClick={() => {
                setExportFormat('csv');
                setExportOpen(true);
              }}
              disabled={!sorted.length}
            >
              Export File
            </button>
            <button
              className="button secondary"
              type="button"
              onClick={() => navigate(mapPath)}
            >
              {branchLocked ? 'Field Map' : 'Network Map'}
            </button>
          </div>
        </div>

        <div className="saw-formula-strip">
          <div className="saw-formula-label">
            Preference score
            <InfoTip placement="above" label="About SAW weights" text={SAW_FORMULA_TIP} />
          </div>
          <div className="saw-formula-eq">
            <span className="saw-formula-term">
              <em>{Math.round((weights.balance || 0) * 100)}%</em> Balance
            </span>
            <span className="saw-formula-op">+</span>
            <span className="saw-formula-term">
              <em>{Math.round((weights.daysOverdue || 0) * 100)}%</em> Days overdue
            </span>
            <span className="saw-formula-op">+</span>
            <span className="saw-formula-term">
              <em>{Math.round((weights.distance || 0) * 100)}%</em> Distance
              <span className="saw-formula-cost">closer better</span>
            </span>
          </div>
          <p className="saw-formula-meta">
            {normalizationNote
              || 'Company-wide normalization — branch filters change the list, not the stored score.'}
          </p>
        </div>
      </section>

      <section className="panel content-panel relative overflow-hidden">
        {!branchLocked && byBranch.length ? (
          <div className="org-leaflet-branch-chips saw-branch-chips" role="group" aria-label="Branch filter">
            <button
              type="button"
              className={`org-leaflet-chip${branchId === 'all' ? ' active' : ''}`}
              onClick={() => setBranchId('all')}
            >
              All Branches
              <em>{summary?.total ?? results.length}</em>
            </button>
            {byBranch.map((branch, index) => (
              <button
                key={branch.branchId}
                type="button"
                className={`org-leaflet-chip${String(branchId) === String(branch.branchId) ? ' active' : ''}`}
                style={{ '--chip-accent': BRANCH_COLORS[index % BRANCH_COLORS.length] }}
                onClick={() => setBranchId(String(branch.branchId))}
              >
                <span
                  className="org-leaflet-chip-dot"
                  style={{ background: BRANCH_COLORS[index % BRANCH_COLORS.length] }}
                />
                {String(branch.branchName || '').replace(' Branch', '')}
                <em>{branch.rankedCount}</em>
              </button>
            ))}
          </div>
        ) : null}

        <div className="saw-results-filter-row" role="toolbar" aria-label="SAW filters">
          <div className="search-bar saw-search">
            <NavIcon name="search" />
            <input
              className="search-input"
              type="search"
              placeholder={branchLocked ? 'Search customer or territory…' : 'Search customer, branch, or territory…'}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              aria-label="Search SAW results"
            />
          </div>
          {!branchLocked ? (
            <select className="filter-select" value={branchId} onChange={(e) => setBranchId(e.target.value)} aria-label="Branch">
              <option value="all">All Branches</option>
              {byBranch.map((branch) => (
                <option key={branch.branchId} value={branch.branchId}>{branch.branchName}</option>
              ))}
            </select>
          ) : null}
          <select
            className="filter-select"
            value={collectorFilter}
            onChange={(e) => setCollectorFilter(e.target.value)}
            aria-label="Collector"
          >
            <option value="all">All collectors</option>
            {collectorOptions.map((name) => (
              <option key={name} value={name}>{name}</option>
            ))}
          </select>
          <select
            className="filter-select"
            value={scoreBand}
            onChange={(e) => setScoreBand(e.target.value)}
            aria-label="Priority band"
          >
            <option value="all">All priorities</option>
            <option value="high">High priority (≥ 0.75) · {bandCounts.high}</option>
            <option value="mid">Medium (0.45–0.749) · {bandCounts.mid}</option>
            <option value="low">Lower (&lt; 0.45) · {bandCounts.low}</option>
          </select>
          <select className="filter-select" value={sortKey} onChange={(e) => setSortKey(e.target.value)} aria-label="Sort">
            <option value="ranking">Sort: Rank</option>
            <option value="score">Sort: Score</option>
            <option value="balance">Sort: Balance</option>
          </select>
        </div>

        <div className="list-section-header" style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center', justifyContent: 'space-between' }}>
          <h3 style={{ margin: 0 }}>
            Priority Queue
            <span className="text-ink/70" style={{ fontWeight: 400, fontSize: '0.88rem' }}>
              {' '}
              (
              {sorted.length}
              )
            </span>
          </h3>
          <div className="saw-map-legend" style={{ margin: 0 }} aria-label="Priority band legend">
            {SAW_BAND_LEGEND.map((item) => (
              <span key={item.key} className={item.className}>{item.label}</span>
            ))}
          </div>
        </div>

        {missingFactors > 0 ? (
          <p className="saw-audit-note">
            {`${missingFactors} saved row${missingFactors === 1 ? '' : 's'} still have only a score and rank. Recompute to store factor values.`}
          </p>
        ) : null}
        {showMismatchWarning ? (
          <p className="saw-audit-note">
            A saved score or rank does not match the stored factors. Recompute and review highlighted rows.
          </p>
        ) : null}

        {sorted.length === 0 ? (
          <EmptyState
            title="No SAW results found"
            description={branchLocked
              ? 'Results appear after the daily org SAW refresh. Ask an Operating Manager if scores look stale.'
              : 'Results appear after org SAW refresh.'}
          />
        ) : (
          <>
            <div className="corvex-table-wrapper">
              <table className="corvex-table corvex-table-saw">
                <thead>
                  <tr>
                    <th className="saw-col-rank">Rank</th>
                    <th className="saw-col-customer">Customer</th>
                    {!branchLocked ? <th className="saw-col-branch">Branch</th> : null}
                    <th className="saw-col-territory">Territory</th>
                    <th className="saw-col-collector">Collector</th>
                    <th className="saw-col-balance">
                      <span className="org-network-th">
                        Balance
                        <InfoTip placement="end" label="About Balance" text="Benefit criterion (40%). Higher outstanding balance raises priority after company-wide normalization." />
                      </span>
                    </th>
                    <th className="saw-col-days">
                      <span className="org-network-th">
                        Overdue
                        <InfoTip placement="end" label="About Days Overdue" text="Benefit criterion (30%). More days past due raises priority. If every ranked customer is due today (0 days), this criterion is dropped and the other weights are renormalized." />
                      </span>
                    </th>
                    <th className="saw-col-distance">
                      <span className="org-network-th">
                        Distance
                        <InfoTip placement="end" label="About Distance" text="Cost criterion (30%). Closer branch→customer Haversine distance raises priority (min ÷ actual). Customers without GPS pins are excluded before scoring." />
                      </span>
                    </th>
                    <th className="saw-col-score">
                      <span className="org-network-th">
                        Score
                        <InfoTip placement="end" label="About SAW Score" text={SAW_SCORE_TIP} />
                      </span>
                    </th>
                    <th className="saw-col-actions" title="Actions" aria-label="Actions" />
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => {
                    const tone = scoreTone(row.score);
                    const pct = Math.min(100, Math.max(4, Number(row.score) * 100));
                    const days = finite(row.days_overdue);
                    return (
                      <tr key={row.result_id} className={`saw-row-${tone}`}>
                        <td className="saw-col-rank">
                          <span className={`saw-rank-badge ${Number(row.ranking) <= 3 ? 'top' : ''}`}>
                            #{row.ranking}
                          </span>
                        </td>
                        <td className="saw-col-customer">
                          <strong>{row.customer_name || `Customer #${row.customer_id}`}</strong>
                          {row.address ? (
                            <span className="saw-customer-address">
                              {row.address}
                            </span>
                          ) : null}
                        </td>
                        {!branchLocked ? (
                          <td className="saw-col-branch" title={row.branch_name || undefined}>{row.branch_name || '—'}</td>
                        ) : null}
                        <td className="saw-col-territory" title={row.territory_name || undefined}>{row.territory_name || '—'}</td>
                        <td className="saw-col-collector" title={row.collector_name || undefined}>{row.collector_name || '—'}</td>
                        <td className="saw-col-balance">{formatSavedMoney(row.outstanding_balance)}</td>
                        <td className="saw-col-days">
                          {days == null ? '—' : `${Math.round(days)} day${Math.round(days) === 1 ? '' : 's'}`}
                        </td>
                        <td className="saw-col-distance">{finite(row.distance_km) == null ? '—' : `${Number(row.distance_km).toFixed(1)} km`}</td>
                        <td className="saw-col-score">
                          <div className="saw-score-cell">
                            <span className={`saw-score-pill ${tone}`}>
                              {Number(row.score).toFixed(3)}
                            </span>
                            <div className="saw-score-meter compact" aria-hidden="true">
                              <span style={{ width: `${pct}%` }} />
                            </div>
                          </div>
                        </td>
                        <td className="table-actions saw-col-actions" onClick={(e) => e.stopPropagation()}>
                          <RowActionMenu
                            label={`Actions for ${row.customer_name || 'customer'}`}
                            items={[
                              {
                                key: 'breakdown',
                                label: 'View score breakdown',
                                onSelect: () => setBreakdownRow(row),
                              },
                              {
                                key: 'map',
                                label: 'Open on Field Map',
                                onSelect: () => navigate(mapPath),
                              },
                              {
                                key: 'customer',
                                label: 'Open customer',
                                onSelect: () => navigate(`${customersBasePath}/${row.customer_id}`),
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
            <Pagination {...pagination} />
          </>
        )}
      </section>

      <div className="saw-split-grid saw-split-2">
        <section className="panel content-panel relative overflow-hidden">
          <div className="flex flex-col md:flex-row justify-between gap-4 items-start md:items-center mb-4">
            <div>
              <h3 style={{ margin: 0 }}>Score Distribution</h3>
              <p className="text-ink/70" style={{ margin: '4px 0 0', fontSize: '0.85rem' }}>
                How preference scores cluster in the current filter · click a bar
              </p>
            </div>
          </div>
          {sorted.length ? (
            <ResponsiveContainer width="100%" height={220}>
              <BarChart
                data={scoreHistogram}
                style={{ cursor: 'pointer' }}
                onClick={(state) => {
                  const label = state?.activeLabel;
                  const bucket = scoreHistogram.find((b) => b.name === label);
                  if (!bucket) return;
                  const bandRows = sorted.filter((r) => {
                    const score = Number(r.score) || 0;
                    return score >= bucket.min && score < bucket.max;
                  });
                  openLocalDrilldown({
                    title: 'SAW score band',
                    category: label,
                    dateRange: 'Current SAW results',
                    columnSet: 'saw',
                    rows: bandRows.map((r) => ({
                      ranking: r.ranking,
                      customer_name: r.customer_name,
                      branch_name: r.branch_name,
                      score: r.score,
                      outstanding_balance: r.outstanding_balance,
                      days_overdue: r.days_overdue,
                    })),
                    totals: [{ label: 'Customers', value: bandRows.length }],
                    filenameBase: `saw-score-${label}`,
                  });
                }}
              >
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                <XAxis dataKey="name" tick={{ fontSize: 11 }} />
                <YAxis allowDecimals={false} tick={{ fontSize: 12 }} />
                <Tooltip />
                <Bar dataKey="count" name="Customers" fill="#153450" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          ) : (
            <EmptyState title="No scores yet" description="Distribution appears once SAW results exist." />
          )}
        </section>

        <section className="panel content-panel relative overflow-hidden">
          <div className="flex flex-col md:flex-row justify-between gap-4 items-start md:items-center mb-4">
            <div>
              <h3 style={{ margin: 0 }}>Priority Map</h3>
              <p className="text-ink/70" style={{ margin: '4px 0 0', fontSize: '0.85rem' }}>
                {mappedCount} mapped account{mappedCount === 1 ? '' : 's'} in the current filter
              </p>
            </div>
          </div>
          {mapMarkers.length ? (
            <>
              <div className="org-leaflet-map-shell">
                <LeafletMap
                  center={mapCenter}
                  zoom={branchId === 'all' ? 8 : 12}
                  height={200}
                  fitBounds={mapBounds.length ? mapBounds : null}
                  markers={mapMarkers}
                />
              </div>
              <div className="saw-map-legend" aria-label="Priority band legend">
                {SAW_BAND_LEGEND.map((item) => (
                  <span key={item.key} className={item.className}>{item.label}</span>
                ))}
              </div>
            </>
          ) : (
            <EmptyState title="No map pins" description="Ranked customers need latitude and longitude to appear here." />
          )}
        </section>
      </div>

      <ConfirmModal
        open={exportOpen}
        title="Export File"
        description="Choose a format for the currently filtered priority rows."
        confirmLabel="Export"
        cancelLabel="Cancel"
        busy={exportBusy}
        busyLabel="Exporting…"
        onCancel={() => { if (!exportBusy) setExportOpen(false); }}
        onConfirm={runExport}
      >
        <div className="form-group" style={{ marginTop: 8 }}>
          <label className="muted" htmlFor="saw-export-format">Format</label>
          <select
            id="saw-export-format"
            className="filter-select"
            value={exportFormat}
            onChange={(e) => setExportFormat(e.target.value)}
            disabled={exportBusy}
          >
            <option value="csv">CSV</option>
            <option value="pdf">PDF</option>
          </select>
        </div>
      </ConfirmModal>

      <ScoreBreakdownModal
        row={breakdownRow}
        open={Boolean(breakdownRow)}
        onClose={() => setBreakdownRow(null)}
      />

      <ChartDrilldownModal {...drilldown} onClose={closeDrilldown} showToast={showToast} />
    </div>
  );
}
