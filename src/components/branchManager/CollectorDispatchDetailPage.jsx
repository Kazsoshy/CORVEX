import { useEffect, useMemo, useRef, useState } from 'react';
import { EmptyState } from '../shared/EmptyState';
import { LoadingState } from '../shared/LoadingState';
import { InfoTip } from '../shared/InfoTip.jsx';
import { ConfirmModal } from '../shared/ConfirmModal';
import { Pagination } from '../shared/Pagination';
import { usePagination } from '../../hooks/usePagination';
import { StatusBadge } from '../StatusBadge';
import LeafletMap from '../common/LeafletMap';
import { RouteMapLegend } from '../shared/RouteMapLegend';
import {
  resolveRouteMapPinKind,
  routeMapPinColor,
  routeMapCompletionSummary,
} from '../../utils/routeMapPins.js';
import { formatCurrency, formatDisplayDate, formatDisplayDateTime, formatPhone } from '../../utils/formatters.js';
import {
  getBranchCollectorDetail,
  getBranchStaff,
  fetchCollectorSawPriority,
  previewCollectorCollectionRoute,
  assignCollectorCollectionRoute,
  unpublishCollectorCollectionRoute,
  rebookCollectorIncompleteCollection,
  acknowledgeCollectionFollowUp,
  resolveCollectionFollowUp,
} from '../../api/branchManagerService.js';

function followUpReasonLabel(reason) {
  const key = String(reason || '').toLowerCase();
  if (key === 'ptp') return 'Promise to Pay';
  if (key === 'retry') return 'Retry (Not Available)';
  if (key === 'bm_review') return 'Needs BM decision';
  if (key === 'dispute_hold') return 'Dispute hold';
  return reason || '—';
}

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
  if (row.assignment_block === 'open_pending_earlier') {
    const when = row.earlier_scheduled_date
      ? formatDisplayDate(row.earlier_scheduled_date)
      : 'an earlier date';
    const who = row.assigned_collector_name ? ` (${row.assigned_collector_name})` : '';
    return `Open Pending on ${when}${who} — clear or rebook before scheduling again`;
  }
  if (row.assignment_block === 'completed_on_primary') {
    return `Already completed on ${row.assigned_collector_name || 'primary collector'}'s route for this date`;
  }
  if (row.assignment_block === 'covered_by_other') {
    return `Covered by ${row.assigned_collector_name || 'another collector'} on this date`;
  }
  if (row.assignment_block === 'assigned_to_other_collector') {
    return `On ${row.assigned_collector_name || 'another collector'}'s published route`;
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
  if (provider === 'osrm-route-only') {
    return 'Route line uses road-network geometry. Order estimates may use a planning fallback matrix.';
  }
  if (provider === 'manual-order') {
    return 'Visit order is your manual sequence. Drive times use the road matrix when available.';
  }
  if (provider === 'manual-order-haversine') {
    return 'Visit order is manual. Road geometry unavailable — estimates use straight-line planning only (no map route line).';
  }
  if (provider === 'haversine-fallback') {
    return 'Road routing unavailable — visiting order uses straight-line distances (no map route line).';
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
  const stopCount = stops.length;
  const serviceTimeMin = stopCount * 15;
  const fuelLiters = Math.round(distance * 0.1 * 10) / 10;
  return {
    roadProvider: 'haversine-fallback',
    geometryAvailable: false,
    distanceKm: distance,
    durationMin,
    driveTimeMin: durationMin,
    serviceTimeMin,
    serviceMinPerStop: 15,
    totalDispatchMin: Math.round((durationMin + serviceTimeMin) * 10) / 10,
    distanceSavedKm: null,
    timeSavedMin: null,
    fuelLiters,
    fuelCostPhp: Math.round(fuelLiters * 70),
    fuelLitersPerKm: 0.1,
    fuelPhpPerLiter: 70,
  };
}

/** Nudge markers that share nearly the same coordinates so stop numbers stay readable. */
function offsetClosePositions(items, { meters = 18 } = {}) {
  const buckets = new Map();
  items.forEach((item, index) => {
    const key = `${Number(item.position[0]).toFixed(5)},${Number(item.position[1]).toFixed(5)}`;
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(index);
  });
  const next = items.map((item) => ({ ...item, position: [...item.position] }));
  buckets.forEach((indexes) => {
    if (indexes.length < 2) return;
    indexes.forEach((idx, i) => {
      const angle = (2 * Math.PI * i) / indexes.length;
      const dLat = (meters / 111320) * Math.cos(angle);
      const dLng = (meters / (111320 * Math.cos((next[idx].position[0] * Math.PI) / 180))) * Math.sin(angle);
      next[idx].position = [
        next[idx].position[0] + dLat,
        next[idx].position[1] + dLng,
      ];
    });
  });
  return next;
}

/** Hover copy for route estimate metrics — source + how to validate. */
function routeEstimateTip(key, estimate) {
  const provider = estimate?.roadProvider || 'unknown';
  const providerLabel = provider === 'osrm' || provider === 'osrm-route-only'
    ? 'OSRM road network'
    : provider === 'haversine-fallback' || provider === 'manual-order-haversine'
      ? 'straight-line (Haversine) planning fallback — map route line is hidden until road geometry is available'
      : 'priority / manual order';
  if (key === 'distance') {
    return `Source: road-network (or matrix) distance for the current visit order via ${providerLabel}.`;
  }
  if (key === 'duration' || key === 'drive') {
    return `Drive time only (door-to-door travel) from ${providerLabel}. Does not include time spent with the customer.`;
  }
  if (key === 'service') {
    const per = estimate?.serviceMinPerStop ?? 15;
    return `Planning dwell: ${per} min × number of stops. Not measured from the field.`;
  }
  if (key === 'total') {
    return 'Total dispatch ≈ drive time + customer service time. Use for day-capacity planning.';
  }
  if (key === 'saved') {
    return 'SAW priority-order path totals minus the current optimized/manual path on the same matrix.';
  }
  if (key === 'fuel') {
    const lpk = estimate?.fuelLitersPerKm ?? 0.1;
    const php = estimate?.fuelPhpPerLiter ?? 70;
    return `Planning estimate: route km × ${lpk} L/km × ₱${php}/L (not pump receipts).`;
  }
  return '';
}

function buildMarkersFromRows(rows, {
  idKey = 'customer_id',
  labelKey = 'route_sequence',
  nameKey = 'customer_name',
  statusKey = 'status',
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
      const outcome = row.visitOutcome || row.visit_outcome || null;
      const remarks = row.visitRemarks || row.visit_remarks || row.ptp_remark || null;
      const pinKind = resolveRouteMapPinKind({
        status,
        visitOutcome: outcome,
        visitRemarks: remarks,
        earlySettlement: Boolean(row.earlySettlement || row.early_settlement),
      });
      const summary = routeMapCompletionSummary({
        status,
        visitOutcome: outcome,
        visitRemarks: remarks,
        earlySettlement: Boolean(row.earlySettlement || row.early_settlement),
        payType: row.payType || row.pay_type,
        isSpotCash: Boolean(
          row.isSpotCash
          || row.is_spot_cash
          || row.salesInvoiceId
          || row.sales_invoice_id
        ),
        outstandingBalance: row.outstandingBalance ?? row.outstanding_balance,
      });
      const statusLabel = summary || status;
      return {
        id: `m-${row[idKey] || row.visitId || row.visit_id || index}`,
        position,
        label: String(stopLabel),
        color: routeMapPinColor(pinKind),
        popup: `#${stopLabel} ${name}${statusLabel ? ` (${statusLabel})` : ''}`,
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
  const searchParams = typeof window !== 'undefined'
    ? new URLSearchParams(window.location.search)
    : null;
  const searchDate = searchParams?.get('date') || null;
  const searchTab = searchParams?.get('tab') || null;
  const initialTab = ['eligible', 'assigned', 'blocked', 'needs_decision', 'waiting_follow_up'].includes(searchTab)
    ? searchTab
    : 'eligible';
  const [scheduledDate, setScheduledDate] = useState(searchDate || manilaDateInputValue());
  const [detail, setDetail] = useState(null);
  const [sawRows, setSawRows] = useState([]);
  const [sawMeta, setSawMeta] = useState(null);
  const [assignedIds, setAssignedIds] = useState(() => new Set());
  // Ordered array of customer ids (as strings): order = visiting order.
  const [selectedOrder, setSelectedOrder] = useState([]);
  const [previewMeta, setPreviewMeta] = useState(null);
  const [focusedCustomerId, setFocusedCustomerId] = useState(null);
  const [routeGeometryBusy, setRouteGeometryBusy] = useState(false);
  const [assignBusy, setAssignBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [tab, setTab] = useState(initialTab);
  const [bookSourceFilter, setBookSourceFilter] = useState('all'); // all | own | covering
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState({ key: 'rank', dir: 'asc' });
  const [unpublishIds, setUnpublishIds] = useState([]);
  const [closeoutContinued, setCloseoutContinued] = useState(false);
  const [ptpReviewed, setPtpReviewed] = useState(false);
  const [actionConfirm, setActionConfirm] = useState(null);
  const [followUpAction, setFollowUpAction] = useState(null);
  const [followUpNote, setFollowUpNote] = useState('');
  const [followUpRetryDate, setFollowUpRetryDate] = useState('');
  const [followUpReassignCollectorId, setFollowUpReassignCollectorId] = useState('');
  const [followUpBusyId, setFollowUpBusyId] = useState(null);
  const [photoPreview, setPhotoPreview] = useState(null);
  const [branchCollectors, setBranchCollectors] = useState([]);
  const dragIdRef = useRef(null);
  const suppressAutoPreviewRef = useRef(false);
  const previewRequestIdRef = useRef(0);
  const [dragOverId, setDragOverId] = useState(null);
  const CAPACITY_SOFT_LIMIT = 12;

  function syncDateInUrl(nextDate, nextTab = tab) {
    const params = new URLSearchParams();
    params.set('date', nextDate);
    if (nextTab && nextTab !== 'eligible') params.set('tab', nextTab);
    navigate(`${opsBase}/field-operations/collectors/${collectorId}?${params.toString()}`);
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
    setFocusedCustomerId(null);
    setCloseoutContinued(false);
    setPtpReviewed(false);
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

  useEffect(() => {
    let cancelled = false;
    async function loadStaff() {
      const res = await getBranchStaff();
      if (cancelled || !res.success) return;
      const collectors = Array.isArray(res.data?.collectors) ? res.data.collectors : [];
      setBranchCollectors(collectors.map((c) => ({
        id: c.id ?? c.user_id,
        name: c.name || c.full_name || [c.first_name, c.last_name].filter(Boolean).join(' ') || c.email || `Collector #${c.id}`,
      })).filter((c) => c.id != null));
    }
    loadStaff();
    return () => { cancelled = true; };
  }, []);

  const profile = detail?.profile;
  const publishedRoute = useMemo(
    () => detail?.publishedRoute || detail?.route || [],
    [detail]
  );
  const routeStatus = normalizeRouteStatus(profile?.todayRouteStatus || 'No Route');

  function isDispatchEligibleForWorkDate(row) {
    const days = Number(row.days_overdue ?? row.daysOverdue);
    if (Number.isFinite(days) && days < 0) return false;
    const due = String(row.due_date || '').slice(0, 10);
    const asOf = String(scheduledDate || '').slice(0, 10);
    if (due && asOf) return due <= asOf;
    return Number.isFinite(days) && days >= 0;
  }

  const eligibleRows = useMemo(
    () => sawRows.filter((row) => (
      !row.assignment_block
      && !assignedIds.has(String(row.customer_id))
      && isDispatchEligibleForWorkDate(row)
    )),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sawRows, assignedIds, scheduledDate]
  );
  const ownEligibleRows = useMemo(
    () => eligibleRows.filter((row) => row.source !== 'covering' && row.book_status !== 'coverage'),
    [eligibleRows]
  );
  const coveringEligibleRows = useMemo(
    () => eligibleRows.filter((row) => row.source === 'covering' || row.book_status === 'coverage'),
    [eligibleRows]
  );
  const filteredEligibleRows = useMemo(() => {
    if (bookSourceFilter === 'own') return ownEligibleRows;
    if (bookSourceFilter === 'covering') return coveringEligibleRows;
    return eligibleRows;
  }, [bookSourceFilter, eligibleRows, ownEligibleRows, coveringEligibleRows]);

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
  const openEarlierRows = useMemo(
    () => sawRows.filter((row) => row.assignment_block === 'open_pending_earlier'),
    [sawRows]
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
  const hasPublished = publishedRoute.length > 0;

  const query = search.trim().toLowerCase();
  function matchesSearch(row) {
    if (!query) return true;
    return [row.customer_name, row.customer_code, row.phone, row.contact_number, row.address, row.territory_name]
      .some((value) => String(value || '').toLowerCase().includes(query));
  }

  const visibleEligible = useMemo(() => {
    const filtered = filteredEligibleRows.filter(matchesSearch);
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
  }, [filteredEligibleRows, query, sort, selectedOrder]);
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
    resetKey: `${query}|${sort.key}|${sort.dir}|${bookSourceFilter}`,
  });
  const paginationRoute = usePagination(publishedRoute);

  function focusCustomerOnMap(customerId) {
    const id = String(customerId);
    setFocusedCustomerId(id);
    setTab('eligible');
    const idx = visibleEligible.findIndex((row) => String(row.customer_id) === id);
    if (idx >= 0) {
      const pageSize = paginationEligible.pageSize || 10;
      paginationEligible.goToPage(Math.floor(idx / pageSize) + 1);
    }
    window.setTimeout(() => {
      document.querySelector(`[data-dispatch-customer="${id}"]`)?.scrollIntoView({
        behavior: 'smooth',
        block: 'nearest',
      });
    }, 80);
  }

  /* ---------- map ---------- */
  const publishedMarkers = useMemo(
    () => buildMarkersFromRows(publishedRoute, {
      idKey: 'customerId',
      labelKey: 'stopNumber',
      nameKey: 'customerName',
    }).map((m, i) => ({ ...m, id: `p-${m.id ?? i}` })),
    [publishedRoute]
  );

  const mapMarkers = useMemo(() => {
    const markers = [];
    const depot = previewMeta?.depot || previewMeta?.stats?.depot || null;
    const depotPos = depot ? validLatLng(depot.lat, depot.lon) : null;
    if (depotPos) {
      markers.push({
        id: 'depot-start',
        position: depotPos,
        label: '●',
        color: '#0f766e',
        popup: 'Configured start (branch / depot)',
        iconSize: 22,
      });
    }

    if (!selectedOrder.length) {
      publishedMarkers.forEach((m) => markers.push(m));
    }

    const unselected = [];
    eligibleRows.forEach((row) => {
      const id = String(row.customer_id);
      if (selectedSet.has(id)) return;
      const position = validLatLng(
        row.latitude ?? row.lat ?? row.customer_latitude,
        row.longitude ?? row.lng ?? row.customer_longitude
      );
      if (!position) return;
      unselected.push({
        id: `e-${id}`,
        customerId: id,
        position,
        label: '',
        color: '#9ca3af',
        popup: `${row.customer_name} · ${formatCurrency(row.outstanding_balance || 0)}`,
        onClick: () => focusCustomerOnMap(id),
      });
    });

    const selected = [];
    selectedOrder.forEach((id, index) => {
      const row = rowById.get(id);
      if (!row) return;
      const position = validLatLng(
        row.latitude ?? row.lat ?? row.customer_latitude,
        row.longitude ?? row.lng ?? row.customer_longitude
      );
      if (!position) return;
      const focused = focusedCustomerId === id;
      const isCover = row.source === 'covering' || row.book_status === 'coverage';
      selected.push({
        id: `s-${id}`,
        customerId: id,
        position,
        label: String(index + 1),
        color: focused ? '#b45309' : (isCover ? '#7c3aed' : '#1d4ed8'),
        selected: focused || isCover,
        iconSize: focused ? 34 : 28,
        popup: `#${index + 1} ${row.customer_name}`
          + (isCover ? ` · Covering ${row.covering_for || row.account_manager_name || 'primary'}` : ' · Own book')
          + ` · Visit order (SAW #${row.rank ?? '—'}) · ${formatCurrency(row.outstanding_balance || 0)}`,
        onClick: () => focusCustomerOnMap(id),
      });
    });

    return [
      ...markers,
      ...offsetClosePositions(unselected),
      ...offsetClosePositions(selected, { meters: 22 }),
    ];
  }, [
    previewMeta,
    publishedMarkers,
    selectedOrder,
    eligibleRows,
    selectedSet,
    rowById,
    focusedCustomerId,
  ]);

  const publishedPolylines = useMemo(() => {
    const lines = Array.isArray(detail?.polylines) ? detail.polylines : [];
    // Road geometry only — never draw straight stop-to-stop connectors on this map.
    return lines.filter((line) => (
      Array.isArray(line?.positions)
      && line.positions.length >= 2
      && line.id !== 'published-stop-connectors'
    ));
  }, [detail]);

  const publishedCustomerIdsKey = useMemo(
    () => publishedRoute
      .map((row) => Number(row.customerId ?? row.customer_id))
      .filter((id) => Number.isFinite(id) && id > 0)
      .join(','),
    [publishedRoute]
  );

  // If detail arrived without OSRM geometry, fetch the same road polyline used by Optimize/preview.
  useEffect(() => {
    if (!collectorId || !publishedCustomerIdsKey) return undefined;
    if (selectedOrder.length) return undefined;
    const existing = Array.isArray(detail?.polylines)
      ? detail.polylines.find((line) => Array.isArray(line?.positions) && line.positions.length > publishedRoute.length + 2)
      : null;
    if (existing) return undefined;
    if (detail?.roadProvider === 'osrm' || detail?.roadProvider === 'osrm-legs' || detail?.roadProvider === 'osrm-route-only') {
      const hasLine = Array.isArray(detail?.polylines)
        && detail.polylines.some((line) => Array.isArray(line?.positions) && line.positions.length >= 2);
      if (hasLine) return undefined;
    }

    let cancelled = false;
    const timer = window.setTimeout(async () => {
      const customerIds = publishedCustomerIdsKey.split(',').map(Number).filter(Boolean);
      if (!customerIds.length) return;
      setRouteGeometryBusy(true);
      const res = await previewCollectorCollectionRoute(collectorId, {
        scheduled_date: scheduledDate,
        customer_ids: customerIds,
        preserve_order: true,
      });
      if (cancelled) return;
      setRouteGeometryBusy(false);
      const positions = res.meta?.routePolyline || res.meta?.stats?.routePolyline || null;
      if (!res.success || !Array.isArray(positions) || positions.length < 2) return;
      setDetail((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          polylines: [{
            id: 'published-road-route',
            positions,
            color: '#1d4ed8',
            weight: 5,
            opacity: 0.9,
          }],
          roadProvider: res.meta?.roadProvider || 'osrm',
        };
      });
    }, 120);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [collectorId, scheduledDate, publishedCustomerIdsKey, selectedOrder.length]);

  const previewPolyline = useMemo(() => {
    const positions = previewMeta?.routePolyline || previewMeta?.stats?.routePolyline || null;
    if (!Array.isArray(positions) || positions.length < 2) return null;
    return {
      id: 'preview-road-route',
      positions,
      color: '#1d4ed8',
      weight: 5,
      opacity: 0.9,
    };
  }, [previewMeta]);

  const mapPolylines = useMemo(() => {
    // Live preview wins; otherwise keep the published road line visible.
    if (previewPolyline) return [previewPolyline];
    if (publishedPolylines.length) return publishedPolylines;
    return [];
  }, [previewPolyline, publishedPolylines]);

  const mapBounds = useMemo(() => {
    const pts = mapMarkers.map((m) => m.position);
    mapPolylines.forEach((line) => {
      (line.positions || []).forEach((p) => {
        if (Array.isArray(p) && p.length >= 2) pts.push([p[0], p[1]]);
      });
    });
    return pts;
  }, [mapMarkers, mapPolylines]);
  const mapCenter = mapMarkers[0]?.position || null;
  const selectedMissingCoords = selectedRows.filter((row) => !validLatLng(
    row.latitude ?? row.lat ?? row.customer_latitude,
    row.longitude ?? row.lng ?? row.customer_longitude
  )).length;
  const geometryAvailable = Boolean(
    previewMeta?.geometryAvailable
    ?? previewMeta?.stats?.geometryAvailable
    ?? previewMeta?.routeEstimate?.geometryAvailable
  );

  /* ---------- selection / ordering ---------- */
  function toggleSelected(customerId) {
    const id = String(customerId);
    setSelectedOrder((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
    setFocusedCustomerId((prev) => (prev === id ? null : prev));
  }

  function selectAllEligible() {
    setSelectedOrder(eligibleRows.map((row) => String(row.customer_id)));
  }

  function clearSelection() {
    setSelectedOrder([]);
    setFocusedCustomerId(null);
    setPreviewMeta(null);
  }

  function toggleAllVisible() {
    const visibleIds = visibleEligible.map((row) => String(row.customer_id));
    const allSelected = visibleIds.length > 0 && visibleIds.every((id) => selectedSet.has(id));
    setSelectedOrder((prev) => {
      if (allSelected) return prev.filter((id) => !visibleIds.includes(id));
      return [...prev, ...visibleIds.filter((id) => !prev.includes(id))];
    });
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
  }

  function applyPreviewMeta(meta, orderedRows, customerIds) {
    const ordered = (orderedRows || []).length
      ? orderedRows
      : customerIds.map((id) => rowById.get(String(id))).filter(Boolean);
    let estimate = meta.routeEstimate || meta.stats?.routeEstimate || null;
    if (!estimate?.distanceKm && !estimate?.durationMin) {
      const depotLat = ordered[0]?.branch_lat
        ?? ordered[0]?.branchLat
        ?? detail?.profile?.branchLatitude
        ?? meta.depot?.lat
        ?? meta.stats?.depot?.lat;
      const depotLon = ordered[0]?.branch_lon
        ?? ordered[0]?.branchLon
        ?? detail?.profile?.branchLongitude
        ?? meta.depot?.lon
        ?? meta.stats?.depot?.lon;
      estimate = buildClientRouteEstimate(ordered, depotLat, depotLon) || estimate;
    }
    // Fill planning dwell fields if an older API payload omitted them.
    if (estimate && estimate.serviceTimeMin == null && ordered.length) {
      const serviceTimeMin = ordered.length * (estimate.serviceMinPerStop || 15);
      const drive = estimate.driveTimeMin ?? estimate.durationMin;
      estimate = {
        ...estimate,
        serviceTimeMin,
        serviceMinPerStop: estimate.serviceMinPerStop || 15,
        driveTimeMin: drive,
        totalDispatchMin: Number.isFinite(Number(drive))
          ? Math.round((Number(drive) + serviceTimeMin) * 10) / 10
          : estimate.totalDispatchMin,
      };
    }
    const routePolyline = meta.routePolyline || meta.stats?.routePolyline || null;
    const hasPolyline = Array.isArray(routePolyline) && routePolyline.length >= 2;
    setPreviewMeta((prev) => {
      const keptPolyline = hasPolyline
        ? routePolyline
        : (Array.isArray(prev?.routePolyline) && prev.routePolyline.length >= 2
          ? prev.routePolyline
          : null);
      const geometryAvailable = Boolean(keptPolyline)
        || Boolean(
          meta.geometryAvailable
          ?? meta.stats?.geometryAvailable
          ?? estimate?.geometryAvailable
        );
      return {
        ...meta,
        routeEstimate: estimate
          ? { ...estimate, geometryAvailable }
          : null,
        routePolyline: keptPolyline,
        geometryAvailable,
        depot: meta.depot || meta.stats?.depot || null,
        roadProvider: estimate?.roadProvider
          || meta.roadProvider
          || meta.stats?.roadProvider
          || prev?.roadProvider
          || null,
      };
    });
  }

  // Keep road geometry + estimates in sync with the current visit order (drag / select).
  useEffect(() => {
    if (suppressAutoPreviewRef.current) return undefined;
    if (!collectorId || selectedOrder.length < 1) {
      if (!selectedOrder.length) setPreviewMeta(null);
      return undefined;
    }
    const timer = window.setTimeout(async () => {
      const requestId = ++previewRequestIdRef.current;
      setRouteGeometryBusy(true);
      const res = await previewCollectorCollectionRoute(collectorId, {
        scheduled_date: scheduledDate,
        customer_ids: selectedOrder.map(Number),
        preserve_order: true,
      });
      if (requestId !== previewRequestIdRef.current) return;
      setRouteGeometryBusy(false);
      if (!res.success) {
        // Keep any previous preview / published line — do not blank the map on a transient OSRM miss.
        setPreviewMeta((prev) => (prev ? {
          ...prev,
          geometryAvailable: Boolean(prev.routePolyline?.length >= 2),
          routeEstimate: prev.routeEstimate
            ? {
              ...prev.routeEstimate,
              geometryAvailable: Boolean(prev.routePolyline?.length >= 2),
            }
            : null,
        } : null));
        return;
      }
      applyPreviewMeta(res.meta || {}, res.data || [], selectedOrder.map(Number));
    }, 420);
    return () => {
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [collectorId, scheduledDate, selectedOrder.join(',')]);

  /* ---------- preview / publish (ConfirmModal gates mutating actions) ---------- */
  function closeActionConfirm() {
    if (assignBusy) return;
    setActionConfirm(null);
  }

  function requestActionConfirm(next) {
    setActionConfirm({
      confirmTone: 'primary',
      confirmLabel: 'Confirm',
      cancelLabel: 'Cancel',
      details: [],
      ...next,
    });
  }

  async function executeOptimize(ids) {
    const customerIds = (ids || selectedOrder).map(Number);
    if (!customerIds.length) {
      showToast?.('Select customers to preview a route.', 'error');
      return;
    }
    setAssignBusy(true);
    suppressAutoPreviewRef.current = true;
    previewRequestIdRef.current += 1;
    const res = await previewCollectorCollectionRoute(collectorId, {
      scheduled_date: scheduledDate,
      customer_ids: customerIds,
      preserve_order: false,
    });
    setAssignBusy(false);
    setActionConfirm(null);
    if (res.success) {
      const optimized = (res.data || []).map((row) => String(row.customer_id));
      if (optimized.length) {
        const known = new Set(optimized);
        setSelectedOrder([
          ...optimized,
          ...(ids || selectedOrder).filter((id) => !known.has(String(id))).map(String),
        ]);
        setSort({ key: 'order', dir: 'asc' });
      }
      applyPreviewMeta(res.meta || {}, res.data || [], customerIds);
      showToast?.('Route preview ready for review.', 'success');
      setTimeout(() => {
        document.getElementById('collector-route-estimate')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }, 80);
    } else {
      showToast?.(res.message || 'Could not preview route.', 'error');
    }
    window.setTimeout(() => {
      suppressAutoPreviewRef.current = false;
    }, 500);
  }

  function runPreview(ids) {
    const customerIds = (ids || selectedOrder).map(Number);
    if (!customerIds.length) {
      showToast?.('Select customers to preview a route.', 'error');
      return;
    }
    requestActionConfirm({
      kind: 'optimize',
      title: 'Optimize visit order?',
      description: 'This reorders selected stops for a road/zone-aware preview only. Nothing is published until you Confirm & Publish.',
      details: [
        { label: 'Work date', value: formatDisplayDate(scheduledDate) },
        { label: 'Stops', value: String(customerIds.length) },
        { label: 'To collect', value: formatCurrency(selectedTotal) },
      ],
      confirmLabel: 'Optimize preview',
      confirmTone: 'secondary',
      payload: { ids: customerIds },
    });
  }

  async function executePublish(customerIds) {
    setCloseoutContinued(true);
    setPtpReviewed(true);
    setAssignBusy(true);
    const res = await assignCollectorCollectionRoute(collectorId, {
      scheduled_date: scheduledDate,
      customer_ids: customerIds,
    });
    setAssignBusy(false);
    setActionConfirm(null);
    if (res.success) {
      showToast?.(res.message || 'Route published.', 'success');
      setSelectedOrder([]);
      setPreviewMeta(null);
      setUnpublishIds([]);
      await reload(scheduledDate);
    } else {
      showToast?.(res.message || 'Could not publish route.', 'error');
      if (res.data?.skipped?.length) {
        await reload(scheduledDate);
      }
    }
  }

  function publishRoute(ids) {
    const customerIds = (ids || selectedOrder).map(Number);
    if (!customerIds.length) {
      showToast?.('Select customers before publishing.', 'error');
      return;
    }
    const incomplete = sawMeta?.incompletePending || [];
    const incompleteCount = incomplete.reduce((n, d) => n + Number(d.count || 0), 0);
    const ptpPending = (eligibleRows || []).filter((row) => (
      (row.has_promise_to_pay || row.has_follow_up)
      && !selectedOrder.includes(String(row.customer_id))
    ));
    const warnings = [];
    if (incompleteCount > 0 && !closeoutContinued) {
      warnings.push(
        `${incompleteCount} earlier Pending stop(s) remain — they do not auto-move. Prefer Rebook first, or continue to publish only customers that are not still open earlier.`
      );
    }
    if (ptpPending.length && !ptpReviewed) {
      warnings.push(
        `${ptpPending.length} eligible Promise to Pay / Follow-up account(s) are not selected.`
      );
    }
    if (customerIds.length > CAPACITY_SOFT_LIMIT) {
      warnings.push(
        `Selected ${customerIds.length} stops (soft capacity guide is ${CAPACITY_SOFT_LIMIT}).`
      );
    }
    requestActionConfirm({
      kind: 'publish',
      title: 'Confirm & Publish route?',
      description: warnings.length
        ? `Publishing assigns this work date’s Collection route to the collector. ${warnings.join(' ')}`
        : 'Publishing assigns this work date’s Collection route. The collector will see these stops on Today’s Route. Ownership of customers does not change.',
      details: [
        { label: 'Work date', value: formatDisplayDate(scheduledDate) },
        { label: 'Stops to publish', value: String(customerIds.length) },
        { label: 'To collect', value: formatCurrency(selectedTotal) },
        ...(warnings.length
          ? [{ label: 'Notes', value: warnings.join(' · '), fullWidth: true }]
          : []),
      ],
      confirmLabel: 'Confirm & Publish',
      payload: { customerIds },
    });
  }

  async function executeUnpublish(ids) {
    setAssignBusy(true);
    const res = await unpublishCollectorCollectionRoute(collectorId, {
      scheduled_date: scheduledDate,
      customer_ids: ids,
    });
    setAssignBusy(false);
    setActionConfirm(null);
    if (res.success) {
      showToast?.(res.message || 'Pending stops removed.', 'success');
      setUnpublishIds([]);
      await reload(scheduledDate);
    } else {
      showToast?.(res.message || 'Could not remove pending stops.', 'error');
    }
  }

  function unpublishPendingStops(customerIds) {
    const ids = (customerIds || []).map(Number).filter((n) => Number.isFinite(n) && n > 0);
    if (!ids.length) {
      showToast?.('Select pending stops to remove.', 'error');
      return;
    }
    requestActionConfirm({
      kind: 'unpublish',
      title: 'Remove pending stops?',
      description: 'Completed visits and Spot Cash pickups are never removed. The collector will no longer see these Pending stops for this date.',
      details: [
        { label: 'Work date', value: formatDisplayDate(scheduledDate) },
        { label: 'Pending stops', value: String(ids.length) },
      ],
      confirmLabel: 'Remove pending',
      confirmTone: 'danger',
      payload: { ids },
    });
  }

  async function acknowledgeFollowUpRow(row) {
    const reportId = Number(row?.report_id);
    if (!reportId || followUpBusyId) return null;
    if (row.acknowledged_at) return row;
    setFollowUpBusyId(reportId);
    const res = await acknowledgeCollectionFollowUp(reportId);
    setFollowUpBusyId(null);
    if (!res.success) {
      showToast?.(res.message || 'Could not acknowledge follow-up.', 'error');
      return null;
    }
    await reload(scheduledDate);
    return { ...row, acknowledged_at: res.data?.acknowledgedAt || new Date().toISOString() };
  }

  async function openFollowUpDecision(row, action) {
    const acked = await acknowledgeFollowUpRow(row);
    if (!acked && !row.acknowledged_at) return;
    setFollowUpAction({ ...(acked || row), action });
    setFollowUpNote('');
    setFollowUpRetryDate(action === 'retry_date' ? scheduledDate : '');
    setFollowUpReassignCollectorId('');
  }

  async function submitFollowUpDecision() {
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
    setFollowUpBusyId(reportId);
    const res = await resolveCollectionFollowUp(reportId, {
      action,
      note: followUpNote.trim(),
      retry_date: action === 'retry_date' ? followUpRetryDate : undefined,
      reassign_collector_id: action === 'reassign_note' ? Number(followUpReassignCollectorId) : undefined,
    });
    setFollowUpBusyId(null);
    if (!res.success) {
      showToast?.(res.message || 'Could not save follow-up decision.', 'error');
      return;
    }
    showToast?.(res.message || 'Follow-up decision saved.', 'success');
    setFollowUpAction(null);
    setFollowUpNote('');
    setFollowUpRetryDate('');
    setFollowUpReassignCollectorId('');
    await reload(scheduledDate);
  }

  async function executeRebook(fromDates) {
    setAssignBusy(true);
    const res = await rebookCollectorIncompleteCollection(collectorId, {
      target_date: scheduledDate,
      scheduled_date: scheduledDate,
      from_dates: fromDates,
    });
    setAssignBusy(false);
    setActionConfirm(null);
    if (!res.success) {
      showToast?.(res.message || 'Could not rebook incomplete visits.', 'error');
      return;
    }
    showToast?.(res.message || 'Earlier pending cleared.', 'success');
    await reload(scheduledDate);
    const candidates = (res.data?.candidateCustomerIds || []).map(String);
    if (candidates.length) {
      setSelectedOrder(candidates);
      setSort({ key: 'order', dir: 'asc' });
      setTab('eligible');
    }
    setCloseoutContinued(true);
  }

  function rebookIncompleteOntoDate(fromDates = null) {
    const incomplete = sawMeta?.incompletePending || [];
    const count = incomplete.reduce((n, d) => n + Number(d.count || 0), 0);
    if (!count) {
      showToast?.('No earlier pending stops to rebook.', 'error');
      return;
    }
    const handoffCount = incomplete
      .filter((row) => row.handoff_from_cover)
      .reduce((n, d) => n + Number(d.count || 0), 0);
    requestActionConfirm({
      kind: 'rebook',
      title: 'Rebook incomplete stops?',
      description: 'Clears earlier open Pending visits (Completed / Spot Cash are never touched), then selects eligible candidates for this work date. You still Confirm & Publish. Ownership stays with the Primary.',
      details: [
        { label: 'Target date', value: formatDisplayDate(scheduledDate) },
        { label: 'Pending to clear', value: String(count) },
        ...(fromDates?.length
          ? [{ label: 'From dates', value: fromDates.map(formatDisplayDate).join(', '), fullWidth: true }]
          : []),
        ...(handoffCount
          ? [{ label: 'From expired cover', value: String(handoffCount), fullWidth: true }]
          : []),
      ],
      confirmLabel: 'Clear & prepare for publish',
      confirmTone: 'danger',
      payload: { fromDates },
    });
  }

  async function executeClearPendingDate(date) {
    setAssignBusy(true);
    const res = await unpublishCollectorCollectionRoute(collectorId, {
      scheduled_date: date,
    });
    setAssignBusy(false);
    setActionConfirm(null);
    if (res.success) {
      showToast?.(res.message || 'Pending stops cleared.', 'success');
      await reload(scheduledDate);
    } else {
      showToast?.(res.message || 'Could not clear pending stops.', 'error');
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
  const allCompleted = hasPublished && publishedRoute.every((r) => r.status === 'Completed');
  const isUnavailable = Boolean(profile.unavailable);
  const canSelect = !allCompleted && !isUnavailable;
  const selectedCount = selectedOrder.length;
  const activeCovers = sawMeta?.activeCovers || [];
  const emailHref = profile.email ? `mailto:${profile.email}` : null;
  const manilaToday = manilaDateInputValue();
  const isPastWorkDate = scheduledDate < manilaToday;
  const isFutureWorkDate = scheduledDate > manilaToday;
  const pendingPublished = publishedRoute.filter((r) => String(r.status) === 'Pending');
  const pendingPublishedIds = pendingPublished.map((r) => String(r.customerId || r.customer_id));
  const unpublishSet = new Set(unpublishIds);
  const allPendingSelected = pendingPublishedIds.length > 0
    && pendingPublishedIds.every((id) => unpublishSet.has(id));
  const routeNeedsAttention = isPastWorkDate && pendingPublished.length > 0;
  const incompletePending = sawMeta?.incompletePending || [];
  const incompletePendingCount = incompletePending.reduce((n, d) => n + Number(d.count || 0), 0);
  const excludedNoGps = sawMeta?.excludedNoGps || [];
  const needsDecisionRows = sawMeta?.needsDecision || [];
  const waitingFollowUpRows = sawMeta?.waitingFollowUp || [];
  const ptpUnselected = eligibleRows.filter((row) => (
    (row.has_promise_to_pay || row.has_follow_up || row.follow_up_chip)
    && !selectedOrder.includes(String(row.customer_id))
  ));
  const showMorningCloseout = incompletePendingCount > 0 && !closeoutContinued;
  const visibleIds = visibleEligible.map((row) => String(row.customer_id));
  const allVisibleSelected = visibleIds.length > 0 && visibleIds.every((id) => selectedSet.has(id));
  const noSelectionReason = 'Select at least one customer first.';
  const optimizeDisabledReason = assignBusy ? 'Please wait — working on your last request.' : (selectedCount ? '' : noSelectionReason);
  const publishDisabledReason = assignBusy ? 'Please wait — working on your last request.' : (selectedCount ? '' : noSelectionReason);

  const tabs = [
    { key: 'eligible', label: 'Eligible', count: eligibleRows.length },
    { key: 'assigned', label: 'Already assigned', count: assignedRows.length },
    { key: 'blocked', label: 'Blocked', count: blockedRows.length },
    { key: 'needs_decision', label: 'Needs decision', count: needsDecisionRows.length },
    { key: 'waiting_follow_up', label: 'Waiting on follow-up', count: waitingFollowUpRows.length },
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
              {sortHeader('order', 'Stop (Visit Order)')}
              {sortHeader('rank', 'Priority (SAW Rank)')}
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
              const isCovering = row.source === 'covering' || row.book_status === 'coverage';
              const coverName = row.covering_for || row.account_manager_name || 'primary';
              const bookTag = isCovering ? `Covering ${coverName}` : null;
              const missingCoords = Boolean(row.missing_coordinates) || !hasPin;
              const draggable = isSelected && canSelect && !assignBusy;
              const isFocused = focusedCustomerId === id;
              return (
                <tr
                  key={id}
                  data-dispatch-customer={id}
                  draggable={draggable}
                  onClick={(e) => {
                    if (e.target.closest('input, a, button')) return;
                    setFocusedCustomerId(id);
                  }}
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
                    background: isFocused
                      ? 'rgba(251, 191, 36, 0.22)'
                      : isSelected
                        ? 'var(--surface-2, #f1f5f9)'
                        : undefined,
                    outline: dragOverId === id
                      ? '2px dashed #1d4ed8'
                      : isFocused
                        ? '2px solid #f59e0b'
                        : undefined,
                    cursor: draggable ? 'grab' : 'pointer',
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
                      <span
                        title={missingCoords ? 'No location — excluded from map/optimize' : 'Map location available'}
                        style={{ flexShrink: 0, marginTop: 2 }}
                      >
                        <MapPinIcon active={!missingCoords} />
                      </span>
                      <span>
                        {row.address || row.territory_name || '—'}
                        {missingCoords ? (
                          <span className="muted" style={{ display: 'block', fontSize: '0.75rem', color: '#b45309' }}>
                            No location
                          </span>
                        ) : null}
                      </span>
                    </span>
                  </td>
                  <td>{formatCurrency(row.outstanding_balance || 0)}</td>
                  <td title={payHint}>{formatCurrency(amountDueLabel)}</td>
                  <td>
                    <span style={{ display: 'inline-flex', flexWrap: 'wrap', gap: 4 }}>
                      <VisitReasonChips row={row} empty={null} />
                      {bookTag ? (
                        <span
                          style={{
                            ...CHIP_STYLE,
                            color: '#5b21b6',
                            borderColor: '#ddd6fe',
                            background: '#f5f3ff',
                          }}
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
          description="Eligibility requires an open invoice due today or overdue (due on or before this work date), valid coordinates, and permanent portfolio ownership (or active cover). Adjust customer records or try another work date."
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
              onClick={() => requestActionConfirm({
                kind: 'history',
                title: 'Open collector route history?',
                description: 'Opens this collector’s published route history for review. No schedule changes are made.',
                details: [
                  { label: 'Collector', value: profile?.name || `#${collectorId}` },
                ],
                confirmLabel: 'Open history',
                confirmTone: 'secondary',
                payload: {},
              })}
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

      {showMorningCloseout ? (
        <section
          className="panel content-panel relative overflow-hidden mb-4"
          style={{ borderColor: '#fdba74', background: '#fff7ed' }}
        >
          <h3 style={{ marginTop: 0 }}>Earlier Pending still open</h3>
          <p className="muted" style={{ marginTop: 4 }}>
            This collector still has <strong>{incompletePendingCount}</strong> Pending general Collection
            stop{incompletePendingCount === 1 ? '' : 's'} on earlier work date{incompletePending.length === 1 ? '' : 's'}.
            They do <strong>not</strong> auto-move to {formatDisplayDate(scheduledDate)}.
            After temporary cover ends, unfinished cover stops return to this Primary — rebook here (ownership never moved).
            Those customers are blocked from a new publish until you rebook or clear them
            {openEarlierRows.length ? ` (${openEarlierRows.length} listed under Blocked)` : ''}.
          </p>
          <ul style={{ margin: '8px 0', paddingLeft: 18 }}>
            {incompletePending.map((row) => (
              <li key={`${row.scheduled_date}-${row.covering_collector_id || 'own'}-${row.handoff_from_cover ? 'h' : 'o'}`}>
                {formatDisplayDate(row.scheduled_date)} — {row.count} pending
                {row.handoff_from_cover
                  ? ` (expired cover · was on ${row.covering_collector_name || 'covering collector'})`
                  : ''}
                {' '}
                {!row.handoff_from_cover ? (
                  <button
                    className="button ghost"
                    type="button"
                    style={{ padding: '0 6px' }}
                    onClick={() => {
                      setScheduledDate(row.scheduled_date);
                      syncDateInUrl(row.scheduled_date);
                    }}
                  >
                    Open date
                  </button>
                ) : null}
                {' '}
                {!row.handoff_from_cover ? (
                <button
                  className="button ghost"
                  type="button"
                  style={{ padding: '0 6px' }}
                  disabled={assignBusy}
                  onClick={() => requestActionConfirm({
                    kind: 'clearPendingDate',
                    title: 'Clear pending stops?',
                    description: `Remove all Pending general Collection stops from ${formatDisplayDate(row.scheduled_date)}. Completed and Spot Cash visits are never removed.`,
                    details: [
                      { label: 'Work date', value: formatDisplayDate(row.scheduled_date) },
                      { label: 'Pending stops', value: String(row.count) },
                    ],
                    confirmLabel: 'Clear pending',
                    confirmTone: 'danger',
                    payload: { date: row.scheduled_date },
                  })}
                >
                  Clear pending
                </button>
                ) : null}
                {' '}
                <button
                  className="button ghost"
                  type="button"
                  style={{ padding: '0 6px' }}
                  disabled={assignBusy || !canSelect}
                  onClick={() => rebookIncompleteOntoDate([row.scheduled_date])}
                >
                  {row.handoff_from_cover
                    ? `Return to primary · ${formatDisplayDate(scheduledDate)}`
                    : `Rebook onto ${formatDisplayDate(scheduledDate)}`}
                </button>
              </li>
            ))}
          </ul>
          <div className="flex flex-wrap gap-2" style={{ marginTop: 8 }}>
            <button
              className="button"
              type="button"
              disabled={assignBusy || !canSelect}
              onClick={() => rebookIncompleteOntoDate(null)}
            >
              Rebook all incomplete onto {formatDisplayDate(scheduledDate)}
            </button>
            <button
              className="button secondary"
              type="button"
              onClick={() => requestActionConfirm({
                kind: 'leaveHistory',
                title: 'Leave earlier Pendings as history?',
                description: 'Earlier open Pending stops stay on their original dates and continue to block those customers from a new publish until rebooked or cleared. Continue building today’s draft only.',
                details: [
                  { label: 'Earlier pending', value: String(incompletePendingCount) },
                  { label: 'Current work date', value: formatDisplayDate(scheduledDate) },
                ],
                confirmLabel: 'Continue without rebooking',
                confirmTone: 'secondary',
                payload: {},
              })}
            >
              Leave as history and continue
            </button>
          </div>
        </section>
      ) : null}

      {excludedNoGps.length ? (
        <section className="panel content-panel relative overflow-hidden mb-4">
          <h3 style={{ marginTop: 0 }}>Excluded from SAW (no map pin)</h3>
          <p className="muted" style={{ marginTop: 4, marginBottom: 8 }}>
            Due today / overdue with open balance in this book or cover, but missing coordinates — cannot be ranked or mapped until fixed.
          </p>
          <ul style={{ margin: 0, paddingLeft: 18 }}>
            {excludedNoGps.slice(0, 12).map((row) => (
              <li key={row.customer_id}>
                {row.customer_name || row.customer_code || `#${row.customer_id}`}
                {row.due_date ? ` · due ${formatDisplayDate(row.due_date)}` : ''}
                {' · '}
                <button
                  className="button ghost"
                  type="button"
                  style={{ padding: '0 6px' }}
                  onClick={() => navigate(`${opsBase}/customers/${row.customer_id}`)}
                >
                  Open customer
                </button>
              </li>
            ))}
          </ul>
          {excludedNoGps.length > 12 ? (
            <p className="muted" style={{ marginBottom: 0 }}>…and {excludedNoGps.length - 12} more</p>
          ) : null}
        </section>
      ) : null}

      {ptpUnselected.length ? (
        <section className="panel content-panel relative overflow-hidden mb-4">
          <h3 style={{ marginTop: 0 }}>Promise to Pay / Follow-up not selected</h3>
          <p className="muted" style={{ marginTop: 4 }}>
            {ptpUnselected.length} eligible account{ptpUnselected.length === 1 ? '' : 's'} with PTP/Follow-up flags are not in your selection.
            Review before publish (acknowledgment is required once per load).
          </p>
          <label className="flex items-center gap-2" style={{ marginTop: 8 }}>
            <input
              type="checkbox"
              checked={ptpReviewed}
              onChange={(e) => setPtpReviewed(e.target.checked)}
            />
            <span>I reviewed these PTP / Follow-up accounts</span>
          </label>
        </section>
      ) : null}

      {selectedCount > CAPACITY_SOFT_LIMIT ? (
        <p className="muted mb-3" style={{ color: '#9a3412', fontSize: '0.9rem' }}>
          Soft capacity: {selectedCount} stops selected (guide {CAPACITY_SOFT_LIMIT}). Consider splitting if cover books are stacked.
        </p>
      ) : null}

      {/* Recommended customers: list | map */}
      <section className="panel content-panel relative overflow-hidden">
        <div className="flex flex-col md:flex-row justify-between gap-3 items-start md:items-center mb-3">
          <div>
            <h3 style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              Recommended Customers
              <InfoTip label="How customers are recommended">
                SAW includes Due today and Overdue (due date on or before this work date). Future dues are excluded.
                Ranked by outstanding balance (40%), days overdue (30%), and distance from the branch (30%) — due-today rows score 0 on days overdue.
                The list covers this collector&apos;s own book plus temporary cover for this date.
                Publishing sets only this work date&apos;s route — it does not change who owns a customer.
                Incomplete Pending stops stay on that date and do not auto-move.
                Customers with an earlier open Pending are blocked from a new publish until you Rebook (clears earlier Pending, selects candidates) or clear them — then Confirm & Publish for this date.
                Already assigned = on a collection visit for this date. Blocked = other-collector same-day conflict or earlier open Pending.
                Spot Cash pickups are a parallel invoice visit and may coexist with a general Collection stop the same day.
              </InfoTip>
            </h3>
            <p className="muted" style={{ marginTop: 4, marginBottom: 0 }}>
              <strong>{eligibleRows.length}</strong> eligible
              {' · '}
              <strong>{selectedCount}</strong> selected
              {' · '}
              <strong>{formatCurrency(selectedTotal)}</strong> to collect
            </p>
            <p className="muted" style={{ marginTop: 6, marginBottom: 0, fontSize: '0.85rem', maxWidth: 640 }}>
              How this works: you select and publish here → the collector&apos;s Today&apos;s Route updates for this date →
              they record visit outcomes (and may post payments) → next work date you review Needs Attention / SAW and publish again.
              Optimize is a preview only until you Confirm &amp; Publish.
            </p>
            {isFutureWorkDate ? (
              <p className="muted" style={{ marginTop: 6, marginBottom: 0, fontSize: '0.85rem', color: '#9a3412' }}>
                Planning a future date — SAW ranks use {formatDisplayDate(scheduledDate)} as the as-of date (not today). Prefer publishing morning-of when possible.
              </p>
            ) : null}
            {routeNeedsAttention ? (
              <p className="muted" style={{ marginTop: 6, marginBottom: 0, fontSize: '0.85rem', color: '#9a3412' }}>
                Needs Attention: {pendingPublished.length} pending stop{pendingPublished.length === 1 ? '' : 's'} remain on this past work date.
                They do not move forward automatically — remove them here or leave them as history, then republish still-overdue customers on a new date.
              </p>
            ) : null}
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
                onClick={() => {
                  setTab(t.key);
                  syncDateInUrl(scheduledDate, t.key);
                }}
              >
                {t.label} ({t.count})
              </button>
            ))}
          </div>
          {tab === 'eligible' ? (
            <div className="segmented-control" role="group" aria-label="Book source filter">
              {[
                { key: 'all', label: `All (${eligibleRows.length})` },
                { key: 'own', label: `Own (${ownEligibleRows.length})` },
                {
                  key: 'covering',
                  label: (() => {
                    const names = [...new Set(
                      coveringEligibleRows
                        .map((r) => r.covering_for || r.account_manager_name)
                        .filter(Boolean)
                    )];
                    const who = names.length === 1 ? names[0] : null;
                    return who
                      ? `Covering ${who} (${coveringEligibleRows.length})`
                      : `Covering (${coveringEligibleRows.length})`;
                  })(),
                },
              ].map((chip) => (
                <button
                  key={chip.key}
                  type="button"
                  className={bookSourceFilter === chip.key ? 'segment active' : 'segment'}
                  onClick={() => setBookSourceFilter(chip.key)}
                >
                  {chip.label}
                </button>
              ))}
            </div>
          ) : null}
          {blockedRows.length > 0 ? (
            <button
              type="button"
              style={WARNING_CHIP_STYLE}
              onClick={() => setTab('blocked')}
              title="See why these customers cannot be dispatched"
            >
              ⚠ {blockedRows.length} blocked · View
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

        {selectedCount > 1 && tab === 'eligible' ? (
          <p className="muted" style={{ marginTop: 0, marginBottom: 8 }}>
            {previewMeta?.roadProvider === 'osrm' || previewMeta?.roadProvider === 'osrm-route-only'
              ? 'Visit order is ready. '
              : ''}
            {roadProviderNote(previewMeta?.roadProvider) || 'Drag selected rows to change the visiting order.'}
            {' '}Stop (Visit Order) is independent of Priority (SAW Rank).
          </p>
        ) : selectedCount === 1 && tab === 'eligible' ? (
          <p className="muted" style={{ marginTop: 0, marginBottom: 8 }}>
            Stop (Visit Order) is independent of Priority (SAW Rank). Select more stops to build a multi-stop route.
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
              emptyDescription="Blocked means another collector already has a same-day Collection visit, or this customer still has an earlier open Pending visit. Use Rebook incomplete / clear earlier dates first."
            />
          ) : null}
          {tab === 'needs_decision' ? (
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
                          <div className="muted" style={{ fontSize: '0.8rem' }}>{row.customer_code || `#${row.customer_id}`}</div>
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
                              <img src={row.photo} alt="Evidence" style={{ width: 48, height: 48, objectFit: 'cover', borderRadius: 6, display: 'block' }} />
                            </button>
                          ) : '—'}
                        </td>
                        <td className="table-actions">
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                            {!row.acknowledged_at ? (
                              <button
                                type="button"
                                className="button secondary"
                                style={{ minHeight: 36 }}
                                disabled={followUpBusyId === row.report_id}
                                onClick={() => acknowledgeFollowUpRow(row)}
                              >
                                Acknowledge
                              </button>
                            ) : null}
                            <button
                              type="button"
                              className="button"
                              style={{ minHeight: 36 }}
                              disabled={followUpBusyId === row.report_id}
                              onClick={() => openFollowUpDecision(row, 'retry_date')}
                            >
                              Set retry date
                            </button>
                            <button
                              type="button"
                              className="button secondary"
                              style={{ minHeight: 36 }}
                              disabled={followUpBusyId === row.report_id}
                              onClick={() => openFollowUpDecision(row, 'reassign_note')}
                            >
                              Reassign
                            </button>
                            <button
                              type="button"
                              className="button"
                              style={{ minHeight: 36 }}
                              disabled={followUpBusyId === row.report_id}
                              onClick={() => openFollowUpDecision(row, 'hold')}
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
                  Acknowledge before deciding. Decisions are audit-logged. Confirm &amp; Publish stays manual — nothing is auto-assigned.
                </p>
              </div>
            ) : (
              <EmptyState
                title="No follow-ups need a decision"
                description="Refused, dispute, and 3× Not Available outcomes appear here until you set a retry date, reassign, or hold."
              />
            )
          ) : null}
          {tab === 'waiting_follow_up' ? (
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
                    </tr>
                  </thead>
                  <tbody>
                    {waitingFollowUpRows.map((row) => (
                      <tr key={row.report_id}>
                        <td>
                          <strong>{row.customer_name || 'Customer'}</strong>
                          <div className="muted" style={{ fontSize: '0.8rem' }}>{row.customer_code || `#${row.customer_id}`}</div>
                        </td>
                        <td>{followUpReasonLabel(row.follow_up_reason)}</td>
                        <td>{row.next_visit_date ? formatDisplayDate(row.next_visit_date) : '—'}</td>
                        <td>
                          {row.promised_amount != null && Number(row.promised_amount) > 0
                            ? formatCurrency(row.promised_amount)
                            : '—'}
                        </td>
                        <td>{row.recorded_by_name || row.collector_name || '—'}</td>
                        <td>{formatDisplayDateTime(row.created_at)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <p className="muted" style={{ marginTop: 8, fontSize: '0.82rem' }}>
                  These customers stay out of Recommended until the return date.
                </p>
              </div>
            ) : (
              <EmptyState
                title="No customers waiting on follow-up"
                description="Open PTP and Not Available retries with a future next-visit date are listed here."
              />
            )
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
                {routeGeometryBusy ? (
                  <span className="muted" style={{ fontSize: '0.8rem' }}>Updating…</span>
                ) : null}
                <InfoTip label="About route estimates">
                  Estimates refresh when you Optimize or change the visit order. Drive time is travel only;
                  service time is a planning dwell per stop; total dispatch is drive + service.
                  The map route line appears only when road-network geometry is available — never a straight-line substitute.
                  Fuel is a planning estimate only.
                </InfoTip>
              </div>
              <div className="flex flex-wrap gap-4" style={{ fontSize: '0.9rem' }}>
                <div title={routeEstimateTip('distance', routeEstimate)}>
                  <div className="muted">Distance</div>
                  <strong>
                    {routeEstimate.distanceKm != null ? `${routeEstimate.distanceKm} km` : '—'}
                  </strong>
                </div>
                <div title={routeEstimateTip('drive', routeEstimate)}>
                  <div className="muted">Drive time</div>
                  <strong>{formatMinutes(routeEstimate.driveTimeMin ?? routeEstimate.durationMin)}</strong>
                </div>
                <div title={routeEstimateTip('service', routeEstimate)}>
                  <div className="muted">Service time</div>
                  <strong>{formatMinutes(routeEstimate.serviceTimeMin)}</strong>
                </div>
                <div title={routeEstimateTip('total', routeEstimate)}>
                  <div className="muted">Total dispatch</div>
                  <strong>{formatMinutes(routeEstimate.totalDispatchMin)}</strong>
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
              {selectedCount > 0 && !geometryAvailable && !routeGeometryBusy ? (
                <p className="muted" style={{ marginTop: 6, marginBottom: 0, fontSize: '0.8rem', color: '#b45309' }}>
                  Road geometry unavailable — map route line hidden so estimates are not shown as a misleading path.
                </p>
              ) : null}
            </div>
          ) : selectedCount > 0 ? (
            <p className="muted" style={{ marginBottom: 12, marginTop: 0, fontSize: '0.85rem' }}>
              {routeGeometryBusy
                ? 'Calculating route estimates for the current visit order…'
                : 'Select stops to load route estimates, or click Optimize to reorder by road-network travel times.'}
            </p>
          ) : null}

          {mapMarkers.length ? (
            <>
              <div style={{ position: 'relative', zIndex: 0, overflow: 'hidden', borderRadius: 12 }}>
                <LeafletMap
                  center={mapCenter}
                  zoom={13}
                  height={360}
                  fitBounds={mapBounds}
                  showFullscreen
                  polylines={mapPolylines}
                  markers={mapMarkers}
                />
              </div>
              {hasPublished && !selectedOrder.length ? (
                <RouteMapLegend
                  note="Numbered pins match Visit Order (not SAW Rank). Completed pins use outcome colors below."
                />
              ) : (
                <p className="muted" style={{ marginTop: 8, marginBottom: 0, fontSize: '0.85rem' }}>
                  Numbered pins match Visit Order (not SAW Rank). Blue = own book, purple = covering, grey = unselected eligible.
                  {routeGeometryBusy
                    ? ' Loading road-network path…'
                    : previewPolyline
                      ? ' Blue line follows OpenStreetMap roads for the current sequence.'
                      : publishedPolylines.length
                        ? ' Blue line follows OpenStreetMap roads for the published visit order.'
                        : selectedCount > 1 || hasPublished
                          ? ' Road path appears when OSRM geometry is available (no straight-line substitute).'
                          : ''}
                  {selectedMissingCoords > 0
                    ? ` ${selectedMissingCoords} selected stop(s) have no location (excluded from map/optimize).`
                    : ''}
                </p>
              )}
            </>
          ) : (
            <EmptyState
              title="No map locations yet"
              description="Customers need valid coordinates to appear on the map. The map never shows a default pin."
            />
          )}
        </div>
      </section>

      {/* Published route */}
      {hasPublished ? (
        <section className="panel content-panel relative overflow-hidden">
          <div className="mb-3 flex flex-col md:flex-row justify-between gap-3 items-start md:items-center">
            <div>
              <h3 style={{ margin: 0 }}>{allCompleted ? 'Completed Route' : 'Published Route'}</h3>
              <p className="muted" style={{ marginTop: 4, marginBottom: 0 }}>
                Published collection visits for {formatDisplayDate(scheduledDate)}. The collector sees these on Today&apos;s Route for this date.
                Visit completion is separate from payment posting.
                {detail?.roadProvider ? ` ${roadProviderNote(detail.roadProvider) || ''}` : ''}
              </p>
            </div>
            {pendingPublished.length && !isUnavailable ? (
              <div className="flex flex-wrap gap-2 items-center">
                <button
                  className="button secondary"
                  type="button"
                  disabled={assignBusy || !unpublishIds.length}
                  onClick={() => unpublishPendingStops(unpublishIds)}
                >
                  Remove selected pending ({unpublishIds.length})
                </button>
                <button
                  className="button ghost"
                  type="button"
                  disabled={assignBusy}
                  onClick={() => unpublishPendingStops(pendingPublishedIds)}
                >
                  Clear all pending ({pendingPublished.length})
                </button>
              </div>
            ) : null}
          </div>
          <div className="corvex-table-wrapper">
            <table className="corvex-table">
              <thead>
                <tr>
                  {pendingPublished.length ? (
                    <th>
                      <input
                        type="checkbox"
                        aria-label="Select all pending stops"
                        checked={allPendingSelected}
                        disabled={assignBusy || !pendingPublished.length}
                        onChange={() => {
                          setUnpublishIds((prev) => (
                            allPendingSelected ? [] : [...pendingPublishedIds]
                          ));
                        }}
                      />
                    </th>
                  ) : null}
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
                  const cid = String(r.customerId || r.customer_id);
                  const isPending = String(r.status) === 'Pending';
                  const completionSummary = routeMapCompletionSummary({
                    status: r.status,
                    visitOutcome: r.visitOutcome || r.visit_outcome,
                    visitRemarks: r.visitRemarks || r.visit_remarks || r.ptp_remark,
                    payType: r.payType || r.pay_type,
                    isSpotCash: Boolean(
                      r.isSpotCash
                      || r.is_spot_cash
                      || r.salesInvoiceId
                      || r.sales_invoice_id
                    ),
                    outstandingBalance: r.outstandingBalance ?? r.outstanding_balance,
                  });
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
                    {pendingPublished.length ? (
                      <td>
                        {isPending ? (
                          <input
                            type="checkbox"
                            aria-label={`Select pending stop ${r.customerName || cid}`}
                            checked={unpublishSet.has(cid)}
                            disabled={assignBusy}
                            onChange={() => {
                              setUnpublishIds((prev) => (
                                prev.includes(cid)
                                  ? prev.filter((id) => id !== cid)
                                  : [...prev, cid]
                              ));
                            }}
                          />
                        ) : null}
                      </td>
                    ) : null}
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
                    <td>
                      <StatusBadge status={completionSummary || r.status} />
                    </td>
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
            // Above Leaflet panes/controls (typically 400–1000)
            zIndex: 1200,
            isolation: 'isolate',
            marginTop: 16,
            padding: '12px 16px',
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            background: 'var(--surface, #fff)',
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

      <ConfirmModal
        open={Boolean(actionConfirm)}
        title={actionConfirm?.title || 'Confirm'}
        description={actionConfirm?.description || ''}
        details={actionConfirm?.details || []}
        confirmLabel={actionConfirm?.confirmLabel || 'Confirm'}
        cancelLabel={actionConfirm?.cancelLabel || 'Cancel'}
        confirmTone={actionConfirm?.confirmTone || 'primary'}
        busy={assignBusy}
        busyLabel="Working…"
        onCancel={closeActionConfirm}
        onConfirm={async () => {
          if (!actionConfirm || assignBusy) return;
          const { kind, payload } = actionConfirm;
          if (kind === 'optimize') return executeOptimize(payload?.ids);
          if (kind === 'publish') return executePublish(payload?.customerIds || []);
          if (kind === 'unpublish') return executeUnpublish(payload?.ids || []);
          if (kind === 'rebook') return executeRebook(payload?.fromDates ?? null);
          if (kind === 'clearPendingDate') return executeClearPendingDate(payload?.date);
          if (kind === 'leaveHistory') {
            setCloseoutContinued(true);
            setActionConfirm(null);
            return;
          }
          if (kind === 'history') {
            setActionConfirm(null);
            navigate(`${opsBase}/field-operations/collectors/${collectorId}/history`);
          }
        }}
      />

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
          busy={Boolean(followUpBusyId)}
          busyLabel="Saving…"
          onCancel={() => {
            if (followUpBusyId) return;
            setFollowUpAction(null);
            setFollowUpNote('');
            setFollowUpRetryDate('');
            setFollowUpReassignCollectorId('');
          }}
          onConfirm={submitFollowUpDecision}
        >
          {followUpAction.action === 'retry_date' ? (
            <label className="form-group" style={{ display: 'block', marginBottom: 12 }}>
              <span>Retry date<span className="required">*</span></span>
              <input
                type="date"
                className="filter-input"
                value={followUpRetryDate}
                min={scheduledDate}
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
    </div>
  );
}
