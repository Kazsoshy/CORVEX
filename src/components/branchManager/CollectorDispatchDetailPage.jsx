import { useEffect, useMemo, useRef, useState } from 'react';
import { EmptyState } from '../shared/EmptyState';
import { LoadingState } from '../shared/LoadingState';
import { InfoTip } from '../shared/InfoTip.jsx';
import { Pagination } from '../shared/Pagination';
import { usePagination } from '../../hooks/usePagination';
import { StatusBadge } from '../StatusBadge';
import LeafletMap from '../common/LeafletMap';
import { formatCurrency, formatDisplayDate, formatPhone } from '../../utils/formatters.js';
import {
  getBranchCollectorDetail,
  fetchCollectorSawPriority,
  previewCollectorCollectionRoute,
  assignCollectorCollectionRoute,
} from '../../api/branchManagerService.js';

/* ---------- small local helpers (copied from CollectorsDispatchPages.jsx) ---------- */

function manilaDateInputValue() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function normalizeRouteStatus(status) {
  const value = String(status || 'No Route');
  if (value === 'Done') return 'Completed';
  return value;
}

function parseCoord(value) {
  if (value === '' || value == null) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function validLatLng(lat, lng) {
  const a = parseCoord(lat);
  const b = parseCoord(lng);
  if (a == null || b == null) return null;
  if (a === 0 && b === 0) return null;
  return [a, b];
}

function assignmentStatusLabel(row, assignedIds) {
  if (row.assignment_block === 'assigned_to_other_collector') {
    return `Already assigned to ${row.assigned_collector_name || 'another collector'}`;
  }
  if (row.assignment_block === 'already_scheduled' || assignedIds.has(String(row.customer_id))) {
    return 'Already on this route';
  }
  if (row.book_status === 'unassigned') return 'Not in this Collector\'s permanent portfolio';
  if (row.book_status === 'own_book') return 'In permanent portfolio';
  if (row.book_status === 'coverage') {
    return row.account_manager_name
      ? `Temporary cover (${row.account_manager_name}'s book)`
      : 'Temporary whole-book cover';
  }
  return 'Eligible';
}

function roadProviderNote(provider) {
  if (provider === 'osrm') return 'Visiting order uses road-network travel times.';
  if (provider === 'haversine-fallback') {
    return 'Road routing unavailable — visiting order uses straight-line distances.';
  }
  if (provider === 'priority-order' || provider === 'saw-fallback') {
    return 'Visiting order follows priority ranking until road routing is available.';
  }
  return null;
}

function formatMinutes(min) {
  const n = Number(min);
  if (!Number.isFinite(n)) return '—';
  if (n < 60) return `${Math.round(n)} min`;
  const h = Math.floor(n / 60);
  const m = Math.round(n % 60);
  return m ? `${h}h ${m}m` : `${h}h`;
}

function haversineKmClient(lat1, lon1, lat2, lon2) {
  const toRad = (d) => (Number(d) * Math.PI) / 180;
  const p1 = toRad(lat1);
  const p2 = toRad(lat2);
  const dlat = p2 - p1;
  const dlon = toRad(lon2) - toRad(lon1);
  const a = Math.sin(dlat / 2) ** 2
    + Math.cos(p1) * Math.cos(p2) * Math.sin(dlon / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(a));
}

/** Client fallback when API meta.routeEstimate is missing (stale server / no matrix). */
function buildClientRouteEstimate(orderedRows, depotLat, depotLon) {
  const stops = (orderedRows || [])
    .map((row) => validLatLng(
      row.latitude ?? row.cust_lat ?? row.lat,
      row.longitude ?? row.cust_lon ?? row.lon
    ))
    .filter(Boolean);
  if (!stops.length || !Number.isFinite(Number(depotLat)) || !Number.isFinite(Number(depotLon))) {
    return null;
  }
  let distanceKm = 0;
  let prev = [Number(depotLat), Number(depotLon)];
  for (const stop of stops) {
    distanceKm += haversineKmClient(prev[0], prev[1], stop[0], stop[1]);
    prev = stop;
  }
  const distance = Math.round(distanceKm * 10) / 10;
  const durationMin = Math.round((distance / 25) * 60 * 10) / 10;
  const fuelLiters = Math.round(distance * 0.1 * 10) / 10;
  return {
    roadProvider: 'haversine-fallback',
    distanceKm: distance,
    durationMin,
    distanceSavedKm: null,
    timeSavedMin: null,
    fuelLiters,
    fuelCostPhp: Math.round(fuelLiters * 70),
    fuelLitersPerKm: 0.1,
    fuelPhpPerLiter: 70,
  };
}

/** Hover copy for route estimate metrics — source + how to validate. */
function routeEstimateTip(key, estimate) {
  const provider = estimate?.roadProvider || 'unknown';
  const providerLabel = provider === 'osrm'
    ? 'OSRM road network (driving table)'
    : provider === 'haversine-fallback'
      ? 'straight-line (Haversine) fallback when OSRM is unavailable'
      : 'priority order only (no road matrix yet)';
  if (key === 'distance') {
    return `Source: sum of optimized stop-to-stop leg distances from ${providerLabel} after you click Optimize. Validate: compare with Field Map path length or a maps app for the same stop order; expect small differences vs live traffic.`;
  }
  if (key === 'duration') {
    return `Source: sum of optimized leg drive times from ${providerLabel}. Validate: drive the published order or check OSRM/maps ETA for the same sequence; not a promise of on-street arrival time.`;
  }
  if (key === 'saved') {
    return `Source: SAW priority order path totals minus optimized path totals on the same distance/time matrix. Validate: re-run Optimize; saved values should be ≥ 0 when optimization improves the naive SAW sequence.`;
  }
  if (key === 'fuel') {
    const lpk = estimate?.fuelLitersPerKm ?? 0.1;
    const php = estimate?.fuelPhpPerLiter ?? 70;
    return `Source: estimate only — route km × ${lpk} L/km × ₱${php}/L (planning constants, not pump receipts). Validate: compare to actual fuel used on the day; adjust constants in ops policy if your fleet differs.`;
  }
  return '';
}

function buildMarkersFromRows(rows, {
  idKey = 'customer_id',
  labelKey = 'route_sequence',
  nameKey = 'customer_name',
  statusKey = 'status',
  color = '#093850',
} = {}) {
  return (rows || [])
    .map((row, index) => {
      const lat = row.latitude ?? row.lat ?? row.customer_latitude;
      const lng = row.longitude ?? row.lng ?? row.customer_longitude;
      const position = validLatLng(lat, lng);
      if (!position) return null;
      const stopLabel = row[labelKey] || row.stopNumber || row.stop_number || (index + 1);
      const name = row[nameKey] || row.customerName || row.account || 'Stop';
      const status = row[statusKey] || row.visit_status || '';
      return {
        id: `m-${row[idKey] || row.visitId || row.visit_id || index}`,
        position,
        label: String(stopLabel),
        color: status === 'Completed' ? '#10b981' : color,
        popup: `#${stopLabel} ${name}${status ? ` (${status})` : ''}`,
      };
    })
    .filter(Boolean);
}

/* ---------- local presentational helpers ---------- */

const CHIP_STYLE = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
  padding: '2px 8px',
  borderRadius: 999,
  fontSize: '0.75rem',
  fontWeight: 600,
  lineHeight: 1.4,
  border: '1px solid var(--surface-3, #e2e8f0)',
  background: 'var(--surface-2, #f1f5f9)',
  color: 'var(--text-secondary, #475569)',
  whiteSpace: 'nowrap',
};

const WARNING_CHIP_STYLE = {
  ...CHIP_STYLE,
  padding: '4px 10px',
  fontSize: '0.8rem',
  cursor: 'pointer',
  color: '#b45309',
  borderColor: '#fcd34d',
  background: '#fffbeb',
};

function MapPinIcon({ active }) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke={active ? '#1d4ed8' : '#9ca3af'}
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 21s-7-6.2-7-11a7 7 0 0 1 14 0c0 4.8-7 11-7 11z" />
      <circle cx="12" cy="10" r="2.5" />
      {active ? null : <path d="M4 4l16 16" />}
    </svg>
  );
}

function telHref(value) {
  const cleaned = String(value || '').replace(/[^\d+]/g, '');
  return cleaned ? `tel:${cleaned}` : null;
}

function PhoneLink({ value }) {
  const href = telHref(value);
  if (!href) return <span>—</span>;
  return <a href={href} className="link">{formatPhone(value)}</a>;
}

function ExcludedTable({ rows, assignedIds, emptyTitle, emptyDescription }) {
  const pagination = usePagination(rows);
  if (!rows.length) {
    return <EmptyState title={emptyTitle} description={emptyDescription} />;
  }
  return (
    <>
      <div className="corvex-table-wrapper">
        <table className="corvex-table">
          <thead>
            <tr>
              <th>Customer</th>
              <th>Contact</th>
              <th>Outstanding</th>
              <th>Reason</th>
            </tr>
          </thead>
          <tbody>
            {pagination.paginatedData.map((row) => (
              <tr key={`excluded-${row.customer_id}`}>
                <td>
                  <div>{row.customer_name}</div>
                  <div className="text-ink/70" style={{ fontSize: '0.85rem' }}>{row.customer_code || '—'}</div>
                </td>
                <td><PhoneLink value={row.contact_number || row.phone} /></td>
                <td>{formatCurrency(row.outstanding_balance || 0)}</td>
                <td>{assignmentStatusLabel(row, assignedIds)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {pagination.totalPages > 1 ? <Pagination {...pagination} /> : null}
    </>
  );
}

const SORT_ACCESSORS = {
  rank: (row) => Number(row.rank) || 0,
  customer_name: (row) => String(row.customer_name || '').toLowerCase(),
  outstanding_balance: (row) => Number(row.outstanding_balance) || 0,
  days_overdue: (row) => (row.days_overdue == null ? -Infinity : Number(row.days_overdue)),
};

function visitReasonChips(row) {
  const reasons = Array.isArray(row.visit_reasons) && row.visit_reasons.length
    ? row.visit_reasons
    : (Array.isArray(row.visitReasons) ? row.visitReasons : []);
  return reasons.filter(Boolean);
}

/** Short hover copy explaining why a Visit reason chip was flagged. */
function visitReasonTooltip(reason, row = {}) {
  const label = String(reason || '').trim();
  const dueRaw = row.due_date ?? row.dueDate ?? null;
  const due = dueRaw ? formatDisplayDate(String(dueRaw).slice(0, 10)) : null;
  const days = Number(row.days_overdue ?? row.daysOverdue);
  const bal = Number(row.outstanding_balance ?? row.outstandingBalance);
  const balText = Number.isFinite(bal) && bal > 0
    ? ` Outstanding ${formatCurrency(bal)}.`
    : '';
  if (label === 'Overdue') {
    const dayPart = Number.isFinite(days) && days > 0
      ? `${days} day${days === 1 ? '' : 's'} past due`
      : 'Past due';
    return `${dayPart}${due ? ` (due ${due})` : ''}.${balText}`.trim();
  }
  if (label === 'Due') {
    return `${due ? `Open invoice due on ${due}.` : 'Open invoice with a due date and unpaid balance.'}${balText}`.trim();
  }
  if (label === 'Promise to Pay') {
    const remark = String(row.ptp_remark || row.far_ptp_remark || '').trim();
    return remark
      ? `FAR Promise to Pay: ${remark.slice(0, 140)}`
      : 'Flagged from a Field Activity Report — customer promised to pay; follow up on that commitment.';
  }
  if (label === 'Follow-up') {
    const remark = String(row.followup_remark || row.far_followup_remark || '').trim();
    return remark
      ? `FAR Follow-up: ${remark.slice(0, 140)}`
      : 'Flagged from a Field Activity Report — collector marked Follow-up; another visit is needed.';
  }
  if (label === 'Spot Cash') {
    return 'Spot Cash sale awaiting cash pickup on this visit.';
  }
  return label || 'Visit reason';
}

function VisitReasonChips({ row, empty = '—' }) {
  const tags = visitReasonChips(row);
  if (!tags.length) return empty;
  return (
    <span style={{ display: 'inline-flex', flexWrap: 'wrap', gap: 4 }}>
      {tags.map((tag) => (
        <span key={tag} style={CHIP_STYLE} title={visitReasonTooltip(tag, row)}>
          {tag}
        </span>
      ))}
    </span>
  );
}

export function CollectorDispatchDetailPage({
  collectorId,
  navigate,
  opsBase,
  showToast,
}) {
  const searchDate = typeof window !== 'undefined'
    ? new URLSearchParams(window.location.search).get('date')
    : null;
  const [scheduledDate, setScheduledDate] = useState(searchDate || manilaDateInputValue());
  const [detail, setDetail] = useState(null);
  const [sawRows, setSawRows] = useState([]);
  const [sawMeta, setSawMeta] = useState(null);
  const [assignedIds, setAssignedIds] = useState(() => new Set());
  // Ordered array of customer ids (as strings): order = visiting order.
  const [selectedOrder, setSelectedOrder] = useState([]);
  const [previewMeta, setPreviewMeta] = useState(null);
  const [assignBusy, setAssignBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [tab, setTab] = useState('eligible');
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState({ key: 'rank', dir: 'asc' });
  const dragIdRef = useRef(null);
  const [dragOverId, setDragOverId] = useState(null);

  function syncDateInUrl(nextDate) {
    navigate(`${opsBase}/field-operations/collectors/${collectorId}?date=${encodeURIComponent(nextDate)}`);
  }

  async function reload(date) {
    if (!collectorId) {
      setDetail(null);
      setLoadError('Missing collector id.');
      return;
    }
    const [detailResult, sawRes] = await Promise.all([
      getBranchCollectorDetail(collectorId, { scheduled_date: date }),
      fetchCollectorSawPriority(collectorId, { scheduled_date: date }),
    ]);
    if (detailResult.success) {
      setDetail(detailResult.data);
      setLoadError(null);
    } else {
      setDetail(null);
      setLoadError(detailResult.message || 'Collector detail could not be loaded.');
    }
    if (sawRes.success) {
      setSawRows(sawRes.data || []);
      setSawMeta(sawRes.meta || null);
      setAssignedIds(new Set((sawRes.meta?.assignedCustomerIds || []).map(String)));
    } else {
      setSawRows([]);
      setSawMeta(null);
      setAssignedIds(new Set());
    }
    setPreviewMeta(null);
    setSelectedOrder([]);
  }

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      await reload(scheduledDate);
      if (!cancelled) setLoading(false);
    }
    load();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [collectorId, scheduledDate]);

  const profile = detail?.profile;
  const publishedRoute = useMemo(
    () => detail?.publishedRoute || detail?.route || [],
    [detail]
  );
  const routeStatus = normalizeRouteStatus(profile?.todayRouteStatus || 'No Route');

  function isPastDueForWorkDate(row) {
    const days = Number(row.days_overdue ?? row.daysOverdue);
    if (Number.isFinite(days)) return days > 0;
    const due = String(row.due_date || '').slice(0, 10);
    const asOf = String(scheduledDate || '').slice(0, 10);
    return Boolean(due && asOf && due < asOf);
  }

  const eligibleRows = useMemo(
    () => sawRows.filter((row) => (
      !row.assignment_block
      && !assignedIds.has(String(row.customer_id))
      && isPastDueForWorkDate(row)
    )),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sawRows, assignedIds, scheduledDate]
  );

  // Drop any previously selected stops that are no longer past-due eligible.
  useEffect(() => {
    const allowed = new Set(eligibleRows.map((row) => String(row.customer_id)));
    setSelectedOrder((prev) => {
      const next = prev.filter((id) => allowed.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [eligibleRows]);
  const assignedRows = useMemo(
    () => sawRows.filter((row) => (
      row.assignment_block === 'already_scheduled'
      || (!row.assignment_block && assignedIds.has(String(row.customer_id)))
    )),
    [sawRows, assignedIds]
  );
  const blockedRows = useMemo(
    () => sawRows.filter((row) => row.assignment_block && row.assignment_block !== 'already_scheduled'),
    [sawRows]
  );

  const rowById = useMemo(() => {
    const map = new Map();
    sawRows.forEach((row) => map.set(String(row.customer_id), row));
    return map;
  }, [sawRows]);

  const selectedSet = useMemo(() => new Set(selectedOrder), [selectedOrder]);
  const selectedRows = useMemo(
    () => selectedOrder.map((id) => rowById.get(id)).filter(Boolean),
    [selectedOrder, rowById]
  );
  const selectedTotal = useMemo(
    () => selectedRows.reduce((sum, row) => {
      const dueNow = Number(row.amount_due_now);
      if (Number.isFinite(dueNow) && dueNow > 0) return sum + dueNow;
      return sum + (Number(row.outstanding_balance) || 0);
    }, 0),
    [selectedRows]
  );
  const routeEstimate = previewMeta?.routeEstimate || previewMeta?.stats?.routeEstimate || null;

  const query = search.trim().toLowerCase();
  function matchesSearch(row) {
    if (!query) return true;
    return [row.customer_name, row.customer_code, row.phone, row.contact_number, row.address, row.territory_name]
      .some((value) => String(value || '').toLowerCase().includes(query));
  }

  const visibleEligible = useMemo(() => {
    const filtered = eligibleRows.filter(matchesSearch);
    const dir = sort.dir === 'desc' ? -1 : 1;
    const withIndex = filtered.map((row, index) => ({ row, index }));
    withIndex.sort((a, b) => {
      let cmp;
      if (sort.key === 'order') {
        const ai = selectedOrder.indexOf(String(a.row.customer_id));
        const bi = selectedOrder.indexOf(String(b.row.customer_id));
        const av = ai < 0 ? Infinity : ai;
        const bv = bi < 0 ? Infinity : bi;
        if (av === bv) cmp = SORT_ACCESSORS.rank(a.row) - SORT_ACCESSORS.rank(b.row);
        else cmp = av < bv ? -1 : 1;
      } else {
        const get = SORT_ACCESSORS[sort.key] || SORT_ACCESSORS.rank;
        const av = get(a.row);
        const bv = get(b.row);
        cmp = av < bv ? -1 : av > bv ? 1 : 0;
      }
      return cmp * dir || a.index - b.index;
    });
    return withIndex.map((entry) => entry.row);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [eligibleRows, query, sort, selectedOrder]);
  const visibleAssigned = useMemo(
    () => assignedRows.filter(matchesSearch),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [assignedRows, query]
  );
  const visibleBlocked = useMemo(
    () => blockedRows.filter(matchesSearch),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [blockedRows, query]
  );

  const paginationEligible = usePagination(visibleEligible, {
    resetKey: `${query}|${sort.key}|${sort.dir}`,
  });
  const paginationRoute = usePagination(publishedRoute);

  /* ---------- map ---------- */
  const publishedMarkers = useMemo(
    () => (detail?.mapMarkers?.length
      ? detail.mapMarkers.filter((m) => validLatLng(m.position?.[0], m.position?.[1]))
      : buildMarkersFromRows(publishedRoute, {
        idKey: 'customerId',
        labelKey: 'stopNumber',
        nameKey: 'customerName',
      })).map((m, i) => ({ ...m, id: `p-${m.id ?? i}` })),
    [detail, publishedRoute]
  );

  const mapMarkers = useMemo(() => {
    const markers = [...publishedMarkers];
    eligibleRows.forEach((row) => {
      const id = String(row.customer_id);
      if (selectedSet.has(id)) return;
      const position = validLatLng(
        row.latitude ?? row.lat ?? row.customer_latitude,
        row.longitude ?? row.lng ?? row.customer_longitude
      );
      if (!position) return;
      markers.push({
        id: `e-${id}`,
        position,
        label: '',
        color: '#9ca3af',
        popup: `${row.customer_name} · ${formatCurrency(row.outstanding_balance || 0)}`,
      });
    });
    selectedOrder.forEach((id, index) => {
      const row = rowById.get(id);
      if (!row) return;
      const position = validLatLng(
        row.latitude ?? row.lat ?? row.customer_latitude,
        row.longitude ?? row.lng ?? row.customer_longitude
      );
      if (!position) return;
      markers.push({
        id: `s-${id}`,
        position,
        label: String(index + 1),
        color: '#1d4ed8',
        popup: `#${index + 1} ${row.customer_name} · ${formatCurrency(row.outstanding_balance || 0)}`,
      });
    });
    return markers;
  }, [publishedMarkers, eligibleRows, selectedOrder, selectedSet, rowById]);
  const mapBounds = useMemo(() => mapMarkers.map((m) => m.position), [mapMarkers]);
  const mapCenter = mapMarkers[0]?.position || null;
  const selectedMissingCoords = selectedRows.filter((row) => !validLatLng(
    row.latitude ?? row.lat ?? row.customer_latitude,
    row.longitude ?? row.lng ?? row.customer_longitude
  )).length;

  /* ---------- selection / ordering ---------- */
  function resetPreview() {
    setPreviewMeta(null);
  }

  function toggleSelected(customerId) {
    const id = String(customerId);
    setSelectedOrder((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
    resetPreview();
  }

  function selectAllEligible() {
    setSelectedOrder(eligibleRows.map((row) => String(row.customer_id)));
    resetPreview();
  }

  function clearSelection() {
    setSelectedOrder([]);
    resetPreview();
  }

  function toggleAllVisible() {
    const visibleIds = visibleEligible.map((row) => String(row.customer_id));
    const allSelected = visibleIds.length > 0 && visibleIds.every((id) => selectedSet.has(id));
    setSelectedOrder((prev) => {
      if (allSelected) return prev.filter((id) => !visibleIds.includes(id));
      return [...prev, ...visibleIds.filter((id) => !prev.includes(id))];
    });
    resetPreview();
  }

  function toggleSort(key) {
    setSort((prev) => (prev.key === key
      ? { key, dir: prev.dir === 'asc' ? 'desc' : 'asc' }
      : { key, dir: 'asc' }));
  }

  function moveSelected(fromId, toId) {
    if (!fromId || !toId || fromId === toId) return;
    setSelectedOrder((prev) => {
      const from = prev.indexOf(fromId);
      const to = prev.indexOf(toId);
      if (from < 0 || to < 0) return prev;
      const next = [...prev];
      next.splice(from, 1);
      next.splice(to, 0, fromId);
      return next;
    });
    setSort({ key: 'order', dir: 'asc' });
    resetPreview();
  }

  /* ---------- preview / publish (same flows as before) ---------- */
  async function runPreview(ids) {
    const customerIds = (ids || selectedOrder).map(Number);
    if (!customerIds.length) {
      showToast?.('Select customers to preview a route.', 'error');
      return;
    }
    setAssignBusy(true);
    const res = await previewCollectorCollectionRoute(collectorId, {
      scheduled_date: scheduledDate,
      customer_ids: customerIds,
    });
    setAssignBusy(false);
    if (res.success) {
      const optimized = (res.data || []).map((row) => String(row.customer_id));
      if (optimized.length) {
        const known = new Set(optimized);
        setSelectedOrder([
          ...optimized,
          ...selectedOrder.filter((id) => !known.has(id)),
        ]);
        setSort({ key: 'order', dir: 'asc' });
      }
      const meta = res.meta || {};
      let estimate = meta.routeEstimate || meta.stats?.routeEstimate || null;
      if (!estimate?.distanceKm && !estimate?.durationMin) {
        const ordered = (res.data || []).length
          ? res.data
          : customerIds.map((id) => rowById.get(String(id))).filter(Boolean);
        const depotLat = ordered[0]?.branch_lat
          ?? ordered[0]?.branchLat
          ?? detail?.profile?.branchLatitude
          ?? 7.0731;
        const depotLon = ordered[0]?.branch_lon
          ?? ordered[0]?.branchLon
          ?? detail?.profile?.branchLongitude
          ?? 125.6128;
        estimate = buildClientRouteEstimate(ordered, depotLat, depotLon) || estimate;
      }
      setPreviewMeta({
        ...meta,
        routeEstimate: estimate,
        roadProvider: estimate?.roadProvider
          || meta.roadProvider
          || meta.stats?.roadProvider
          || null,
      });
      showToast?.('Route preview ready for review.', 'success');
      setTimeout(() => {
        document.getElementById('collector-route-estimate')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }, 80);
    } else {
      showToast?.(res.message || 'Could not preview route.', 'error');
    }
  }

  async function publishRoute(ids) {
    const customerIds = (ids || selectedOrder).map(Number);
    if (!customerIds.length) {
      showToast?.('Select customers before publishing.', 'error');
      return;
    }
    setAssignBusy(true);
    const res = await assignCollectorCollectionRoute(collectorId, {
      scheduled_date: scheduledDate,
      customer_ids: customerIds,
    });
    setAssignBusy(false);
    if (res.success) {
      showToast?.(res.message || 'Route published.', 'success');
      setSelectedOrder([]);
      setPreviewMeta(null);
      await reload(scheduledDate);
    } else {
      showToast?.(res.message || 'Could not publish route.', 'error');
      if (res.data?.skipped?.length) {
        await reload(scheduledDate);
      }
    }
  }

  if (loading) return <LoadingState variant="detail" message="Loading collector dispatch..." />;
  if (!profile) {
    return (
      <EmptyState
        title="Collector not found"
        description={loadError || 'This collector is not available for your branch.'}
        actionLabel="Back"
        onAction={() => navigate(`${opsBase}/field-operations/collectors`)}
      />
    );
  }

  const emptyBook = Boolean(sawMeta?.emptyBook);
  const hasPublished = publishedRoute.length > 0;
  const allCompleted = hasPublished && publishedRoute.every((r) => r.status === 'Completed');
  const isUnavailable = Boolean(profile.unavailable);
  const canSelect = !allCompleted && !isUnavailable;
  const selectedCount = selectedOrder.length;
  const activeCovers = sawMeta?.activeCovers || [];
  const emailHref = profile.email ? `mailto:${profile.email}` : null;
  const visibleIds = visibleEligible.map((row) => String(row.customer_id));
  const allVisibleSelected = visibleIds.length > 0 && visibleIds.every((id) => selectedSet.has(id));
  const noSelectionReason = 'Select at least one customer first.';
  const optimizeDisabledReason = assignBusy ? 'Please wait — working on your last request.' : (selectedCount ? '' : noSelectionReason);
  const publishDisabledReason = assignBusy ? 'Please wait — working on your last request.' : (selectedCount ? '' : noSelectionReason);

  const tabs = [
    { key: 'eligible', label: 'Eligible', count: eligibleRows.length },
    { key: 'assigned', label: 'Already assigned', count: assignedRows.length },
    { key: 'blocked', label: 'Blocked', count: blockedRows.length },
  ];

  function sortIndicator(key) {
    if (sort.key !== key) return '';
    return sort.dir === 'asc' ? ' ▲' : ' ▼';
  }
  function ariaSort(key) {
    if (sort.key !== key) return 'none';
    return sort.dir === 'asc' ? 'ascending' : 'descending';
  }
  function sortHeader(key, label) {
    return (
      <th aria-sort={ariaSort(key)}>
        <button
          type="button"
          className="button ghost"
          style={{ padding: 0, fontWeight: 'inherit', textTransform: 'inherit' }}
          onClick={() => toggleSort(key)}
        >
          {label}{sortIndicator(key)}
        </button>
      </th>
    );
  }

  const eligibleTable = visibleEligible.length ? (
    <>
      <div className="corvex-table-wrapper">
        <table className="corvex-table">
          <thead>
            <tr>
              <th>
                <input
                  type="checkbox"
                  checked={allVisibleSelected}
                  disabled={!canSelect}
                  onChange={toggleAllVisible}
                  aria-label="Select all listed customers"
                  title="Select all listed customers"
                />
              </th>
              {sortHeader('order', 'Stop')}
              {sortHeader('rank', 'Priority')}
              {sortHeader('customer_name', 'Customer')}
              <th>Contact</th>
              <th>Address</th>
              {sortHeader('outstanding_balance', 'Outstanding')}
              <th title="Installment monthly amount when applicable; otherwise remaining outstanding from the open sale">
                Amount due
              </th>
              <th>Visit reason</th>
            </tr>
          </thead>
          <tbody>
            {paginationEligible.paginatedData.map((row) => {
              const id = String(row.customer_id);
              const isSelected = selectedSet.has(id);
              const stopNo = selectedOrder.indexOf(id) + 1;
              const hasPin = Boolean(validLatLng(row.latitude ?? row.lat, row.longitude ?? row.lng));
              const amountDue = Number(row.amount_due_now);
              const amountDueLabel = Number.isFinite(amountDue) && amountDue > 0
                ? amountDue
                : Number(row.outstanding_balance) || 0;
              const payHint = String(row.pay_type || '').toLowerCase().includes('install')
                ? `Monthly ${formatCurrency(row.monthly_amount || amountDueLabel)}${row.original_maturity_date ? ` · maturity ${formatDisplayDate(row.original_maturity_date)}` : ''}`
                : (row.discount_amount > 0
                  ? `Sale terms · discount ${formatCurrency(row.discount_amount)}`
                  : 'Full remaining balance on open invoice');
              const bookTag = row.book_status === 'coverage'
                ? (row.account_manager_name ? `Cover: ${row.account_manager_name}` : 'Temporary cover')
                : null;
              const draggable = isSelected && canSelect && !assignBusy;
              return (
                <tr
                  key={id}
                  draggable={draggable}
                  onDragStart={(e) => {
                    if (!draggable) return;
                    dragIdRef.current = id;
                    e.dataTransfer.effectAllowed = 'move';
                    try { e.dataTransfer.setData('text/plain', id); } catch { /* ignore */ }
                  }}
                  onDragOver={(e) => {
                    if (dragIdRef.current && isSelected) {
                      e.preventDefault();
                      if (dragOverId !== id) setDragOverId(id);
                    }
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    moveSelected(dragIdRef.current, id);
                    dragIdRef.current = null;
                    setDragOverId(null);
                  }}
                  onDragEnd={() => {
                    dragIdRef.current = null;
                    setDragOverId(null);
                  }}
                  style={{
                    background: isSelected ? 'var(--surface-2, #f1f5f9)' : undefined,
                    outline: dragOverId === id ? '2px dashed #1d4ed8' : undefined,
                    cursor: draggable ? 'grab' : undefined,
                  }}
                >
                  <td>
                    <input
                      type="checkbox"
                      checked={isSelected}
                      disabled={!canSelect}
                      title="Select for publish"
                      onChange={() => toggleSelected(id)}
                      aria-label={`Select ${row.customer_name}`}
                    />
                  </td>
                  <td>
                    {isSelected ? (
                      <span title="Drag to change the visiting order">
                        <span aria-hidden="true" style={{ color: '#9ca3af', marginRight: 4 }}>⋮⋮</span>
                        <strong>#{stopNo}</strong>
                      </span>
                    ) : '—'}
                  </td>
                  <td><strong>#{row.rank}</strong></td>
                  <td>
                    <div>{row.customer_name}</div>
                    <div className="text-ink/70" style={{ fontSize: '0.85rem' }}>{row.customer_code || '—'}</div>
                  </td>
                  <td><PhoneLink value={row.contact_number || row.phone} /></td>
                  <td>
                    <span style={{ display: 'inline-flex', alignItems: 'flex-start', gap: 6 }}>
                      <span title={hasPin ? 'Map location available' : 'Missing coordinates'} style={{ flexShrink: 0, marginTop: 2 }}>
                        <MapPinIcon active={hasPin} />
                      </span>
                      <span>{row.address || row.territory_name || '—'}</span>
                    </span>
                  </td>
                  <td>{formatCurrency(row.outstanding_balance || 0)}</td>
                  <td title={payHint}>{formatCurrency(amountDueLabel)}</td>
                  <td>
                    <span style={{ display: 'inline-flex', flexWrap: 'wrap', gap: 4 }}>
                      <VisitReasonChips row={row} empty={null} />
                      {bookTag ? (
                        <span
                          style={CHIP_STYLE}
                          title="Customer is on another Primary’s book; temporary cover applies for this work date."
                        >
                          {bookTag}
                        </span>
                      ) : null}
                      {!visitReasonChips(row).length && !bookTag ? '—' : null}
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {paginationEligible.totalPages > 1 ? <Pagination {...paginationEligible} /> : null}
    </>
  ) : null;

  let eligibleEmpty = null;
  if (!visibleEligible.length) {
    if (query && eligibleRows.length) {
      eligibleEmpty = (
        <EmptyState
          title="No customers match your search"
          description="Try a different name, code, phone number or address."
          actionLabel="Clear search"
          onAction={() => setSearch('')}
        />
      );
    } else if (emptyBook && !sawRows.length) {
      eligibleEmpty = (
        <EmptyState
          title="No customers are currently assigned to this Collector's permanent collection portfolio."
          description={sawMeta?.emptyBookMessage
            || 'Assign this collector as Primary Collector on customer records (Field staffing), then return here. Territory zones (Territories / User setup) define geography coverage; they do not replace Primary ownership.'}
          actionLabel="Open Customer Management"
          onAction={() => navigate(`${opsBase}/customers`)}
        />
      );
    } else if (assignedRows.length || blockedRows.length) {
      eligibleEmpty = (
        <EmptyState
          title="No eligible customers left for this date"
          description="The remaining customers are already assigned or blocked. Duplicate same-day assignments are not allowed."
          actionLabel={blockedRows.length ? 'View blocked customers' : 'View already assigned'}
          onAction={() => setTab(blockedRows.length ? 'blocked' : 'assigned')}
        />
      );
    } else {
      eligibleEmpty = (
        <EmptyState
          title="No customers meet the dispatch rules for this date"
          description="Eligibility requires an overdue open invoice (due date before this work date), valid coordinates, and permanent portfolio ownership. Adjust customer records or try another work date."
          actionLabel="Open Customer Management"
          onAction={() => navigate(`${opsBase}/customers`)}
        />
      );
    }
  }

  return (
    <div className="page">
      {/* Header */}
      <section className="panel content-panel relative overflow-hidden mb-4">
        <div className="mb-2">
          <button
            className="button ghost"
            type="button"
            onClick={() => navigate(`${opsBase}/field-operations/collectors`)}
          >
            ← Back to Collector Dispatch
          </button>
        </div>
        <div className="flex flex-col md:flex-row justify-between gap-4 items-start">
          <div style={{ minWidth: 0, flex: 1 }}>
            <h3 style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, margin: 0 }}>
              {profile.name}
              <StatusBadge status={profile.status || 'Active'} />
              {isUnavailable ? <StatusBadge status="Unavailable" /> : null}
            </h3>
            <div
              style={{
                marginTop: 10,
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))',
                gap: '8px 16px',
                maxWidth: 560,
              }}
            >
              <div>
                <div className="muted" style={{ fontSize: '0.75rem' }}>Employee ID</div>
                <div style={{ fontFamily: 'monospace' }}>{profile.employeeCode || '—'}</div>
              </div>
              <div>
                <div className="muted" style={{ fontSize: '0.75rem' }}>Branch</div>
                <div>{profile.branchName || '—'}</div>
              </div>
              <div>
                <div className="muted" style={{ fontSize: '0.75rem' }}>Phone</div>
                <div>{profile.phone ? <PhoneLink value={profile.phone} /> : '—'}</div>
              </div>
              <div>
                <div className="muted" style={{ fontSize: '0.75rem' }}>Email</div>
                <div>
                  {emailHref ? <a href={emailHref} className="link">{profile.email}</a> : '—'}
                </div>
              </div>
            </div>
            <p className="muted" style={{ marginTop: 10, marginBottom: 0, display: 'flex', flexWrap: 'wrap', gap: '6px 12px', alignItems: 'center' }}>
              <span>Route status: <StatusBadge status={routeStatus} /></span>
              <span>Portfolio: <strong>{profile.accountBookSize ?? 0}</strong></span>
            </p>
            <p style={{ marginTop: 8, marginBottom: 0, display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
              <span className="muted">Zones:</span>
              {(profile.territories || []).length ? (
                (profile.territories || []).map((t) => (
                  <span
                    key={t.territory_id || t.territory_name}
                    style={{
                      ...CHIP_STYLE,
                      color: '#0f4c75',
                      borderColor: '#bfdbfe',
                      background: '#eff6ff',
                    }}
                  >
                    {t.territory_name || t.name}
                  </span>
                ))
              ) : (
                <span className="muted">
                  None assigned — assign zones in Territories (or User setup).
                </span>
              )}
            </p>
            {isUnavailable ? (
              <p className="muted" style={{ marginTop: 8, marginBottom: 0 }}>
                This collector is confirmed unavailable for {formatDisplayDate(scheduledDate)}.
                Dispatch and publishing are disabled — assign temporary cover and publish the covering collector instead.
              </p>
            ) : null}
          </div>
          <div className="flex flex-wrap gap-2 items-end" style={{ flexShrink: 0 }}>
            <label className="flex flex-col gap-1 text-sm">
              Work date
              <input
                type="date"
                className="input"
                value={scheduledDate}
                onChange={(e) => {
                  const next = e.target.value;
                  setScheduledDate(next);
                  syncDateInUrl(next);
                }}
              />
            </label>
            <button
              className="button secondary"
              type="button"
              onClick={() => {
                const today = manilaDateInputValue();
                setScheduledDate(today);
                syncDateInUrl(today);
              }}
            >
              Today
            </button>
            <button
              className="button secondary"
              type="button"
              onClick={() => navigate(`${opsBase}/field-operations/collectors/${collectorId}/history`)}
            >
              View Collector Route History
            </button>
          </div>
        </div>

        {activeCovers.length ? (
          <div
            className="panel"
            style={{
              marginTop: 12,
              padding: 12,
              border: '1px solid var(--border-color, #ddd)',
              background: 'var(--surface-muted, transparent)',
            }}
          >
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {activeCovers.map((c) => (
                <span
                  key={c.coverage_id || `${c.primary_collector_id}-${c.start_date}`}
                  style={{
                    ...CHIP_STYLE,
                    color: '#1d4ed8',
                    borderColor: '#bfdbfe',
                    background: '#eff6ff',
                    letterSpacing: '0.02em',
                  }}
                >
                  COVERING · {c.primary_collector_name || `Collector #${c.primary_collector_id}`}&apos;s book
                  {' · '}
                  {formatDisplayDate(c.start_date)} – {formatDisplayDate(c.end_date)}
                </span>
              ))}
            </div>
            <p className="muted" style={{ marginTop: 8, marginBottom: 0 }}>
              {hasPublished
                ? `${publishedRoute.length} stop${publishedRoute.length === 1 ? '' : 's'} already published for this date — covered customers are included in the list below.`
                : 'Covered customers appear in the list below — select them and publish to set this date\u2019s route.'}
            </p>
          </div>
        ) : null}
      </section>

      {/* Recommended customers: list | map */}
      <section className="panel content-panel relative overflow-hidden">
        <div className="flex flex-col md:flex-row justify-between gap-3 items-start md:items-center mb-3">
          <div>
            <h3 style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              Recommended Customers
              <InfoTip label="How customers are recommended">
                SAW only includes customers whose invoice deadline has already passed (due date before this work date; days overdue &gt; 0).
                Due-today and not-yet-due invoices are excluded.
                Ranked by outstanding balance, days overdue, and distance from the branch.
                The list covers this collector&apos;s own book plus temporary cover for this date.
                Publishing sets only this date&apos;s route — it does not change who owns a customer.
                Already assigned = on a collection visit today. Blocked = already assigned to another collector for this date.
              </InfoTip>
            </h3>
            <p className="muted" style={{ marginTop: 4, marginBottom: 0 }}>
              <strong>{eligibleRows.length}</strong> eligible
              {' · '}
              <strong>{selectedCount}</strong> selected
              {' · '}
              <strong>{formatCurrency(selectedTotal)}</strong> to collect
            </p>
          </div>
          <div className="flex flex-wrap gap-2 items-center">
            {canSelect ? (
              <>
                <button
                  className="button secondary"
                  type="button"
                  disabled={assignBusy || !eligibleRows.length}
                  onClick={selectAllEligible}
                >
                  Select all eligible
                </button>
                {selectedCount ? (
                  <button className="button ghost" type="button" disabled={assignBusy} onClick={clearSelection}>
                    Clear
                  </button>
                ) : null}
              </>
            ) : isUnavailable ? (
              <span className="muted">Collector unavailable for this date — publishing disabled.</span>
            ) : (
              <span className="muted">Route completed for this date — view published stops below.</span>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 mb-3">
          <div className="segmented-control" role="tablist" aria-label="Customer groups">
            {tabs.map((t) => (
              <button
                key={t.key}
                type="button"
                role="tab"
                aria-selected={tab === t.key}
                className={tab === t.key ? 'segment active' : 'segment'}
                onClick={() => setTab(t.key)}
              >
                {t.label} ({t.count})
              </button>
            ))}
          </div>
          {blockedRows.length > 0 ? (
            <button
              type="button"
              style={WARNING_CHIP_STYLE}
              onClick={() => setTab('blocked')}
              title="See why these customers cannot be dispatched"
            >
              ⚠ {blockedRows.length} assigned to another collector · View
            </button>
          ) : null}
          <input
            type="search"
            className="input"
            style={{ marginLeft: 'auto', minWidth: 200 }}
            placeholder="Search name, code, phone, address"
            aria-label="Search customers"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>

        {previewMeta && roadProviderNote(previewMeta.roadProvider) ? (
          <p className="muted" style={{ marginTop: 0, marginBottom: 8 }}>
            Optimized order applied. {roadProviderNote(previewMeta.roadProvider)}
            {' '}Drag selected rows to adjust.
          </p>
        ) : selectedCount > 1 && tab === 'eligible' ? (
          <p className="muted" style={{ marginTop: 0, marginBottom: 8 }}>
            Drag selected rows to change the visiting order.
          </p>
        ) : null}

        <div className="min-w-0">
          {tab === 'eligible' ? (eligibleTable || eligibleEmpty) : null}
          {tab === 'assigned' ? (
            <ExcludedTable
              rows={visibleAssigned}
              assignedIds={assignedIds}
              emptyTitle="No customers are already assigned"
              emptyDescription="Customers already on a route for this date appear here."
            />
          ) : null}
          {tab === 'blocked' ? (
            <ExcludedTable
              rows={visibleBlocked}
              assignedIds={assignedIds}
              emptyTitle="No blocked customers"
              emptyDescription="Blocked means another collector already has a same-day Collection visit for that customer. Pick Already assigned to see stops on this collector's route."
            />
          ) : null}
        </div>

        <div className="min-w-0" style={{ marginTop: 16 }}>
          {routeEstimate ? (
            <div
              id="collector-route-estimate"
              className="panel"
              style={{
                marginBottom: 12,
                padding: 12,
                border: '1px solid var(--border-color, #e2e8f0)',
                background: 'var(--surface-muted, #f8fafc)',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 8 }}>
                <strong>Route estimate</strong>
                <InfoTip label="About route estimates">
                  Values appear after Optimize. Distance and time come from the same matrix used to reorder stops
                  (OSRM when available, otherwise straight-line). Fuel is a planning estimate only — not a pump reading.
                  Hover each metric for source and how to validate it.
                </InfoTip>
              </div>
              <div className="flex flex-wrap gap-4" style={{ fontSize: '0.9rem' }}>
                <div title={routeEstimateTip('distance', routeEstimate)}>
                  <div className="muted">Distance</div>
                  <strong>
                    {routeEstimate.distanceKm != null ? `${routeEstimate.distanceKm} km` : '—'}
                  </strong>
                </div>
                <div title={routeEstimateTip('duration', routeEstimate)}>
                  <div className="muted">Drive time</div>
                  <strong>{formatMinutes(routeEstimate.durationMin)}</strong>
                </div>
                <div title={routeEstimateTip('saved', routeEstimate)}>
                  <div className="muted">Saved vs SAW order</div>
                  <strong>
                    {routeEstimate.distanceSavedKm != null || routeEstimate.timeSavedMin != null
                      ? `${routeEstimate.distanceSavedKm != null ? `${routeEstimate.distanceSavedKm} km` : '—'} · ${formatMinutes(routeEstimate.timeSavedMin)}`
                      : '—'}
                  </strong>
                </div>
                <div title={routeEstimateTip('fuel', routeEstimate)}>
                  <div className="muted">Fuel (est.)</div>
                  <strong>
                    {routeEstimate.fuelLiters != null
                      ? `${routeEstimate.fuelLiters} L · ${formatCurrency(routeEstimate.fuelCostPhp || 0)}`
                      : '—'}
                  </strong>
                </div>
              </div>
              {roadProviderNote(routeEstimate.roadProvider) ? (
                <p className="muted" style={{ marginTop: 8, marginBottom: 0, fontSize: '0.8rem' }}>
                  {roadProviderNote(routeEstimate.roadProvider)}
                </p>
              ) : null}
            </div>
          ) : selectedCount > 0 ? (
            <p className="muted" style={{ marginBottom: 12, marginTop: 0, fontSize: '0.85rem' }}>
              Click Optimize to estimate distance, drive time, savings vs SAW order, and fuel for the selected stops.
            </p>
          ) : null}

          {mapMarkers.length ? (
            <>
              <LeafletMap
                center={mapCenter}
                zoom={13}
                height={360}
                fitBounds={mapBounds}
                polylines={hasPublished ? (detail?.polylines || []) : []}
                markers={mapMarkers}
              />
              <p className="muted" style={{ marginTop: 8, marginBottom: 0, fontSize: '0.85rem' }}>
                Grey pins are eligible customers; numbered blue pins are selected stops in visiting order.
                {selectedMissingCoords > 0
                  ? ` ${selectedMissingCoords} selected stop(s) have no valid coordinates and are not shown.`
                  : ''}
              </p>
            </>
          ) : (
            <EmptyState
              title="No map locations yet"
              description="Customers need valid coordinates to appear on the map. The map never shows a default pin."
            />
          )}
        </div>
      </section>

      {/* Published route (read-only) */}
      {hasPublished ? (
        <section className="panel content-panel relative overflow-hidden">
          <div className="mb-3">
            <h3>{allCompleted ? 'Completed Route' : 'Published Route'}</h3>
            <p className="muted" style={{ marginTop: 4, marginBottom: 0 }}>
              Published collection visits for {formatDisplayDate(scheduledDate)}. Visit completion is separate from payment posting.
              {detail?.roadProvider ? ` ${roadProviderNote(detail.roadProvider) || ''}` : ''}
            </p>
          </div>
          <div className="corvex-table-wrapper">
            <table className="corvex-table">
              <thead>
                <tr>
                  <th>Stop</th>
                  <th>Customer</th>
                  <th>Book</th>
                  <th>Address</th>
                  <th>Outstanding</th>
                  <th>Visit reason</th>
                  <th>Visit Status</th>
                  <th>Visit Outcome</th>
                  <th>Scheduled Date</th>
                </tr>
              </thead>
              <tbody>
                {paginationRoute.paginatedData.map((r) => {
                  const reasonRow = {
                    visit_reasons: r.visit_reasons || r.visitReasons,
                    due_date: r.due_date || r.dueDate,
                    days_overdue: r.days_overdue ?? r.daysOverdue,
                    outstanding_balance: r.outstandingBalance ?? r.outstanding_balance,
                    ptp_remark: r.ptp_remark,
                    followup_remark: r.followup_remark,
                  };
                  return (
                  <tr key={`${r.visitId || r.customerId}-${r.stopNumber}`}>
                    <td><strong>#{r.stopNumber}</strong></td>
                    <td>{r.customerName || r.account}</td>
                    <td>
                      <StatusBadge
                        status={r.bookSource === 'coverage'
                          ? (r.accountManagerName ? `Cover: ${r.accountManagerName}` : 'Covered book')
                          : 'Own book'}
                      />
                    </td>
                    <td>{r.address || '—'}</td>
                    <td>{r.outstandingBalance != null ? formatCurrency(r.outstandingBalance) : '—'}</td>
                    <td><VisitReasonChips row={reasonRow} /></td>
                    <td><StatusBadge status={r.status} /></td>
                    <td>{r.visitOutcome || r.visit_outcome || '—'}</td>
                    <td>{formatDisplayDate(r.scheduledDate || scheduledDate)}</td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {paginationRoute.totalPages > 1 ? <Pagination {...paginationRoute} /> : null}
        </section>
      ) : null}

      {/* Sticky action bar */}
      {canSelect ? (
        <div
          className="panel"
          style={{
            position: 'sticky',
            bottom: 0,
            zIndex: 30,
            marginTop: 16,
            padding: '12px 16px',
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            boxShadow: '0 -4px 16px rgba(11, 33, 51, 0.12)',
          }}
        >
          <div>
            <strong>{selectedCount}</strong> stop{selectedCount === 1 ? '' : 's'}
            {' · '}
            <strong>{formatCurrency(selectedTotal)}</strong>
          </div>
          <div className="flex flex-wrap gap-2 items-center">
            <span title={optimizeDisabledReason || 'Reorder selected stops by travel distance'}>
              <button
                className="button secondary"
                type="button"
                disabled={assignBusy || !selectedCount}
                onClick={() => runPreview()}
              >
                Optimize
              </button>
            </span>
            <span title={publishDisabledReason || `Publish ${selectedCount} stop${selectedCount === 1 ? '' : 's'} for ${formatDisplayDate(scheduledDate)}`}>
              <button
                className="button"
                type="button"
                disabled={assignBusy || !selectedCount}
                onClick={() => publishRoute()}
              >
                Confirm &amp; Publish
              </button>
            </span>
          </div>
        </div>
      ) : null}
    </div>
  );
}
