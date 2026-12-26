import express from 'express';
import { requireRole } from '../middleware/auth.js';
import { insertUserNotification } from '../lib/creditInvestigationNotifications.js';
import { flagCustomerForCreditReview } from '../lib/creditRecommendations.js';
import {
  computeCollectorSawPriority,
  computeAssignedSawRoute,
  mapSawPriorityRow,
  persistSawResults,
} from '../lib/sawCollectionData.js';
import { osrmDrivingRouteReliable, osrmDrivingTable, osrmDrivingTrip } from '../lib/osrm.js';
import {
  nearestNeighborOrder,
  optimizePriorityAwareRoute,
  optimizeZoneAwareRoute,
  sortStopsBySaw,
} from '../lib/routeOrder.js';
import { daysOverdueFromDueDate, manilaDateString } from '../lib/sawCollection.js';
import {
  applyCollectionPayment,
  assertCollectorCustomerAccess,
  assertCollectorPermanentBook,
  assertCollectorPublishedVisit,
  isOfficeCollectionChannel,
  manilaNow,
} from '../lib/collectionPayment.js';
import {
  explainOverdueAccount,
  loadOverdueExplanations,
} from '../lib/branchReports.js';
import { DELINQUENT_FLAG_DAYS } from '../lib/creditExposure.js';
import { notifyCustomerPaymentEvent } from '../lib/customerNotifications.js';
import {
  buildCollectionTermsPayload,
  loadOpenInvoicesForCollectionTerms,
} from '../lib/collectionInstallmentTerms.js';
import { AUDIT_STATUS, writeAuditFromReq } from '../lib/auditLog.js';
import {
  parseCoverageDate,
  loadCollectorDutyStatus,
  loadActiveCoversForCoveringCollector,
} from '../lib/collectorCoverage.js';
import {
  loadCollectorRouteDaySummary,
  notifyRouteCompletedIfDone,
} from '../lib/operationalNotifications.js';
import { hasUsableCustomerCoords } from '../lib/customerLocation.js';
import { listTerritoriesForCollector } from '../lib/collectorTerritoryStaffing.js';

async function rejectIfConfirmedUnavailable(pool, { collectorId, branchId, workDate }) {
  const duty = await loadCollectorDutyStatus(pool, {
    collectorId,
    branchId,
    workDate,
  });
  if (!duty.unavailable) return { blocked: false, duty };
  const cover = duty.coveringCollectorName
    ? ` Temporary cover: ${duty.coveringCollectorName}.`
    : ' Temporary cover has not been assigned yet.';
  return {
    blocked: true,
    duty,
    message: `You are confirmed unavailable for ${duty.scheduledDate}.${cover} Field collection actions are disabled for you on this date.`,
  };
}

const router = express.Router();

const COLLECTOR_NORMAL_ACTIVITIES = [
  'Promise to Pay',
  'Customer Not Available',
  'Follow-up',
];
const COLLECTOR_INCIDENT_ACTIVITIES = [
  'Payment Dispute',
  'Customer Refused',
  'Safety / Aggression',
  'Location Issue',
];
const COLLECTOR_ACTIVITY_TYPES = [...COLLECTOR_NORMAL_ACTIVITIES, ...COLLECTOR_INCIDENT_ACTIVITIES];
const COLLECTOR_SEVERITIES = ['Low', 'Medium', 'High', 'Critical'];
const COLLECTOR_INCIDENT_SET = new Set(COLLECTOR_INCIDENT_ACTIVITIES);

const COLLECTOR_FAR_SELECT = `
  far.report_id,
  far.visit_id,
  far.customer_id,
  far.activity_type,
  far.severity,
  far.remarks,
  far.sync_status,
  far.photo,
  far.created_at,
  far.promise_date::text AS promise_date,
  far.promised_amount,
  far.next_visit_date::text AS next_visit_date,
  far.follow_up_reason,
  far.not_available_count,
  far.follow_up_status,
  fv.scheduled_date,
  fv.visit_type,
  fv.status AS visit_status,
  fv.visit_outcome,
  COALESCE(NULLIF(CONCAT_WS(' ', c.first_name, c.last_name), ''), 'Customer') AS customer_name,
  COALESCE(NULLIF(CONCAT_WS(' ', u.first_name, u.last_name), ''), 'Collector') AS collector_name
`;

function isIncidentActivity(activityType) {
  return COLLECTOR_INCIDENT_SET.has(String(activityType || '').trim());
}

function normalizeCollectorSeverity(value) {
  const text = string(value || '').trim();
  if (!text) return null;
  const match = COLLECTOR_SEVERITIES.find((s) => s.toLowerCase() === text.toLowerCase());
  return match || null;
}

/** Store FAR severity scale on operational_alerts (Critical / High / Medium / Low). */
function mapIncidentSeverity(severity) {
  return normalizeCollectorSeverity(severity) || 'Medium';
}

const FAR_ALERT_ACTIVITIES = new Set(['Safety / Aggression', 'Location Issue']);

// All routes here require the collector role
router.use(requireRole(['collector']));

function parseScheduledDate(value) {
  if (value == null || String(value).trim() === '') return manilaDateString();
  const text = String(value).trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  const [year, month, day] = text.split('-').map(Number);
  const utc = new Date(Date.UTC(year, month - 1, day));
  if (utc.getUTCFullYear() !== year || utc.getUTCMonth() !== month - 1 || utc.getUTCDate() !== day) {
    return null;
  }
  return text;
}

// GET /api/collector/saw-priority — Published route stops for a chosen date,
// in the same visit_id / Confirm & Publish order as BM Published Route (SAW rank is metadata only).
// Pass ?full=true only for auditing/reporting of the full SAW candidate ranking.
router.get('/saw-priority', async (req, res) => {
  const pool = req.app.locals.pool;
  const userId = req.currentUser.id;
  const branchId = req.currentUser.branchId;
  const persist = req.query.persist === 'true' || req.query.persist === '1';
  const fullList = req.query.full === 'true' || req.query.full === '1';
  const scheduledDate = parseScheduledDate(req.query.date || req.query.scheduled_date);
  if (!scheduledDate) {
    return res.status(400).json({ success: false, message: 'date must be YYYY-MM-DD.' });
  }

  try {
    let asOf;
    let ranked;
    let stats;
    let assignmentMode = true;
    let listSource = 'assigned';
    let published = false;

    if (fullList) {
      // Collector full SAW is own-book only — covered customers appear only via published visits.
      ({ asOf, ranked, stats } = await computeCollectorSawPriority(pool, {
        collectorId: userId,
        branchId,
        asOfDate: scheduledDate,
        scheduledDate,
        includeCoverage: false,
      }));
      assignmentMode = false;
      listSource = 'saw';
      published = false;
    } else {
      const assigned = await computeAssignedSawRoute(pool, {
        collectorId: userId,
        branchId,
        scheduledDate,
        asOfDate: scheduledDate,
      });
      ({ asOf, ranked, stats } = assigned);
      assignmentMode = true;
      published = Boolean(assigned.published && assigned.ranked.length > 0);
      listSource = published ? 'assigned' : 'unassigned';
    }

    const todayCollectedRes = await pool.query(
      `SELECT COUNT(*)::int AS count, COALESCE(SUM(amount), 0)::float AS total
       FROM collection_payment
       WHERE collector_id = $1
         AND payment_date = $2::date
         AND status IN ('Completed', 'Pending')`,
      [userId, scheduledDate]
    );
    const amountCollectedToday = Number(todayCollectedRes.rows[0]?.total || 0);
    const collectionsCountToday = Number(todayCollectedRes.rows[0]?.count || 0);

    const duty = await loadCollectorDutyStatus(pool, {
      collectorId: userId,
      branchId,
      workDate: scheduledDate,
    });
    const coveringForRows = await loadActiveCoversForCoveringCollector(pool, {
      coveringCollectorId: userId,
      workDate: scheduledDate,
    });
    const coveringFor = coveringForRows.map((row) => ({
      coverage_id: row.coverage_id,
      primary_collector_id: Number(row.primary_collector_id),
      primary_collector_name: row.primary_collector_name,
      start_date: row.start_date,
      end_date: row.end_date,
      notes: row.notes || null,
    }));
    const effectivePublished = duty.unavailable ? false : published;
    const ownStopCount = effectivePublished
      ? ranked.filter((r) => String(r.book_status || '') !== 'coverage').length
      : 0;
    const coverStopCount = effectivePublished
      ? ranked.filter((r) => String(r.book_status || '') === 'coverage').length
      : 0;

    const persisted = Boolean(persist && ranked.length && scheduledDate === manilaDateString());
    if (persisted) {
      await persistSawResults(pool, ranked);
    }

    return res.status(200).json({
      success: true,
      // When confirmed unavailable, do not present published stops as an active work list.
      data: duty.unavailable ? [] : ranked.map(mapSawPriorityRow),
      meta: {
        asOf,
        stats,
        persisted,
        assignmentMode,
        published: effectivePublished,
        listSource: duty.unavailable ? 'unavailable' : listSource,
        scheduledDate,
        amountCollectedToday,
        collectionsCountToday,
        unavailable: duty.unavailable,
        unavailability: duty.unavailability,
        coveredBy: duty.coveredBy,
        coveringCollectorId: duty.coveringCollectorId,
        coveringCollectorName: duty.coveringCollectorName,
        coveringFor,
        coveringPrimaryNames: coveringFor.map((r) => r.primary_collector_name).filter(Boolean),
        needsCoverRoute: !duty.unavailable && coveringFor.length > 0 && !effectivePublished,
        ownStopCount,
        coverStopCount,
        suppressedStopCount: duty.unavailable ? ranked.length : 0,
      },
    });
  } catch (error) {
    console.error('[Collector] GET /saw-priority error:', error);
    return res.status(500).json({ success: false, message: 'Failed to load today\'s route.' });
  }
});

// POST /api/collector/saw/recompute — recompute and save to saw_results
router.post('/saw/recompute', async (req, res) => {
  const pool = req.app.locals.pool;
  const userId = req.currentUser.id;
  const branchId = req.currentUser.branchId;

  try {
    const { asOf, ranked, stats } = await computeCollectorSawPriority(pool, {
      collectorId: userId,
      branchId,
      includeCoverage: false,
    });
    const saved = ranked.length ? await persistSawResults(pool, ranked) : 0;

    return res.status(200).json({
      success: true,
      message: saved
        ? `SAW priority updated for ${saved} customer(s).`
        : 'No eligible customers for SAW ranking.',
      data: ranked.map(mapSawPriorityRow),
      meta: { asOf, stats, saved },
    });
  } catch (error) {
    console.error('[Collector] POST /saw/recompute error:', error);
    return res.status(500).json({ success: false, message: 'Failed to recompute SAW results.' });
  }
});

// GET /api/collector/collection-areas — authorized barangay zones for this collector
router.get('/collection-areas', async (req, res) => {
  const pool = req.app.locals.pool;
  const collectorId = req.currentUser.id;
  const branchId = req.currentUser.branchId;
  if (branchId == null) {
    return res.status(400).json({ success: false, message: 'Collector is not assigned to a branch.' });
  }
  try {
    const territories = await listTerritoriesForCollector(pool, { collectorId, branchId });
    const areas = territories
      .filter((t) => String(t.status || 'Active') === 'Active')
      .map((t) => ({
        territory_id: Number(t.territory_id),
        territory_name: t.territory_name,
        barangay_name: t.barangay_name || null,
        municipality_name: t.municipality_name || null,
        province_name: t.province_name || null,
        latitude: t.latitude != null ? Number(t.latitude) : null,
        longitude: t.longitude != null ? Number(t.longitude) : null,
        radius_meters: Number(t.radius_meters) || 800,
        coverage_area: t.coverage_area || null,
        status: t.status || 'Active',
      }));
    return res.status(200).json({
      success: true,
      data: areas,
      count: areas.length,
    });
  } catch (error) {
    console.error('[Collector] GET /collection-areas error:', error);
    return res.status(500).json({ success: false, message: 'Failed to load collection areas.' });
  }
});

// GET /api/collector/route/depot — branch start point for road routing
router.get('/route/depot', async (req, res) => {
  const pool = req.app.locals.pool;
  const branchId = req.currentUser.branchId;
  if (branchId == null) {
    return res.status(400).json({ success: false, message: 'Collector is not assigned to a branch.' });
  }
  try {
    const result = await pool.query(
      `SELECT id, name, address, latitude::float AS latitude, longitude::float AS longitude
       FROM branches WHERE id = $1`,
      [branchId]
    );
    const row = result.rows[0];
    if (!row?.latitude || !row?.longitude) {
      return res.status(404).json({ success: false, message: 'Branch location not configured.' });
    }
    return res.status(200).json({
      success: true,
      data: {
        branchId: row.id,
        name: row.name,
        address: row.address,
        latitude: row.latitude,
        longitude: row.longitude,
      },
    });
  } catch (error) {
    console.error('[Collector] GET /route/depot error:', error);
    return res.status(500).json({ success: false, message: 'Failed to load branch depot.' });
  }
});

/**
 * POST /api/collector/route/driving
 * order_mode:
 * - published — keep Confirm & Publish / visit order (matches BM + Today's Route list)
 * - recommended — zone-aware re-order (finish nearby barangay blocks first; preview only)
 * - saw / travel — alternate orderings
 */
router.post('/route/driving', async (req, res) => {
  const pool = req.app.locals.pool;
  const branchId = req.currentUser.branchId;
  const requestedMode = req.body?.order_mode;
  const orderMode =
    requestedMode === 'travel'
    || requestedMode === 'saw'
    || requestedMode === 'published'
    || requestedMode === 'recommended'
      ? requestedMode
      : 'published';
  const rawStops = Array.isArray(req.body?.stops) ? req.body.stops : [];

  if (!rawStops.length) {
    return res.status(400).json({ success: false, message: 'Provide at least one stop.' });
  }

  const requestedStops = rawStops.map((s, index) => ({
    ...s,
    id: String(s.id ?? s.customer_id ?? ''),
    rank: Number(s.rank ?? s.sawRank) || null,
    score: s.saw_score ?? s.sawScore ?? s.score ?? null,
    route_sequence: Number(s.route_sequence ?? s.routeSequence ?? s.routeIndex) || (index + 1),
  }));
  const requestedIds = [...new Set(
    requestedStops
      .map((s) => Number(s.id))
      .filter((id) => Number.isInteger(id) && id > 0)
  )];

  if (!requestedIds.length) {
    return res.status(400).json({ success: false, message: 'Stops need valid customer ids.' });
  }

  try {
    const customerRes = await pool.query(
      `SELECT customer_id, first_name, last_name, address,
              latitude::float AS latitude, longitude::float AS longitude, branch_id
       FROM customers
       WHERE customer_id = ANY($1::int[])`,
      [requestedIds]
    );
    const customerById = new Map(customerRes.rows.map((row) => [String(row.customer_id), row]));
    const skippedStops = [];
    const stops = [];
    for (const stop of requestedStops) {
      const customer = customerById.get(String(stop.id));
      if (!customer) {
        skippedStops.push({ id: stop.id, reason: 'unknown_customer' });
        continue;
      }
      if (branchId != null && Number(customer.branch_id) !== Number(branchId)) {
        skippedStops.push({ id: stop.id, reason: 'wrong_branch' });
        continue;
      }
      if (!hasUsableCustomerCoords(customer)) {
        skippedStops.push({
          id: stop.id,
          customer_name: `${customer.first_name || ''} ${customer.last_name || ''}`.trim(),
          address: customer.address,
          reason: 'missing_or_ungeocoded',
        });
        continue;
      }
      stops.push({
        ...stop,
        customer_name: `${customer.first_name || ''} ${customer.last_name || ''}`.trim() || stop.customer_name,
        address: customer.address,
        latitude: customer.latitude,
        longitude: customer.longitude,
        lat: customer.latitude,
        lon: customer.longitude,
      });
    }

    if (!stops.length) {
      return res.status(400).json({
        success: false,
        message: 'Stops need stored coordinates that match the registered customer address.',
        skippedStops,
      });
    }

    const branchRes = await pool.query(
      `SELECT name, address, latitude::float AS latitude, longitude::float AS longitude
       FROM branches WHERE id = $1`,
      [branchId]
    );
    const depot = branchRes.rows[0];
    if (!depot?.latitude || !depot?.longitude) {
      return res.status(400).json({ success: false, message: 'Branch depot coordinates missing.' });
    }

    // Use collector starting coordinates when provided, else branch depot
    const originLat = Number(req.body?.origin?.latitude);
    const originLon = Number(req.body?.origin?.longitude);
    const startPoint =
      Number.isFinite(originLat) && Number.isFinite(originLon)
        ? { lat: originLat, lon: originLon, name: 'Current Location', address: 'Collector GPS' }
        : { lat: depot.latitude, lon: depot.longitude, name: depot.name, address: depot.address };

    let orderedStops;
    let optimizer = orderMode;
    let osrmError = null;
    let osrmResult = null;
    const startLonLat = [startPoint.lon, startPoint.lat];

    if (orderMode === 'published') {
      orderedStops = [...stops].sort(
        (a, b) => (Number(a.route_sequence) || 0) - (Number(b.route_sequence) || 0)
          || String(a.id).localeCompare(String(b.id))
      );
      optimizer = 'published';
    } else if (orderMode === 'recommended') {
      let costMatrix = null;
      let distanceMatrixKm = null;
      let durationMatrixMin = null;
      if (stops.length >= 2) {
        try {
          const table = await Promise.race([
            osrmDrivingTable([startLonLat, ...stops.map((s) => [s.lon, s.lat])]),
            new Promise((_, reject) => setTimeout(() => reject(new Error('OSRM table timeout')), 4500)),
          ]);
          costMatrix = table.durationsMin;
          distanceMatrixKm = table.distancesKm;
          durationMatrixMin = table.durationsMin;
        } catch {
          /* fall back to haversine matrix inside optimizeZoneAwareRoute */
        }
      }
      // Finish one barangay/zone before the next — do not interleave distant areas.
      orderedStops = optimizeZoneAwareRoute({
        depot: startPoint,
        stops,
        costMatrix,
        distanceMatrixKm,
        durationMatrixMin,
      });
    } else if (orderMode === 'saw') {
      orderedStops = sortStopsBySaw(stops);
    } else {
      orderedStops = nearestNeighborOrder(startPoint, stops);
    }

    const stopLonLat = orderedStops.map((s) => [s.lon, s.lat]);
    const waypointsLonLat = [startLonLat, ...stopLonLat];

    try {
      if (orderMode === 'travel' && stopLonLat.length >= 2) {
        const trip = await osrmDrivingTrip(waypointsLonLat, { roundtrip: false, destination: 'any' });
        if (trip.waypoints?.length > 1) {
          const reordered = [...trip.waypoints]
            .map((wp, inputIndex) => ({ inputIndex, order: wp.waypoint_index ?? inputIndex }))
            .sort((a, b) => a.order - b.order)
            .filter((w) => w.inputIndex > 0)
            .map((w) => orderedStops[w.inputIndex - 1]);
          if (reordered.length === orderedStops.length) {
            orderedStops = reordered;
          }
        }
        osrmResult = trip.positions?.length
          ? { ...trip, provider: 'osrm' }
          : await osrmDrivingRouteReliable(
            [startLonLat, ...orderedStops.map((s) => [s.lon, s.lat])],
            { timeoutMs: 12000 }
          );
        optimizer = 'travel';
      } else {
        osrmResult = await osrmDrivingRouteReliable(waypointsLonLat, { timeoutMs: 12000 });
      }
    } catch (err) {
      osrmError = err.message || 'Road network unavailable';
      osrmResult = {
        positions: [],
        distanceKm: null,
        durationMin: null,
        provider: 'osrm-unavailable',
      };
    }

    const orderedWithIndex = orderedStops.map((stop, i) => {
      const publishedSeq = Number(stop.route_sequence);
      const routeIndex = orderMode === 'published' && Number.isFinite(publishedSeq) && publishedSeq > 0
        ? publishedSeq
        : (i + 1);
      return {
        ...stop,
        routeIndex,
        route_sequence: routeIndex,
        sawRank: stop.rank ?? stop.sawRank ?? null,
        sawScore: stop.score ?? stop.sawScore ?? null,
      };
    });

    return res.status(200).json({
      success: true,
      data: {
        orderMode: optimizer,
        depot: {
          name: startPoint.name,
          address: startPoint.address,
          latitude: startPoint.lat,
          longitude: startPoint.lon,
        },
        orderedStops: orderedWithIndex,
        road: {
          positions: osrmResult.positions || [],
          distanceKm: osrmResult.distanceKm,
          durationMin: osrmResult.durationMin,
          provider: osrmError ? 'osrm-unavailable' : (osrmResult.provider || 'osrm'),
          error: osrmError,
        },
        skippedStops,
      },
    });
  } catch (error) {
    console.error('[Collector] POST /route/driving error:', error);
    return res.status(500).json({ success: false, message: 'Failed to build driving route.' });
  }
});

// ──────────────────────────────────────────────────────────────────────────────
// GET /api/collector/payments
// Returns all collection_payment rows for the logged-in collector.
// ──────────────────────────────────────────────────────────────────────────────
const COLLECTION_PAYMENT_SELECT = `
  SELECT
    cp.collectionpayment_id,
    cp.customer_id,
    c.customer_code,
    COALESCE(NULLIF(CONCAT_WS(' ', c.first_name, c.middle_name, c.last_name), ''), 'Customer') AS customer_name,
    cp.collector_id,
    COALESCE(NULLIF(CONCAT_WS(' ', u.first_name, u.last_name), ''), 'Collector') AS collector_name,
    cp.branch_id,
    b.name AS branch_name,
    cp.payment_method_id,
    COALESCE(pm.method_name, '—') AS payment_method,
    dr.receipts_id,
    COALESCE(dr.receipt_number, cp.receipt_number) AS receipt_number,
    cp.amount,
    cp.payment_date,
    cp.payment_time,
    cp.status,
    cp.notes,
    cp.reference_number,
    cp.created_at,
    cp.updated_at
  FROM collection_payment cp
  JOIN customers c   ON c.customer_id = cp.customer_id
  JOIN users u       ON u.id          = cp.collector_id
  JOIN branches b    ON b.id          = cp.branch_id
  LEFT JOIN payment_methods pm ON pm.payment_method_id = cp.payment_method_id
  LEFT JOIN digital_receipts dr ON dr.collection_id = cp.collectionpayment_id
`;

async function loadPaymentAllocations(pool, collectionPaymentId) {
  try {
    const result = await pool.query(
      `SELECT
         ch.credit_id,
         ch.sales_id,
         si.invoice_number,
         ch.payment_amount::float AS applied_amount,
         ch.previous_balance::float AS previous_balance,
         ch.remaining_balance::float AS remaining_balance,
         ch.payment_status
       FROM credit_history ch
       LEFT JOIN sales_invoices si ON si.sales_invoices_id = ch.sales_id
       WHERE ch.collection_id = $1
       ORDER BY ch.credit_id ASC`,
      [collectionPaymentId]
    );
    return result.rows;
  } catch {
    return [];
  }
}

function summarizeBalances(allocations) {
  if (!allocations.length) {
    return { previous_balance: null, remaining_balance: null };
  }
  return {
    previous_balance: Number(allocations[0].previous_balance),
    remaining_balance: Number(allocations[allocations.length - 1].remaining_balance),
  };
}

router.get('/payments', async (req, res) => {
  const pool = req.app.locals.pool;
  const userId = req.currentUser.id;

  try {
    const result = await pool.query(
      `${COLLECTION_PAYMENT_SELECT}
       WHERE cp.collector_id = $1
       ORDER BY cp.payment_date DESC, cp.payment_time DESC, cp.collectionpayment_id DESC`,
      [userId]
    );

    return res.status(200).json({
      success: true,
      data: result.rows,
      count: result.rows.length,
    });
  } catch (error) {
    console.error('[Collector] GET /payments error:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to fetch collection payments',
    });
  }
});

// ──────────────────────────────────────────────────────────────────────────────
// GET /api/collector/payments/:id
// ──────────────────────────────────────────────────────────────────────────────
router.get('/payments/:id', async (req, res) => {
  const pool = req.app.locals.pool;
  const userId = req.currentUser.id;
  const id = Number(req.params.id);

  if (!Number.isFinite(id)) {
    return res.status(400).json({ success: false, message: 'Invalid payment ID.' });
  }

  try {
    const result = await pool.query(
      `${COLLECTION_PAYMENT_SELECT}
       WHERE cp.collectionpayment_id = $1 AND cp.collector_id = $2`,
      [id, userId]
    );

    if (!result.rows.length) {
      return res.status(404).json({ success: false, message: 'Collection payment not found.' });
    }

    const payment = result.rows[0];
    const allocations = await loadPaymentAllocations(pool, payment.collectionpayment_id);
    const balances = summarizeBalances(allocations);

    return res.status(200).json({
      success: true,
      data: {
        ...payment,
        previous_balance: balances.previous_balance,
        remaining_balance: balances.remaining_balance,
        allocations,
      },
    });
  } catch (error) {
    console.error('[Collector] GET /payments/:id error:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to fetch collection payment',
    });
  }
});

// ──────────────────────────────────────────────────────────────────────────────
// GET /api/collector/field-visits/today
// ──────────────────────────────────────────────────────────────────────────────
router.get('/field-visits/today', async (req, res) => {
  const pool = req.app.locals.pool;
  const userId = req.currentUser.id;

  try {
    // Today = work list. Past Pending leftovers from expired cover books are BM handoff
    // items for the primary — do not keep them on the covering collector's today list.
    const result = await pool.query(
      `SELECT
         fv.visit_id,
         fv.customer_id,
         fv.visit_type,
         fv.scheduled_date,
         fv.status,
         fv.visit_outcome,
         fv.visit_remarks,
         fv.visited_at,
         fv.updated_at,
         COALESCE(NULLIF(CONCAT_WS(' ', c.first_name, c.last_name), ''), 'Customer') AS customer_name
       FROM field_visits fv
       JOIN customers c ON c.customer_id = fv.customer_id
       WHERE fv.user_id = $1
         AND (
           fv.scheduled_date = (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Manila')::date
           OR (
             fv.status = 'Pending'
             AND fv.scheduled_date <= (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Manila')::date
             AND c.account_manager_id = $1
           )
         )
       ORDER BY fv.scheduled_date DESC, fv.status DESC, fv.visit_id ASC`,
      [userId]
    );

    return res.status(200).json({ success: true, data: result.rows, count: result.rows.length });
  } catch (error) {
    console.error('[Collector] GET /field-visits/today error:', error);
    return res.status(500).json({ success: false, message: 'Failed to fetch today\'s visits.' });
  }
});

// ──────────────────────────────────────────────────────────────────────────────
// POST /api/collector/field-visits/outcome
// Records a visit completion outcome (e.g. No Payment, Customer Unavailable,
// Rescheduled, Other) separately from visit status (Pending / Completed).
// ──────────────────────────────────────────────────────────────────────────────
const VALID_VISIT_OUTCOMES = new Set([
  'Collected',
  'Partial',
  'Early Settlement',
  'Promise to Pay',
  'No Payment',
  'Customer Unavailable',
  'Rescheduled',
  'Other',
]);

router.post('/field-visits/outcome', async (req, res) => {
  const pool = req.app.locals.pool;
  const userId = req.currentUser.id;
  const visitId = req.body.visit_id != null ? Number(req.body.visit_id) : null;
  const customerId = req.body.customer_id != null ? Number(req.body.customer_id) : null;
  const scheduledDate = parseScheduledDate(req.body.scheduled_date) || manilaDateString();
  const outcome = String(req.body.outcome || '').trim();
  const remarks = req.body.remarks != null ? String(req.body.remarks).trim() : '';
  const { cancelSpotCashSaleForUnpaidVisit } = await import('../lib/spotCashPayment.js');
  const { publishStockAlerts } = await import('../lib/operationalNotifications.js');

  const leaveGate = await rejectIfConfirmedUnavailable(pool, {
    collectorId: userId,
    branchId: req.currentUser.branchId,
    workDate: scheduledDate,
  });
  if (leaveGate.blocked) {
    return res.status(409).json({ success: false, message: leaveGate.message });
  }

  if (!VALID_VISIT_OUTCOMES.has(outcome)) {
    return res.status(400).json({
      success: false,
      message: 'Select a valid visit outcome (Collected, Partial, Early Settlement, Promise to Pay, No Payment, Customer Unavailable, Rescheduled, or Other).',
    });
  }
  if (outcome === 'Other' && !remarks) {
    return res.status(400).json({
      success: false,
      message: 'Remarks are required when selecting Other as the visit outcome.',
    });
  }

  const rescheduleDateRaw = req.body.reschedule_date != null
    ? String(req.body.reschedule_date).trim().slice(0, 10)
    : '';
  if (outcome === 'Rescheduled') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(rescheduleDateRaw)) {
      return res.status(400).json({
        success: false,
        message: 'Choose a reschedule date (YYYY-MM-DD) after this visit\'s scheduled date.',
      });
    }
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    let visitRow = null;
    if (Number.isFinite(visitId) && visitId > 0) {
      const r = await client.query(
        `SELECT visit_id, customer_id, status, visit_outcome, scheduled_date::text AS scheduled_date,
                sales_invoice_id
         FROM field_visits
         WHERE visit_id = $1 AND user_id = $2
         LIMIT 1
         FOR UPDATE`,
        [visitId, userId]
      );
      visitRow = r.rows[0] || null;
    } else if (Number.isFinite(customerId) && customerId > 0) {
      const r = await client.query(
        `SELECT visit_id, customer_id, status, visit_outcome, scheduled_date::text AS scheduled_date,
                sales_invoice_id
         FROM field_visits
         WHERE user_id = $1 AND customer_id = $2 AND visit_type = 'Collection'
           AND scheduled_date = $3::date
         ORDER BY visit_id DESC
         LIMIT 1
         FOR UPDATE`,
        [userId, customerId, scheduledDate]
      );
      visitRow = r.rows[0] || null;
    }

    if (!visitRow) {
      await client.query('ROLLBACK');
      return res.status(404).json({
        success: false,
        message: 'Assigned visit not found for this customer on the selected route date.',
      });
    }

    if (String(visitRow.status || '') === 'Completed') {
      await client.query('ROLLBACK');
      return res.status(409).json({
        success: false,
        message: visitRow.visit_outcome
          ? `This visit is already marked Completed (${visitRow.visit_outcome}).`
          : 'This visit is already marked Completed.',
      });
    }

    const visitScheduled = String(visitRow.scheduled_date || scheduledDate).slice(0, 10);
    if (outcome === 'Rescheduled' && !(rescheduleDateRaw > visitScheduled)) {
      await client.query('ROLLBACK');
      return res.status(400).json({
        success: false,
        message: 'Reschedule date must be after this visit\'s scheduled date.',
      });
    }

    // Spot Cash Cash pickup: unpaid close cancels the sale (same-day settle-or-gone).
    let cancelledSale = null;
    if (visitRow.sales_invoice_id && outcome === 'Rescheduled') {
      await client.query('ROLLBACK');
      return res.status(400).json({
        success: false,
        message: 'Spot Cash pickups cannot be rescheduled. Collect in full today or cancel the sale with No Payment.',
      });
    }
    const unpaidSpotOutcomes = new Set(['No Payment', 'Customer Unavailable', 'Other']);
    if (visitRow.sales_invoice_id && unpaidSpotOutcomes.has(outcome)) {
      cancelledSale = await cancelSpotCashSaleForUnpaidVisit(client, {
        visitId: visitRow.visit_id,
        actorUserId: userId,
        reason: remarks || `${outcome} on Spot Cash pickup day — sale cancelled.`,
      });
    }

    const updated = await client.query(
      `UPDATE field_visits
       SET status = 'Completed',
           visit_outcome = $2,
           visit_remarks = $3,
           visited_at = COALESCE(visited_at, CURRENT_TIMESTAMP),
           updated_at = CURRENT_TIMESTAMP
       WHERE visit_id = $1
       RETURNING visit_id, customer_id, scheduled_date::text AS scheduled_date, status, visit_outcome, visit_remarks, visited_at`,
      [visitRow.visit_id, outcome, remarks || null]
    );

    let rebooked = null;
    if (outcome === 'Rescheduled') {
      const conflict = await client.query(
        `SELECT visit_id, user_id, status
         FROM field_visits
         WHERE customer_id = $1
           AND visit_type = 'Collection'
           AND scheduled_date = $2::date
           AND sales_invoice_id IS NULL
           AND status IN ('Pending', 'Completed')
         LIMIT 1`,
        [visitRow.customer_id, rescheduleDateRaw]
      );
      if (conflict.rows.length) {
        await client.query('ROLLBACK');
        return res.status(409).json({
          success: false,
          message: `Cannot reschedule — this customer already has a Collection visit on ${rescheduleDateRaw}.`,
          data: { completed: updated.rows[0], conflict: conflict.rows[0] },
        });
      }
      const ins = await client.query(
        `INSERT INTO field_visits (customer_id, user_id, visit_type, scheduled_date, status, sales_invoice_id)
         VALUES ($1, $2, 'Collection', $3::date, 'Pending', NULL)
         RETURNING visit_id, customer_id, scheduled_date::text AS scheduled_date, status`,
        [visitRow.customer_id, userId, rescheduleDateRaw]
      );
      rebooked = ins.rows[0];
    }

    await client.query('COMMIT');
    if (cancelledSale?.stockAlerts?.length) {
      try {
        await publishStockAlerts(pool, cancelledSale.stockAlerts);
      } catch (alertErr) {
        console.warn('[Collector] spot cash cancel stock alerts:', alertErr.message);
      }
    }
    const completedVisit = updated.rows[0];
    try {
      await notifyRouteCompletedIfDone(pool, {
        collectorId: userId,
        branchId: req.currentUser.branchId,
        scheduledDate: completedVisit?.scheduled_date || visitScheduled,
        collectorName: req.currentUser.fullName || req.currentUser.name || null,
      });
    } catch (notifyErr) {
      console.warn('[Collector] route-complete notify skipped:', notifyErr.message);
    }
    return res.status(200).json({
      success: true,
      message: cancelledSale?.invoiceNumber
        ? `Spot Cash sale ${cancelledSale.invoiceNumber} cancelled — not collected in full today.`
        : (rebooked
          ? `Visit marked Completed (Rescheduled). New Pending stop created for ${rescheduleDateRaw}.`
          : `Visit marked Completed (${outcome}).`),
      data: {
        ...completedVisit,
        rebooked_visit: rebooked,
        cancelled_sale: cancelledSale
          ? {
            invoice_id: cancelledSale.invoiceId,
            invoice_number: cancelledSale.invoiceNumber,
          }
          : null,
      },
    });
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch { /* ignore */ }
    if (error?.name === 'ApplyError') {
      return res.status(error.status || 400).json({ success: false, message: error.message });
    }
    console.error('[Collector] POST /field-visits/outcome error:', error);
    return res.status(500).json({ success: false, message: 'Failed to record visit outcome.' });
  } finally {
    client.release();
  }
});

// ──────────────────────────────────────────────────────────────────────────────
// GET /api/collector/field-reports
// ──────────────────────────────────────────────────────────────────────────────
router.get('/field-reports', async (req, res) => {
  const pool = req.app.locals.pool;
  const userId = req.currentUser.id;

  try {
    const result = await pool.query(
      `SELECT ${COLLECTOR_FAR_SELECT},
              'report'::text AS source_type
       FROM field_activity_reports far
       LEFT JOIN field_visits fv ON fv.visit_id = far.visit_id
       LEFT JOIN customers c ON c.customer_id = COALESCE(far.customer_id, fv.customer_id)
       LEFT JOIN users u ON u.id = far.user_id
       WHERE far.user_id = $1
       ORDER BY far.created_at DESC
       LIMIT 100`,
      [userId]
    );

    // Closed unpaid stops with no FAR yet still belong on Visit Outcomes
    // (keeps Today's Route ↔ history connected when only visit_outcome was set).
    const orphans = await pool.query(
      `SELECT
         NULL::int AS report_id,
         fv.visit_id,
         fv.customer_id,
         CASE
           WHEN fv.visit_outcome = 'Customer Unavailable' THEN 'Customer Not Available'
           WHEN fv.visit_outcome = 'No Payment' THEN 'No Payment'
           ELSE COALESCE(fv.visit_outcome, 'No Payment')
         END AS activity_type,
         NULL::text AS severity,
         fv.visit_remarks AS remarks,
         'Synced'::text AS sync_status,
         NULL::text AS photo,
         COALESCE(fv.visited_at, fv.updated_at, fv.created_at) AS created_at,
         NULL::text AS promise_date,
         NULL::numeric AS promised_amount,
         NULL::text AS next_visit_date,
         NULL::text AS follow_up_reason,
         NULL::int AS not_available_count,
         NULL::text AS follow_up_status,
         fv.scheduled_date,
         fv.visit_type,
         fv.status AS visit_status,
         fv.visit_outcome,
         COALESCE(NULLIF(CONCAT_WS(' ', c.first_name, c.last_name), ''), 'Customer') AS customer_name,
         COALESCE(NULLIF(CONCAT_WS(' ', u.first_name, u.last_name), ''), 'Collector') AS collector_name,
         'visit'::text AS source_type
       FROM field_visits fv
       LEFT JOIN customers c ON c.customer_id = fv.customer_id
       LEFT JOIN users u ON u.id = fv.user_id
       WHERE fv.user_id = $1
         AND fv.visit_type = 'Collection'
         AND fv.status = 'Completed'
         AND fv.visit_outcome IN ('No Payment', 'Customer Unavailable')
         AND NOT EXISTS (
           SELECT 1 FROM field_activity_reports far
           WHERE far.visit_id = fv.visit_id
         )
       ORDER BY COALESCE(fv.visited_at, fv.updated_at, fv.created_at) DESC
       LIMIT 100`,
      [userId]
    );

    const merged = [...result.rows, ...orphans.rows].sort((a, b) => {
      const aTime = new Date(a.created_at || 0).getTime();
      const bTime = new Date(b.created_at || 0).getTime();
      return bTime - aTime;
    }).slice(0, 100);

    return res.status(200).json({ success: true, data: merged, count: merged.length });
  } catch (error) {
    console.error('[Collector] GET /field-reports error:', error);
    return res.status(500).json({ success: false, message: 'Failed to fetch field activity reports.' });
  }
});

// ──────────────────────────────────────────────────────────────────────────────
// GET /api/collector/field-reports/visit/:visitId
// Prefer linked FAR; otherwise return closed unpaid visit as a visit-outcome row.
// ──────────────────────────────────────────────────────────────────────────────
router.get('/field-reports/visit/:visitId', async (req, res) => {
  const pool = req.app.locals.pool;
  const userId = req.currentUser.id;
  const visitId = Number(req.params.visitId);

  if (!Number.isFinite(visitId) || visitId <= 0) {
    return res.status(400).json({ success: false, message: 'Invalid visit id.' });
  }

  try {
    const report = await pool.query(
      `SELECT ${COLLECTOR_FAR_SELECT},
              'report'::text AS source_type
       FROM field_activity_reports far
       LEFT JOIN field_visits fv ON fv.visit_id = far.visit_id
       LEFT JOIN customers c ON c.customer_id = COALESCE(far.customer_id, fv.customer_id)
       LEFT JOIN users u ON u.id = far.user_id
       WHERE far.visit_id = $1 AND far.user_id = $2
       ORDER BY far.created_at DESC
       LIMIT 1`,
      [visitId, userId]
    );

    if (report.rows.length) {
      return res.status(200).json({ success: true, data: report.rows[0] });
    }

    const visit = await pool.query(
      `SELECT
         NULL::int AS report_id,
         fv.visit_id,
         fv.customer_id,
         CASE
           WHEN fv.visit_outcome = 'Customer Unavailable' THEN 'Customer Not Available'
           WHEN fv.visit_outcome = 'No Payment' THEN 'No Payment'
           ELSE COALESCE(fv.visit_outcome, 'No Payment')
         END AS activity_type,
         NULL::text AS severity,
         fv.visit_remarks AS remarks,
         'Synced'::text AS sync_status,
         NULL::text AS photo,
         COALESCE(fv.visited_at, fv.updated_at, fv.created_at) AS created_at,
         NULL::text AS promise_date,
         NULL::numeric AS promised_amount,
         NULL::text AS next_visit_date,
         NULL::text AS follow_up_reason,
         NULL::int AS not_available_count,
         NULL::text AS follow_up_status,
         fv.scheduled_date,
         fv.visit_type,
         fv.status AS visit_status,
         fv.visit_outcome,
         COALESCE(NULLIF(CONCAT_WS(' ', c.first_name, c.last_name), ''), 'Customer') AS customer_name,
         COALESCE(NULLIF(CONCAT_WS(' ', u.first_name, u.last_name), ''), 'Collector') AS collector_name,
         'visit'::text AS source_type
       FROM field_visits fv
       LEFT JOIN customers c ON c.customer_id = fv.customer_id
       LEFT JOIN users u ON u.id = fv.user_id
       WHERE fv.visit_id = $1
         AND fv.user_id = $2
         AND fv.visit_type = 'Collection'
         AND fv.status = 'Completed'
         AND fv.visit_outcome IN ('No Payment', 'Customer Unavailable')`,
      [visitId, userId]
    );

    if (!visit.rows.length) {
      return res.status(404).json({ success: false, message: 'Visit outcome not found.' });
    }

    return res.status(200).json({ success: true, data: visit.rows[0] });
  } catch (error) {
    console.error('[Collector] GET /field-reports/visit/:visitId error:', error);
    return res.status(500).json({ success: false, message: 'Failed to fetch visit outcome.' });
  }
});

// GET /api/collector/field-reports/:id
// ──────────────────────────────────────────────────────────────────────────────
router.get('/field-reports/:id', async (req, res) => {
  const pool = req.app.locals.pool;
  const userId = req.currentUser.id;
  const reportId = Number(req.params.id);

  if (!Number.isFinite(reportId) || reportId <= 0) {
    return res.status(400).json({ success: false, message: 'Invalid report id.' });
  }

  try {
    const result = await pool.query(
      `SELECT ${COLLECTOR_FAR_SELECT},
              'report'::text AS source_type
       FROM field_activity_reports far
       LEFT JOIN field_visits fv ON fv.visit_id = far.visit_id
       LEFT JOIN customers c ON c.customer_id = COALESCE(far.customer_id, fv.customer_id)
       LEFT JOIN users u ON u.id = far.user_id
       WHERE far.report_id = $1 AND far.user_id = $2`,
      [reportId, userId]
    );

    if (!result.rows.length) {
      return res.status(404).json({ success: false, message: 'Report not found.' });
    }

    return res.status(200).json({ success: true, data: result.rows[0] });
  } catch (error) {
    console.error('[Collector] GET /field-reports/:id error:', error);
    return res.status(500).json({ success: false, message: 'Failed to fetch field activity report.' });
  }
});

// ──────────────────────────────────────────────────────────────────────────────
// POST /api/collector/field-reports
// ──────────────────────────────────────────────────────────────────────────────
router.post('/field-reports', async (req, res) => {
  const pool = req.app.locals.pool;
  const userId = req.currentUser.id;
  const {
    visit_id,
    activity_type,
    remarks,
    photo,
    severity,
    promise_date,
    promised_amount,
    refusal_reason_id,
  } = req.body;
  const photoValue = typeof photo === 'string' ? photo.trim() : '';
  const activity = String(activity_type || '').trim();
  const remarksText = String(remarks || '').trim();

  if (!visit_id || !activity || !remarksText) {
    return res.status(400).json({
      success: false,
      message: 'visit_id, activity_type, and remarks are required.',
    });
  }

  if (!COLLECTOR_ACTIVITY_TYPES.includes(activity)) {
    return res.status(400).json({
      success: false,
      message: 'activity_type is not a supported collector outcome.',
    });
  }

  if (remarksText.length > 4000) {
    return res.status(400).json({
      success: false,
      message: 'remarks must be 4000 characters or fewer.',
    });
  }

  const incident = isIncidentActivity(activity);
  const normalizedSeverity = normalizeCollectorSeverity(severity);
  if (incident && !normalizedSeverity) {
    return res.status(400).json({
      success: false,
      message: 'severity is required for incident/issue activities.',
    });
  }
  if (!incident && severity != null && String(severity).trim() !== '') {
    return res.status(400).json({
      success: false,
      message: 'severity is only allowed for incident/issue activities.',
    });
  }

  const photoOptional = activity === 'Promise to Pay';
  if (!photoOptional && !photoValue) {
    return res.status(400).json({
      success: false,
      message: 'photo is required.',
    });
  }

  if (photoValue && !photoValue.startsWith('data:image/')) {
    return res.status(400).json({
      success: false,
      message: 'photo must be a valid image upload.',
    });
  }

  if (photoValue && photoValue.length > 900_000) {
    return res.status(400).json({
      success: false,
      message: 'photo is too large. Use a smaller image.',
    });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const visitCheck = await client.query(
      `SELECT fv.visit_id, fv.customer_id, fv.status, fv.visit_outcome,
              fv.sales_invoice_id,
              fv.scheduled_date::text AS scheduled_date,
              c.customer_code,
              TRIM(CONCAT_WS(' ', c.first_name, c.last_name)) AS customer_name
       FROM field_visits fv
       JOIN customers c ON c.customer_id = fv.customer_id
       WHERE fv.visit_id = $1 AND fv.user_id = $2
       FOR UPDATE`,
      [Number(visit_id), userId]
    );

    if (!visitCheck.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ success: false, message: 'Visit not found for this collector.' });
    }

    const visitRow = visitCheck.rows[0];
    if (String(visitRow.status || '') === 'Completed') {
      await client.query('ROLLBACK');
      return res.status(409).json({
        success: false,
        message: visitRow.visit_outcome
          ? `This visit is already marked Completed (${visitRow.visit_outcome}).`
          : 'This visit is already marked Completed.',
      });
    }

    const customerId = visitRow.customer_id;
    const balRes = await client.query(
      `SELECT outstanding_balance FROM customer_activity WHERE customer_id = $1`,
      [customerId]
    );
    const outstanding = Number(balRes.rows[0]?.outstanding_balance) || 0;

    const {
      planFollowUpForOutcome,
      bumpNotAvailableCounter,
      supersedeOpenFollowUps,
    } = await import('../lib/collectionFollowUp.js');
    const plan = await planFollowUpForOutcome(client, {
      branchId: req.currentUser.branchId,
      customerId,
      activityType: activity,
      refusalReasonId: refusal_reason_id || null,
      promiseDate: promise_date || null,
      promisedAmount: promised_amount != null ? Number(promised_amount) : null,
      outstanding,
    });
    if (!plan.ok) {
      await client.query('ROLLBACK');
      return res.status(400).json({ success: false, message: plan.message });
    }

    if (plan.bumpNotAvailable) {
      await bumpNotAvailableCounter(client, customerId, visitRow.sales_invoice_id || null);
    }

    if (plan.followUpReason) {
      await supersedeOpenFollowUps(client, customerId);
    }

    const excludedCollectorId = plan.excludeRecorder ? userId : null;
    const result = await client.query(
      `INSERT INTO field_activity_reports
         (visit_id, customer_id, user_id, activity_type, severity, remarks, photo, sync_status,
          promise_date, promised_amount, next_visit_date, follow_up_reason, not_available_count,
          follow_up_status, sales_invoice_id, excluded_collector_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'Synced',
               $8::date, $9, $10::date, $11, $12, $13, $14, $15)
       RETURNING report_id, visit_id, customer_id, activity_type, severity, remarks, photo, sync_status,
                 created_at, promise_date::text AS promise_date, promised_amount,
                 next_visit_date::text AS next_visit_date, follow_up_reason, not_available_count,
                 follow_up_status, excluded_collector_id`,
      [
        Number(visit_id),
        customerId,
        userId,
        activity,
        incident ? normalizedSeverity : null,
        remarksText,
        photoValue || null,
        plan.promiseDate,
        plan.promisedAmount,
        plan.nextVisitDate,
        plan.followUpReason,
        plan.notAvailableCount,
        plan.followUpStatus || 'open',
        visitRow.sales_invoice_id || null,
        excludedCollectorId,
      ]
    );

    await client.query('COMMIT');
    const report = result.rows[0];
    report.follow_up_toast = plan.toastMessage || null;

    // Exception desk: safety/location only. Refused/Dispute live on Collector Dispatch (notify only).
    if (incident && FAR_ALERT_ACTIVITIES.has(activity) && req.currentUser?.branchId != null) {
      try {
        const {
          upsertOpenOperationalAlert,
          buildFieldIncidentAlertMessage,
        } = await import('../lib/operationalAlerts.js');
        const customerLabel = String(visitRow.customer_name || '').trim() || `Customer #${customerId}`;
        const customerCode = String(visitRow.customer_code || '').trim() || null;
        const workDate = String(visitRow.scheduled_date || '').slice(0, 10) || null;
        const collectorName = [
          req.currentUser.firstName,
          req.currentUser.lastName,
        ].filter(Boolean).join(' ').trim()
          || req.currentUser.fullName
          || req.currentUser.email
          || 'Collector';
        let linkPath = `field-activity-reports/${report.report_id}`;
        // If this customer already has an open Needs-decision follow-up, one desk — Dispatch.
        try {
          const openDecision = await pool.query(
            `SELECT 1
             FROM field_activity_reports far
             WHERE far.customer_id = $1
               AND far.follow_up_status = 'open'
               AND far.follow_up_reason IN ('bm_review', 'dispute_hold')
               AND COALESCE(far.is_superseded, FALSE) = FALSE
             LIMIT 1`,
            [customerId]
          );
          if (openDecision.rows.length) {
            linkPath = 'field-operations/collectors?desk=needs_decision';
          }
        } catch { /* keep FAR detail link */ }
        await upsertOpenOperationalAlert(pool, {
          branchId: req.currentUser.branchId,
          alertType: 'Field Incident',
          severity: mapIncidentSeverity(normalizedSeverity),
          title: `${activity}: ${customerLabel}`.slice(0, 200),
          message: buildFieldIncidentAlertMessage({
            remarks: remarksText,
            collectorName,
            customerCode,
            workDate,
            hasPhoto: Boolean(photoValue),
            reportId: report.report_id,
            customerId,
          }),
          sourceKey: `far:${report.report_id}`,
          entityType: 'field_report',
          entityId: report.report_id,
          linkPath,
        });
      } catch (alertErr) {
        console.error('[Collector] FAR operational alert:', alertErr.message);
      }
    }

    // Inbox notify Branch Managers at save time (does not rely on UI).
    if (req.currentUser?.branchId != null) {
      try {
        const { notifyBranchManagersOfFieldOutcome } = await import('../lib/fieldOutcomeNotifications.js');
        const { FOLLOW_UP: FU } = await import('../lib/collectionFollowUp.js');
        let customerName = null;
        let customerCode = null;
        try {
          const cust = await pool.query(
            `SELECT customer_code,
                    COALESCE(NULLIF(TRIM(CONCAT_WS(' ', first_name, middle_name, last_name)), ''), 'Customer')
                      AS customer_name
             FROM customers WHERE customer_id = $1`,
            [customerId]
          );
          customerName = cust.rows[0]?.customer_name || null;
          customerCode = cust.rows[0]?.customer_code || null;
        } catch {
          /* ignore label lookup */
        }
        const collectorName = [
          req.currentUser.firstName,
          req.currentUser.lastName,
        ].filter(Boolean).join(' ').trim()
          || req.currentUser.fullName
          || req.currentUser.email
          || 'Collector';
        const escalatedToBmQueue = plan.followUpReason === FU.BM_REVIEW
          || plan.followUpReason === FU.DISPUTE_HOLD;
        await notifyBranchManagersOfFieldOutcome(pool, {
          branchId: req.currentUser.branchId,
          reportId: report.report_id,
          customerId,
          customerName,
          customerCode,
          collectorName,
          activityType: activity,
          followUpReason: plan.followUpReason,
          remarks: remarksText,
          escalatedToBmQueue,
        });
      } catch (notifyErr) {
        console.error('[Collector] FAR BM notification:', notifyErr.message);
      }
    }

    const followToast = report.follow_up_toast;
    return res.status(201).json({
      success: true,
      message: incident
        ? 'Incident recorded. Your Branch Manager can review escalations from Visit Outcomes.'
        : followToast
          ? `Visit outcome recorded. ${followToast}`
          : 'Visit outcome recorded. Stop closed — no Branch Manager approval required.',
      data: report,
    });
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      /* ignore */
    }
    console.error('[Collector] POST /field-reports error:', error);
    return res.status(500).json({ success: false, message: 'Failed to submit field activity report.' });
  } finally {
    client.release();
  }
});

// ──────────────────────────────────────────────────────────────────────────────
// GET /api/collector/receipts
// Returns all digital_receipts for the logged-in collector with full joins.
// ──────────────────────────────────────────────────────────────────────────────
router.get('/receipts', async (req, res) => {
  const pool = req.app.locals.pool;
  const userId = req.currentUser.id;

  try {
    const result = await pool.query(
      `SELECT
         dr.receipts_id,
         dr.collection_id,
         cp.receipt_number       AS collection_receipt_number,
         dr.receipt_number,
         dr.receipt_date,
         dr.generated_by,
         COALESCE(NULLIF(CONCAT_WS(' ', u.first_name, u.last_name), ''), 'Collector') AS generated_by_name,
         cp.amount,
         cp.payment_date,
         cp.payment_time,
         cp.status               AS payment_status,
         cp.customer_id,
         COALESCE(NULLIF(CONCAT_WS(' ', c.first_name, c.last_name), ''), 'Customer') AS customer_name,
         b.name                  AS branch_name,
         COALESCE(pm.method_name, '—') AS payment_method
       FROM digital_receipts dr
       JOIN collection_payment cp ON cp.collectionpayment_id = dr.collection_id
       JOIN users u               ON u.id                    = dr.generated_by
       JOIN customers c           ON c.customer_id           = cp.customer_id
       JOIN branches b            ON b.id                    = cp.branch_id
       LEFT JOIN payment_methods pm ON pm.payment_method_id  = cp.payment_method_id
       WHERE dr.generated_by = $1
       ORDER BY dr.receipt_date DESC, dr.receipts_id DESC`,
      [userId]
    );

    return res.status(200).json({
      success: true,
      data: result.rows,
      count: result.rows.length,
    });
  } catch (error) {
    console.error('[Collector] GET /receipts error:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to fetch digital receipts',
    });
  }
});

// ──────────────────────────────────────────────────────────────────────────────
// GET /api/collector/receipts/:id
// Returns a single ipt by receipts_id.
// ──────────────────────────────────────────────────────────────────────────────
router.get('/receipts/:id', async (req, res) => {
  const pool = req.app.locals.pool;
  const userId = req.currentUser.id;
  const id = Number(req.params.id);

  if (!Number.isFinite(id)) {
    return res.status(400).json({ success: false, message: 'Invalid receipt ID.' });
  }

  try {
    const result = await pool.query(
      `SELECT
         dr.receipts_id,
         dr.collection_id,
         dr.receipt_number,
         dr.receipt_date,
         dr.generated_by,
         COALESCE(NULLIF(CONCAT_WS(' ', u.first_name, u.last_name), ''), 'Collector') AS generated_by_name,
         cp.amount,
         cp.payment_date,
         cp.payment_time,
         cp.status               AS payment_status,
         cp.notes,
         cp.customer_id,
         c.customer_code,
         COALESCE(NULLIF(CONCAT_WS(' ', c.first_name, c.middle_name, c.last_name), ''), 'Customer') AS customer_name,
         c.address               AS customer_address,
         c.contact_phone         AS customer_phone,
         c.contact_person_phone  AS customer_contact_phone,
         b.name                  AS branch_name,
         COALESCE(pm.method_name, '—') AS payment_method
       FROM digital_receipts dr
       JOIN collection_payment cp ON cp.collectionpayment_id = dr.collection_id
       JOIN users u               ON u.id                    = dr.generated_by
       JOIN customers c           ON c.customer_id           = cp.customer_id
       JOIN branches b            ON b.id                    = cp.branch_id
       LEFT JOIN payment_methods pm ON pm.payment_method_id  = cp.payment_method_id
       WHERE dr.receipts_id = $1
         AND dr.generated_by = $2`,
      [id, userId]
    );

    if (!result.rows.length) {
      return res.status(404).json({ success: false, message: 'Receipt not found.' });
    }

    const receipt = result.rows[0];
    const allocations = await loadPaymentAllocations(pool, receipt.collection_id);
    const balances = summarizeBalances(allocations);

    return res.status(200).json({
      success: true,
      data: {
        ...receipt,
        previous_balance: balances.previous_balance,
        remaining_balance: balances.remaining_balance,
        allocations,
      },
    });
  } catch (error) {
    console.error('[Collector] GET /receipts/:id error:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to fetch receipt',
    });
  }
});

router.post('/receipts/:id/send', async (req, res) => {
  const pool = req.app.locals.pool;
  const userId = req.currentUser.id;
  const id = Number(req.params.id);
  if (!Number.isFinite(id)) {
    return res.status(400).json({ success: false, message: 'Invalid receipt ID.' });
  }
  try {
    const result = await pool.query(
      `SELECT dr.receipt_number, cp.amount, cp.status AS payment_status,
              c.user_id AS customer_user_id,
              COALESCE(NULLIF(CONCAT_WS(' ', c.first_name, c.last_name), ''), 'Customer') AS customer_name
       FROM digital_receipts dr
       JOIN collection_payment cp ON cp.collectionpayment_id = dr.collection_id
       JOIN customers c ON c.customer_id = cp.customer_id
       WHERE dr.receipts_id = $1 AND dr.generated_by = $2`,
      [id, userId]
    );
    if (!result.rows.length) {
      return res.status(404).json({ success: false, message: 'Receipt not found.' });
    }
    const receipt = result.rows[0];
    if (String(receipt.payment_status || '') !== 'Completed') {
      return res.status(400).json({
        success: false,
        message: 'Only completed payments can be sent to the customer.',
      });
    }
    if (!receipt.customer_user_id) {
      return res.status(400).json({
        success: false,
        message: `${receipt.customer_name} does not have a portal account, so the receipt cannot be sent.`,
      });
    }
    await insertUserNotification(pool, {
      userId: receipt.customer_user_id,
      title: `Receipt ${receipt.receipt_number}`,
      message: `Your collector sent receipt ${receipt.receipt_number} for PHP ${Number(receipt.amount).toFixed(2)}. Open Digital Receipts to view it.`,
      category: 'Receipt',
      relatedEntity: 'receipt',
      relatedId: receipt.collectionpayment_id || receipt.receipt_number,
    });
    return res.status(200).json({
      success: true,
      message: `Receipt ${receipt.receipt_number} sent to ${receipt.customer_name}.`,
    });
  } catch (error) {
    console.error('[Collector] POST /receipts/:id/send error:', error);
    return res.status(500).json({ success: false, message: 'Failed to send receipt.' });
  }
});

const UNSUCCESSFUL_VISIT_OUTCOMES = [
  'No Payment',
  'Customer Unavailable',
  'Rescheduled',
  'Other',
];
const UNSUCCESSFUL_FAR_ACTIVITIES = [
  'Customer Not Available',
  'Payment Dispute',
  'Customer Refused',
  'Safety / Aggression',
  'Location Issue',
];

// GET /api/collector/dashboard
router.get('/dashboard', async (req, res) => {
  const pool = req.app.locals.pool;
  const userId = req.currentUser.id;
  const branchId = req.currentUser.branchId;
  const { date } = manilaNow();

  try {
    const [
      todayPayments,
      visits,
      issueVisits,
      recentPayments,
      recentReports,
      nextStopRes,
    ] = await Promise.all([
      pool.query(
        `SELECT COUNT(*)::int AS count, COALESCE(SUM(amount), 0)::float AS total
         FROM collection_payment
         WHERE collector_id = $1
           AND payment_date = $2::date
           AND status = 'Completed'`,
        [userId, date]
      ),
      pool.query(
        `SELECT
           COUNT(*)::int AS total,
           COUNT(*) FILTER (WHERE status = 'Completed')::int AS completed,
           COUNT(*) FILTER (WHERE status IS DISTINCT FROM 'Completed')::int AS remaining
         FROM field_visits fv
         WHERE fv.user_id = $1
           AND fv.visit_type = 'Collection'
           AND fv.scheduled_date = $2::date`,
        [userId, date]
      ),
      pool.query(
        `SELECT COUNT(DISTINCT fv.visit_id)::int AS count
         FROM field_visits fv
         LEFT JOIN field_activity_reports far
           ON far.visit_id = fv.visit_id
          AND far.user_id = fv.user_id
         WHERE fv.user_id = $1
           AND fv.visit_type = 'Collection'
           AND fv.scheduled_date = $2::date
           AND (
             fv.visit_outcome = ANY($3::text[])
             OR far.activity_type = ANY($4::text[])
           )`,
        [userId, date, UNSUCCESSFUL_VISIT_OUTCOMES, UNSUCCESSFUL_FAR_ACTIVITIES]
      ),
      pool.query(
        `${COLLECTION_PAYMENT_SELECT}
         WHERE cp.collector_id = $1
         ORDER BY
           CASE WHEN cp.payment_date = $2::date THEN 0 ELSE 1 END,
           cp.payment_date DESC,
           cp.payment_time DESC,
           cp.collectionpayment_id DESC
         LIMIT 5`,
        [userId, date]
      ),
      pool.query(
        `SELECT
           far.report_id,
           far.activity_type,
           far.severity,
           far.remarks,
           far.created_at,
           COALESCE(far.customer_id, fv.customer_id) AS customer_id,
           c.customer_code,
           COALESCE(NULLIF(CONCAT_WS(' ', c.first_name, c.middle_name, c.last_name), ''), 'Customer') AS customer_name
         FROM field_activity_reports far
         LEFT JOIN field_visits fv ON fv.visit_id = far.visit_id
         LEFT JOIN customers c ON c.customer_id = COALESCE(far.customer_id, fv.customer_id)
         WHERE far.user_id = $1
         ORDER BY far.created_at DESC
         LIMIT 5`,
        [userId]
      ),
      pool.query(
        `SELECT
           fv.visit_id,
           fv.customer_id,
           fv.status,
           fv.visit_outcome,
           fv.scheduled_date::text AS scheduled_date,
           c.customer_code,
           COALESCE(NULLIF(CONCAT_WS(' ', c.first_name, c.middle_name, c.last_name), ''), 'Customer') AS customer_name,
           c.address,
           c.contact_phone,
           COALESCE(ca.outstanding_balance, 0)::float AS outstanding_balance,
           (
             SELECT TO_CHAR(MIN(si.due_date), 'YYYY-MM-DD')
             FROM sales_invoices si
             LEFT JOIN (
               SELECT sales_id, COALESCE(SUM(payment_amount), 0) AS paid
               FROM credit_history WHERE sales_id IS NOT NULL GROUP BY sales_id
             ) ip ON ip.sales_id = si.sales_invoices_id
             WHERE si.customer_id = c.customer_id
               AND si.status IN ('Confirmed', 'Pending Review')
               AND si.due_date IS NOT NULL
               AND COALESCE(ip.paid, 0) < si.total_amount
           ) AS earliest_due_date
         FROM field_visits fv
         JOIN customers c ON c.customer_id = fv.customer_id
         LEFT JOIN customer_activity ca ON ca.customer_id = c.customer_id
         WHERE fv.user_id = $1
           AND fv.visit_type = 'Collection'
           AND fv.scheduled_date = $2::date
           AND fv.status IS DISTINCT FROM 'Completed'
         ORDER BY fv.visit_id ASC
         LIMIT 1`,
        [userId, date]
      ),
    ]);

    const duty = await loadCollectorDutyStatus(pool, {
      collectorId: userId,
      branchId,
      workDate: date,
    });
    const coveringForRows = await loadActiveCoversForCoveringCollector(pool, {
      coveringCollectorId: userId,
      workDate: date,
    });
    const coveringFor = coveringForRows.map((row) => ({
      coverage_id: row.coverage_id,
      primary_collector_id: Number(row.primary_collector_id),
      primary_collector_name: row.primary_collector_name,
    }));

    const visitRow = visits.rows[0] || { total: 0, completed: 0, remaining: 0 };
    const rawRouteTotal = Number(visitRow.total || 0);
    const routeTotal = duty.unavailable ? 0 : rawRouteTotal;
    const routeCompleted = duty.unavailable ? 0 : Number(visitRow.completed || 0);
    const routeRemaining = duty.unavailable
      ? 0
      : Number(visitRow.remaining || Math.max(0, rawRouteTotal - routeCompleted));
    const routeProgress = routeTotal > 0 ? Math.round((routeCompleted / routeTotal) * 100) : 0;
    const routePublished = routeTotal > 0;

    let nextStop = null;
    if (!duty.unavailable && nextStopRes.rows[0]) {
      const row = nextStopRes.rows[0];
      const outstanding = Number(row.outstanding_balance) || 0;
      let daysOverdue = 0;
      if (outstanding > 0 && row.earliest_due_date) {
        const asOf = new Date(`${date}T12:00:00`);
        const due = new Date(`${String(row.earliest_due_date).slice(0, 10)}T12:00:00`);
        daysOverdue = Math.max(0, Math.floor((asOf - due) / 86400000));
      }
      nextStop = {
        visit_id: row.visit_id,
        customer_id: row.customer_id,
        customer_code: row.customer_code || null,
        customer_name: row.customer_name,
        address: row.address || null,
        contact_phone: row.contact_phone || null,
        status: row.status,
        visit_outcome: row.visit_outcome || null,
        outstanding_balance: outstanding,
        earliest_due_date: row.earliest_due_date || null,
        days_overdue: daysOverdue,
        scheduled_date: row.scheduled_date,
      };
    }

    const daySummary = duty.unavailable
      ? null
      : await loadCollectorRouteDaySummary(pool, { collectorId: userId, scheduledDate: date });

    return res.status(200).json({
      success: true,
      data: {
        summary: {
          date,
          collectionsToday: Number(todayPayments.rows[0]?.count || 0),
          amountCollectedToday: Number(todayPayments.rows[0]?.total || 0),
          routePublished,
          routeStopsTotal: routeTotal,
          routeStopsCompleted: routeCompleted,
          routeStopsRemaining: routeRemaining,
          routeProgressPercent: routeProgress,
          unsuccessfulVisitsToday: duty.unavailable ? 0 : Number(issueVisits.rows[0]?.count || 0),
          branchId,
          unavailable: duty.unavailable,
          coveringCollectorId: duty.coveringCollectorId,
          coveringCollectorName: duty.coveringCollectorName,
          coveringFor,
          coveringPrimaryNames: coveringFor.map((r) => r.primary_collector_name).filter(Boolean),
          needsCoverRoute: !duty.unavailable && coveringFor.length > 0 && !routePublished,
          suppressedStopCount: duty.unavailable ? rawRouteTotal : 0,
          routeComplete: Boolean(daySummary?.routeComplete),
        },
        daySummary,
        nextStop,
        recentCollections: recentPayments.rows,
        recentFieldReports: recentReports.rows,
      },
    });
  } catch (error) {
    console.error('[Collector] GET /dashboard error:', error);
    return res.status(500).json({ success: false, message: 'Failed to load dashboard.' });
  }
});

// GET /api/collector/payment-methods — restricted to Cash and GCash for collectors
router.get('/payment-methods', async (req, res) => {
  const pool = req.app.locals.pool;
  try {
    const result = await pool.query(
      `SELECT payment_method_id, method_name
       FROM payment_methods
       WHERE status = 'Active'
         AND LOWER(method_name) IN ('cash', 'gcash')
       ORDER BY CASE WHEN LOWER(method_name) = 'cash' THEN 0 ELSE 1 END, method_name`
    );
    const rows = result.rows.length
      ? result.rows
      : [
          { payment_method_id: 1, method_name: 'Cash' },
          { payment_method_id: 2, method_name: 'GCash' },
        ];
    return res.status(200).json({ success: true, data: rows });
  } catch (error) {
    console.error('[Collector] GET /payment-methods error:', error);
    return res.status(500).json({ success: false, message: 'Failed to load payment methods.' });
  }
});

// GET /api/collector/branch-payment-settings — read-only GCash QR for collector's own branch
router.get('/branch-payment-settings', async (req, res) => {
  const pool = req.app.locals.pool;
  const branchId = req.currentUser?.branchId;
  try {
    if (branchId == null) {
      return res.status(400).json({ success: false, message: 'No branch assigned.' });
    }
    const result = await pool.query(
      `SELECT id AS branch_id,
              name AS branch_name,
              gcash_account_name,
              gcash_mobile,
              gcash_qr_image
       FROM branches
       WHERE id = $1`,
      [branchId]
    );
    if (!result.rows.length) {
      return res.status(404).json({ success: false, message: 'Branch not found.' });
    }
    const row = result.rows[0];
    return res.status(200).json({
      success: true,
      data: {
        ...row,
        configured: Boolean(String(row.gcash_qr_image || '').trim()),
      },
    });
  } catch (error) {
    console.error('[Collector] GET /branch-payment-settings error:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to load branch payment settings.',
    });
  }
});

// GET /api/collector/customers/:id/collection-terms — installment + early-settlement info
router.get('/customers/:id/collection-terms', async (req, res) => {
  const pool = req.app.locals.pool;
  const user = req.currentUser;
  const customerId = Number(req.params.id);
  try {
    if (!Number.isFinite(customerId)) {
      return res.status(400).json({ success: false, message: 'Invalid customer id.' });
    }
    const access = await assertCollectorCustomerAccess(pool, user, customerId);
    if (!access.ok) {
      return res.status(access.status).json({ success: false, message: access.message });
    }

    const [activityRes, invoices] = await Promise.all([
      pool.query(
        `SELECT COALESCE(outstanding_balance, 0)::float AS outstanding_balance
         FROM customer_activity
         WHERE customer_id = $1`,
        [customerId]
      ),
      loadOpenInvoicesForCollectionTerms(pool, customerId),
    ]);

    const outstanding = Number(activityRes.rows[0]?.outstanding_balance || 0);
    const data = buildCollectionTermsPayload({
      invoices,
      customerOutstanding: outstanding,
      asOfDate: manilaDateString(),
    });

    return res.status(200).json({ success: true, data });
  } catch (error) {
    console.error('[Collector] GET /customers/:id/collection-terms error:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to load collection terms.',
    });
  }
});

// POST /api/collector/payments — log collection + balance + optional digital receipt
// Field: requires today's published visit. Office/walk-in: permanent book only (per member).
router.post('/payments', async (req, res) => {
  const pool = req.app.locals.pool;
  const user = req.currentUser;
  const customerId = Number(req.body.customer_id);
  const amount = Number(req.body.amount);
  const officeChannel = isOfficeCollectionChannel(req.body);

  if (!Number.isFinite(customerId) || !Number.isFinite(amount) || amount <= 0) {
    return res.status(400).json({ success: false, message: 'Valid customer_id and amount greater than zero are required.' });
  }
  if (user.branchId == null) {
    return res.status(403).json({ success: false, message: 'No branch assigned.' });
  }

  if (officeChannel) {
    const bookGate = await assertCollectorPermanentBook(pool, user, customerId);
    if (!bookGate.ok) {
      return res.status(bookGate.status).json({ success: false, message: bookGate.message });
    }
  } else {
    const access = await assertCollectorCustomerAccess(pool, user, customerId);
    if (!access.ok) {
      return res.status(access.status).json({ success: false, message: access.message });
    }
  }

  const leaveGate = await rejectIfConfirmedUnavailable(pool, {
    collectorId: user.id,
    branchId: user.branchId,
    workDate: manilaDateString(),
  });
  if (leaveGate.blocked) {
    return res.status(409).json({ success: false, message: leaveGate.message });
  }

  let visitId = null;
  if (!officeChannel) {
    const visitGate = await assertCollectorPublishedVisit(
      pool,
      user,
      customerId,
      req.body.visit_id ?? req.body.visitId ?? null
    );
    if (!visitGate.ok) {
      return res.status(visitGate.status).json({ success: false, message: visitGate.message });
    }
    visitId = visitGate.visit?.visit_id ?? null;
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const applied = await applyCollectionPayment(
      client,
      user,
      {
        ...req.body,
        collection_channel: officeChannel ? 'office' : (req.body.collection_channel || 'field'),
        visit_id: visitId,
      },
      req.ip
    );
    await client.query('COMMIT');
    await notifyCustomerPaymentEvent(pool, {
      customerId: applied.customerId,
      receiptNumber: applied.payment?.receipt_number,
      amount: applied.payment?.amount,
      kind: 'submitted',
    });

    try {
      await notifyRouteCompletedIfDone(pool, {
        collectorId: user.id,
        branchId: user.branchId,
        scheduledDate: manilaDateString(),
        collectorName: user.fullName || user.name || null,
      });
    } catch (notifyErr) {
      console.warn('[Collector] route-complete notify skipped:', notifyErr.message);
    }

    return res.status(201).json({
      success: true,
      message: applied.receiptsId
        ? `Collection recorded (${applied.payment.receipt_number}). Digital receipt generated.`
        : `Collection recorded (${applied.payment.receipt_number}).`,
      data: {
        ...applied.payment,
        customer_id: applied.customerId,
        receipts_id: applied.receiptsId,
        previous_balance: applied.previousBalance,
        remaining_balance: applied.remainingBalance,
        collection_channel: officeChannel ? 'office' : 'field',
      },
    });
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch { /* transaction already finished */ }
    if (error.status || error.conflict) {
      return res.status(error.status || 409).json({
        success: false,
        message: error.message,
        conflict: Boolean(error.conflict),
      });
    }
    console.error('[Collector] POST /payments error:', error);
    return res.status(500).json({ success: false, message: 'Failed to log collection.' });
  } finally {
    client.release();
  }
});

/**
 * POST /api/collector/payments/office-batch
 * Per-member office/walk-in collections in one submit. Each line posts to that
 * customer account — never a lump total across members.
 * Body: { payment_method, lines: [{ customer_id, amount, notes?, reference_number?, payment_proof_image? }] }
 */
router.post('/payments/office-batch', async (req, res) => {
  const pool = req.app.locals.pool;
  const user = req.currentUser;
  const lines = Array.isArray(req.body?.lines) ? req.body.lines : [];
  const sharedMethod = req.body?.payment_method || 'Cash';

  if (user.branchId == null) {
    return res.status(403).json({ success: false, message: 'No branch assigned.' });
  }
  if (!lines.length) {
    return res.status(400).json({ success: false, message: 'Add at least one member payment line.' });
  }
  if (lines.length > 40) {
    return res.status(400).json({ success: false, message: 'At most 40 member lines per office batch.' });
  }

  const leaveGate = await rejectIfConfirmedUnavailable(pool, {
    collectorId: user.id,
    branchId: user.branchId,
    workDate: manilaDateString(),
  });
  if (leaveGate.blocked) {
    return res.status(409).json({ success: false, message: leaveGate.message });
  }

  const normalized = [];
  for (const line of lines) {
    const customerId = Number(line.customer_id);
    const amount = Number(line.amount);
    if (!Number.isFinite(customerId) || !Number.isFinite(amount) || amount <= 0) {
      return res.status(400).json({
        success: false,
        message: 'Each line needs a valid customer_id and amount greater than zero.',
      });
    }
    normalized.push({
      customer_id: customerId,
      amount,
      notes: line.notes,
      payment_method: line.payment_method || sharedMethod,
      reference_number: line.reference_number ?? line.gcash_reference,
      payment_proof_image: line.payment_proof_image ?? line.gcash_payment_proof,
      generate_receipt: line.generate_receipt !== false,
    });
  }

  const seen = new Set();
  for (const line of normalized) {
    if (seen.has(line.customer_id)) {
      return res.status(400).json({
        success: false,
        message: 'Duplicate customer on the batch. Enter one amount per member.',
      });
    }
    seen.add(line.customer_id);
  }

  // GCash refs must be unique per payment row — multi-member batches use Cash only.
  const methodKey = String(sharedMethod || '').trim().toLowerCase();
  if ((methodKey === 'gcash' || methodKey === 'mobile money') && normalized.length > 1) {
    return res.status(400).json({
      success: false,
      message: 'GCash office batches are limited to one member. Use Cash for multiple members, or submit separate GCash payments.',
    });
  }

  const client = await pool.connect();
  const results = [];
  try {
    await client.query('BEGIN');
    for (const line of normalized) {
      const bookGate = await assertCollectorPermanentBook(client, user, line.customer_id);
      if (!bookGate.ok) {
        await client.query('ROLLBACK');
        return res.status(bookGate.status).json({
          success: false,
          message: bookGate.message,
          customer_id: line.customer_id,
        });
      }
      const applied = await applyCollectionPayment(
        client,
        user,
        { ...line, collection_channel: 'office', visit_id: null },
        req.ip
      );
      results.push({
        customer_id: applied.customerId,
        receipt_number: applied.payment?.receipt_number,
        amount: applied.payment?.amount,
        previous_balance: applied.previousBalance,
        remaining_balance: applied.remainingBalance,
        receipts_id: applied.receiptsId,
      });
    }
    await client.query('COMMIT');
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch { /* already finished */ }
    if (error.status || error.conflict) {
      return res.status(error.status || 409).json({
        success: false,
        message: error.message,
        conflict: Boolean(error.conflict),
      });
    }
    console.error('[Collector] POST /payments/office-batch error:', error);
    return res.status(500).json({ success: false, message: 'Failed to record office collections.' });
  } finally {
    client.release();
  }

  for (const row of results) {
    try {
      await notifyCustomerPaymentEvent(pool, {
        customerId: row.customer_id,
        receiptNumber: row.receipt_number,
        amount: row.amount,
        kind: 'submitted',
      });
    } catch (notifyErr) {
      console.warn('[Collector] office-batch notify skipped:', notifyErr.message);
    }
  }

  try {
    await notifyRouteCompletedIfDone(pool, {
      collectorId: user.id,
      branchId: user.branchId,
      scheduledDate: manilaDateString(),
      collectorName: user.fullName || user.name || null,
    });
  } catch (notifyErr) {
    console.warn('[Collector] route-complete notify skipped:', notifyErr.message);
  }

  return res.status(201).json({
    success: true,
    message: `Recorded ${results.length} office collection${results.length === 1 ? '' : 's'} to individual member accounts.`,
    data: { lines: results, count: results.length },
  });
});

/**
 * GET /api/collector/long-overdue
 * Long-overdue accounts in the collector's area/book with read-only reasons.
 * Query: aging=long (61+, default) | severe (90+) | all (any overdue)
 */
router.get('/long-overdue', async (req, res) => {
  const pool = req.app.locals.pool;
  const user = req.currentUser;
  if (user.branchId == null) {
    return res.status(403).json({ success: false, message: 'No branch assigned.' });
  }

  const agingKey = String(req.query.aging || 'long').trim().toLowerCase();
  const minDays = agingKey === 'severe' ? 90 : (agingKey === 'all' ? 1 : 61);

  try {
    const result = await pool.query(
      `WITH invoice_payments AS (
         SELECT ch.sales_id, COALESCE(SUM(ch.payment_amount), 0) AS paid
         FROM credit_history ch
         WHERE ch.sales_id IS NOT NULL
         GROUP BY ch.sales_id
       ),
       open_overdue AS (
         SELECT
           si.customer_id,
           MIN(si.due_date)::date AS earliest_due,
           COALESCE(SUM(
             GREATEST(0, COALESCE(si.final_obligation, si.total_amount) - COALESCE(ip.paid, 0))
           ), 0)::float AS overdue_amount
         FROM sales_invoices si
         LEFT JOIN invoice_payments ip ON ip.sales_id = si.sales_invoices_id
         WHERE si.status IN ('Confirmed', 'Pending Review')
           AND si.due_date IS NOT NULL
           AND si.due_date < (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Manila')::date
           AND COALESCE(ip.paid, 0) < COALESCE(si.final_obligation, si.total_amount)
         GROUP BY si.customer_id
       )
       SELECT
         c.customer_id,
         c.customer_code,
         COALESCE(NULLIF(TRIM(CONCAT_WS(' ', c.first_name, c.middle_name, c.last_name)), ''), 'Customer') AS customer_name,
         c.address,
         c.address_barangay,
         c.address_city,
         c.contact_phone,
         c.latitude::float AS latitude,
         c.longitude::float AS longitude,
         COALESCE(ca.outstanding_balance, 0)::float AS outstanding_balance,
         ca.last_collection_date::text AS last_payment_date,
         oo.earliest_due::text AS earliest_due_date,
         oo.overdue_amount,
         GREATEST(
           0,
           ((CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Manila')::date - oo.earliest_due)
         )::int AS days_overdue,
         EXISTS (
           SELECT 1 FROM field_visits fv
           WHERE fv.customer_id = c.customer_id
             AND fv.user_id = $1
             AND fv.visit_type = 'Collection'
             AND fv.scheduled_date = (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Manila')::date
         ) AS on_route_today,
         (
           SELECT fv.visit_id FROM field_visits fv
           WHERE fv.customer_id = c.customer_id
             AND fv.user_id = $1
             AND fv.visit_type = 'Collection'
             AND fv.scheduled_date = (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Manila')::date
           ORDER BY fv.visit_id DESC
           LIMIT 1
         ) AS today_visit_id
       FROM customers c
       JOIN open_overdue oo ON oo.customer_id = c.customer_id
       LEFT JOIN customer_activity ca ON ca.customer_id = c.customer_id
       WHERE c.branch_id = $2
         AND c.status = 'Active'
         AND c.account_manager_id = $1
         AND COALESCE(ca.outstanding_balance, 0) > 0
         AND GREATEST(0, ((CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Manila')::date - oo.earliest_due)) >= $3
       ORDER BY days_overdue DESC, c.last_name ASC, c.first_name ASC
       LIMIT 200`,
      [user.id, user.branchId, minDays]
    );

    const rows = result.rows;
    const explanationByCustomer = await loadOverdueExplanations(
      pool,
      rows.map((r) => r.customer_id),
    );

    const data = rows.map((row) => {
      const far = explanationByCustomer.get(Number(row.customer_id)) || null;
      const reason = explainOverdueAccount({
        activityType: far?.activityType,
        followUpReason: far?.followUpReason,
        lastPaymentDate: row.last_payment_date,
        daysOverdue: Number(row.days_overdue) || 0,
      });
      return {
        customer_id: row.customer_id,
        customer_code: row.customer_code,
        customer_name: row.customer_name,
        address: row.address,
        address_barangay: row.address_barangay,
        address_city: row.address_city,
        contact_phone: row.contact_phone,
        latitude: row.latitude,
        longitude: row.longitude,
        outstanding_balance: Number(row.outstanding_balance) || 0,
        overdue_amount: Number(row.overdue_amount) || 0,
        days_overdue: Number(row.days_overdue) || 0,
        earliest_due_date: row.earliest_due_date,
        last_payment_date: row.last_payment_date,
        on_route_today: Boolean(row.on_route_today),
        today_visit_id: row.today_visit_id || null,
        // Reasons are derived from prior field activity — read-only for collectors.
        overdue_reason: reason.label,
        overdue_reason_code: reason.code,
        overdue_reason_detail: far?.remarks || null,
        overdue_reason_recorded_at: far?.recordedAt || null,
        reason_editable: false,
      };
    });

    return res.json({
      success: true,
      data,
      meta: {
        aging: agingKey === 'severe' ? 'severe' : (agingKey === 'all' ? 'all' : 'long'),
        min_days: minDays,
        count: data.length,
      },
    });
  } catch (error) {
    console.error('[Collector] GET /long-overdue error:', error);
    return res.status(500).json({ success: false, message: 'Failed to load long-overdue accounts.' });
  }
});

/**
 * Ensure a same-day Collection visit exists so the collector can attach
 * not-present photo evidence for a long-overdue permanent-book customer.
 * Does not bypass another collector's existing visit for the day.
 */
router.post('/long-overdue/:customerId/not-present-visit', async (req, res) => {
  const pool = req.app.locals.pool;
  const user = req.currentUser;
  const customerId = Number(req.params.customerId);
  const workDate = manilaDateString();

  if (!Number.isFinite(customerId) || customerId <= 0) {
    return res.status(400).json({ success: false, message: 'Invalid customer id.' });
  }
  if (user.branchId == null) {
    return res.status(403).json({ success: false, message: 'No branch assigned.' });
  }

  const leaveGate = await rejectIfConfirmedUnavailable(pool, {
    collectorId: user.id,
    branchId: user.branchId,
    workDate,
  });
  if (leaveGate.blocked) {
    return res.status(409).json({ success: false, message: leaveGate.message });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const bookGate = await assertCollectorPermanentBook(client, user, customerId);
    if (!bookGate.ok) {
      await client.query('ROLLBACK');
      return res.status(bookGate.status).json({ success: false, message: bookGate.message });
    }

    const overdue = await client.query(
      `SELECT c.customer_id, COALESCE(ca.outstanding_balance, 0)::float AS outstanding_balance
       FROM customers c
       LEFT JOIN customer_activity ca ON ca.customer_id = c.customer_id
       WHERE c.customer_id = $1
         AND c.branch_id = $2
         AND c.status = 'Active'
         AND c.account_manager_id = $3
         AND COALESCE(ca.outstanding_balance, 0) > 0`,
      [customerId, user.branchId, user.id]
    );
    if (!overdue.rows.length) {
      await client.query('ROLLBACK');
      return res.status(400).json({
        success: false,
        message: 'Customer must be an active permanent-book account with an outstanding balance.',
      });
    }

    const dueRes = await client.query(
      `SELECT TO_CHAR(MIN(si.due_date), 'YYYY-MM-DD') AS earliest_due_date
       FROM sales_invoices si
       LEFT JOIN (
         SELECT sales_id, COALESCE(SUM(payment_amount), 0) AS paid
         FROM credit_history
         WHERE sales_id IS NOT NULL
         GROUP BY sales_id
       ) ip ON ip.sales_id = si.sales_invoices_id
       WHERE si.customer_id = $1
         AND si.status IN ('Confirmed', 'Pending Review')
         AND si.due_date IS NOT NULL
         AND COALESCE(ip.paid, 0) < COALESCE(si.final_obligation, si.total_amount)`,
      [customerId]
    );
    const daysOverdue = daysOverdueFromDueDate(workDate, dueRes.rows[0]?.earliest_due_date);
    if (daysOverdue < DELINQUENT_FLAG_DAYS) {
      await client.query('ROLLBACK');
      return res.status(400).json({
        success: false,
        message: 'Not-present proof is only for accounts 61 or more days overdue.',
      });
    }

    const existing = await client.query(
      `SELECT visit_id, user_id, status, visit_outcome
       FROM field_visits
       WHERE customer_id = $1
         AND visit_type = 'Collection'
         AND scheduled_date = $2::date
       ORDER BY visit_id DESC
       LIMIT 1
       FOR UPDATE`,
      [customerId, workDate]
    );

    if (existing.rows.length) {
      const visit = existing.rows[0];
      if (Number(visit.user_id) !== Number(user.id)) {
        await client.query('ROLLBACK');
        return res.status(409).json({
          success: false,
          message: 'This customer already has a collection visit assigned to another collector today. Ask your Branch Manager to reassign or add a stop.',
        });
      }
      if (String(visit.status || '') === 'Completed') {
        await client.query('ROLLBACK');
        return res.status(409).json({
          success: false,
          message: visit.visit_outcome
            ? `Today's visit is already completed (${visit.visit_outcome}).`
            : "Today's visit is already completed.",
        });
      }
      await client.query('COMMIT');
      return res.json({
        success: true,
        message: 'Using today\'s existing visit for not-present evidence.',
        data: {
          visit_id: visit.visit_id,
          customer_id: customerId,
          scheduled_date: workDate,
          created: false,
        },
      });
    }

    const inserted = await client.query(
      `INSERT INTO field_visits (
         customer_id, user_id, visit_type, status, scheduled_date, visit_remarks
       ) VALUES ($1, $2, 'Collection', 'Pending', $3::date, $4)
       RETURNING visit_id, customer_id, status, scheduled_date::text AS scheduled_date`,
      [
        customerId,
        user.id,
        workDate,
        'Collector-initiated not-present evidence (long overdue)',
      ]
    );
    await client.query('COMMIT');
    const row = inserted.rows[0];
    return res.status(201).json({
      success: true,
      message: 'Visit opened for not-present evidence.',
      data: {
        visit_id: row.visit_id,
        customer_id: row.customer_id,
        scheduled_date: row.scheduled_date,
        created: true,
      },
    });
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch { /* already finished */ }
    if (error?.code === '23505') {
      return res.status(409).json({
        success: false,
        message: 'A collection visit already exists for this customer today.',
      });
    }
    console.error('[Collector] POST /long-overdue/:customerId/not-present-visit error:', error);
    return res.status(500).json({ success: false, message: 'Failed to open not-present visit.' });
  } finally {
    client.release();
  }
});

// POST /api/collector/credit-investigations — full CI submission is Sales-only.
router.post('/credit-investigations', async (_req, res) => {
  return res.status(403).json({
    success: false,
    message: 'Collectors cannot submit formal credit investigations. Use Flag for Credit Review instead.',
  });
});

// POST /api/collector/credit-review-flags — recommendation only, not a formal CI.
router.post('/credit-review-flags', async (req, res) => {
  const client = await req.app.locals.pool.connect();
  try {
    const user = req.currentUser;
    const customerId = Number(req.body.customer_id);
    const reason = req.body.reason || req.body.purpose;
    const observation = req.body.observation || req.body.field_observation || null;
    const note = req.body.note || req.body.form_remarks || null;
    const photoUrl = req.body.photo_url || req.body.photoUrl || null;

    if (!Number.isFinite(customerId)) {
      return res.status(400).json({ success: false, message: 'Customer is required.' });
    }
    if (!String(reason || '').trim()) {
      return res.status(400).json({ success: false, message: 'A flag reason is required.' });
    }

    const access = await assertCollectorCustomerAccess(client, user, customerId);
    if (!access.ok) {
      return res.status(access.status).json({ success: false, message: access.message });
    }

    await client.query('BEGIN');
    const flagged = await flagCustomerForCreditReview(client, {
      customerId,
      branchId: access.row.branch_id,
      flaggedBy: user.id,
      reason,
      observation,
      note,
      photoUrl,
    });
    await client.query('COMMIT');

    const customerName = `${access.row.first_name || ''} ${access.row.last_name || ''}`.trim() || 'Customer';
    await writeAuditFromReq(req.app.locals.pool, req, {
      module: 'Collections',
      activity: 'Flag Credit Review',
      action: 'Flag Credit Review',
      description: `Flagged ${customerName} for credit review: ${String(reason).trim()}`,
      status: flagged.created ? AUDIT_STATUS.CREATED : AUDIT_STATUS.UPDATED,
      affectedRecord: `credit_recommendation:${flagged.row.recommendation_id}`,
    });

    // Notify branch managers / ops and assigned sales agent.
    try {
      const recipients = await req.app.locals.pool.query(
        `SELECT DISTINCT u.id
         FROM users u
         JOIN roles r ON r.role_id = u.role_id
         WHERE u.status = 'Active'
           AND r.slug IN ('branch_manager', 'operating_manager')
           AND (r.slug = 'operating_manager' OR u.branch_id = $1)`,
        [access.row.branch_id]
      );
      for (const recipient of recipients.rows) {
        await insertUserNotification(req.app.locals.pool, {
          userId: recipient.id,
          title: 'Collector credit-review flag',
          message: `${customerName}: ${String(reason).trim()}. Open Credit Investigation → Recommended Customers.`,
          category: 'CI',
          relatedEntity: 'customer',
          relatedId: customerId,
        });
      }
      const salesAgent = await req.app.locals.pool.query(
        `SELECT assigned_sales_agent_id FROM customers WHERE customer_id = $1`,
        [customerId]
      );
      const salesAgentId = salesAgent.rows[0]?.assigned_sales_agent_id;
      if (salesAgentId) {
        await insertUserNotification(req.app.locals.pool, {
          userId: salesAgentId,
          title: 'Collector flagged customer for credit review',
          message: `${customerName}: ${String(reason).trim()}. Review under Credit Reviews → Recommended.`,
          category: 'CI',
          relatedEntity: 'customer',
          relatedId: customerId,
        });
      }
    } catch (notifyErr) {
      console.error('[Collector] credit-review-flag notify:', notifyErr.message);
    }

    return res.status(flagged.created ? 201 : 200).json({
      success: true,
      message: flagged.created
        ? 'Customer flagged for credit review. Branch Manager and Sales can review the recommendation.'
        : 'Credit-review flag updated.',
      data: {
        recommendation_id: flagged.row.recommendation_id,
        customer_id: customerId,
        customer_name: customerName,
        status: flagged.row.status,
        recommendation_type: flagged.row.recommendation_type,
      },
    });
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch { /* ignore */ }
    if (error.status) {
      return res.status(error.status).json({ success: false, message: error.message });
    }
    console.error('[Collector] POST /credit-review-flags error:', error);
    return res.status(500).json({ success: false, message: 'Failed to flag customer for credit review.' });
  } finally {
    client.release();
  }
});

// POST /api/collector/incidents — operational alert for OM / branch ops
router.post('/incidents', async (req, res) => {
  const pool = req.app.locals.pool;
  const user = req.currentUser;
  const customerId = req.body.customer_id != null ? Number(req.body.customer_id) : null;
  const {
    incident_type: incidentType,
    description,
    location,
    severity,
    gps,
  } = req.body;

  if (!String(incidentType || '').trim() || !String(description || '').trim() || !String(severity || '').trim()) {
    return res.status(400).json({
      success: false,
      message: 'incident_type, description, and severity are required.',
    });
  }

  if (customerId != null && Number.isFinite(customerId)) {
    const access = await assertCollectorCustomerAccess(pool, user, customerId);
    if (!access.ok) {
      return res.status(access.status).json({ success: false, message: access.message });
    }
  }

  const branchId = user.branchId;
  if (branchId == null) {
    return res.status(403).json({ success: false, message: 'No branch assigned.' });
  }

  const incidentLabel = String(incidentType).trim();
  let customerLabel = customerId ? `Customer #${customerId}` : 'Field report';
  let customerCode = null;
  if (customerId) {
    const nameRes = await pool.query(
      `SELECT customer_code,
              TRIM(CONCAT_WS(' ', first_name, last_name)) AS customer_name
       FROM customers WHERE customer_id = $1`,
      [customerId]
    );
    if (nameRes.rows[0]?.customer_name) customerLabel = nameRes.rows[0].customer_name;
    customerCode = String(nameRes.rows[0]?.customer_code || '').trim() || null;
  }
  const reporterName = [
    user.firstName,
    user.lastName,
  ].filter(Boolean).join(' ').trim()
    || user.fullName
    || user.email
    || 'Collector';
  const title = `${incidentLabel}: ${customerLabel}`.slice(0, 200);

  try {
    const {
      upsertOpenOperationalAlert,
      buildFieldIncidentAlertMessage,
    } = await import('../lib/operationalAlerts.js');
    const sourceKey = customerId
      ? `incident:${branchId}:${customerId}:${incidentLabel.slice(0, 40)}`
      : `incident:${branchId}:${user.id}:${Date.now()}`;
    // Ad-hoc Report Incident has no FAR/Dispatch stop decision — always alert.
    const { row, created } = await upsertOpenOperationalAlert(pool, {
      branchId,
      alertType: 'Field Incident',
      severity: mapIncidentSeverity(severity),
      title,
      message: buildFieldIncidentAlertMessage({
        remarks: String(description).trim(),
        collectorName: reporterName,
        customerCode,
        location: location ? String(location).trim() : null,
        gps: gps ? String(gps).trim() : null,
        customerId: customerId != null && Number.isFinite(customerId) ? customerId : null,
      }),
      sourceKey,
      entityType: customerId ? 'customer' : 'other',
      entityId: customerId || null,
      linkPath: customerId ? `customers/${customerId}` : 'field-activity-reports',
    });

    await writeAuditFromReq(pool, req, {
      module: 'Collections',
      activity: 'Report Incident',
      action: 'Report Incident',
      description: `Reported field incident: ${String(incidentType).trim()}.`,
      status: AUDIT_STATUS.CREATED,
      affectedRecord: `alert:${row.alert_id}`,
    });

    return res.status(created ? 201 : 200).json({
      success: true,
      message: created
        ? 'Incident report sent to branch exception desk.'
        : 'Matching open incident alert updated.',
      data: row,
    });
  } catch (error) {
    console.error('[Collector] POST /incidents error:', error);
    return res.status(500).json({ success: false, message: 'Failed to submit incident report.' });
  }
});

// ── Collector self-reported unavailability (BM confirms / covers) ────────────

router.get('/unavailability', async (req, res) => {
  const pool = req.app.locals.pool;
  const userId = req.currentUser.id;
  try {
    const result = await pool.query(
      `SELECT unavailability_id, branch_id, collector_id,
              start_date::text AS start_date, end_date::text AS end_date,
              status, source, reason, review_notes, created_at, reviewed_at,
              CASE
                WHEN evidence_photo IS NOT NULL AND BTRIM(evidence_photo) <> '' THEN TRUE
                ELSE FALSE
              END AS has_evidence,
              evidence_photo
       FROM collector_unavailability
       WHERE collector_id = $1
         AND (
           status IN ('Requested', 'Confirmed')
           OR created_at >= (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Manila') - INTERVAL '30 days'
         )
       ORDER BY
         CASE status WHEN 'Requested' THEN 0 WHEN 'Confirmed' THEN 1 ELSE 2 END,
         start_date DESC,
         unavailability_id DESC
       LIMIT 20`,
      [userId]
    );
    return res.status(200).json({ success: true, data: result.rows });
  } catch (error) {
    console.error('[Collector] GET /unavailability error:', error);
    return res.status(500).json({ success: false, message: 'Failed to load unavailability.' });
  }
});

router.post('/unavailability', async (req, res) => {
  const pool = req.app.locals.pool;
  const user = req.currentUser;
  const userId = user.id;
  const branchId = user.branchId;
  if (!branchId) {
    return res.status(400).json({ success: false, message: 'Your account has no branch assignment.' });
  }
  const startDate = parseCoverageDate(req.body.start_date);
  const endDate = parseCoverageDate(req.body.end_date) || startDate;
  const reason = String(req.body.reason || '').trim().slice(0, 500);
  const evidencePhoto = typeof req.body.evidence_photo === 'string'
    ? req.body.evidence_photo.trim()
    : (typeof req.body.evidencePhoto === 'string' ? req.body.evidencePhoto.trim() : '');
  if (!startDate || !endDate) {
    return res.status(400).json({ success: false, message: 'start_date is required (YYYY-MM-DD).' });
  }
  if (endDate < startDate) {
    return res.status(400).json({ success: false, message: 'end_date must be on or after start_date.' });
  }
  if (!reason) {
    return res.status(400).json({ success: false, message: 'Reason is required.' });
  }
  if (!evidencePhoto) {
    return res.status(400).json({
      success: false,
      message: 'Supporting evidence photo is required (leave slip, medical note, or similar).',
    });
  }
  if (!evidencePhoto.startsWith('data:image/')) {
    return res.status(400).json({ success: false, message: 'evidence_photo must be a valid image upload.' });
  }
  if (evidencePhoto.length > 900_000) {
    return res.status(400).json({ success: false, message: 'Evidence photo is too large. Use a smaller image.' });
  }

  try {
    const overlap = await pool.query(
      `SELECT unavailability_id
       FROM collector_unavailability
       WHERE collector_id = $1
         AND status IN ('Requested', 'Confirmed')
         AND start_date <= $3::date
         AND end_date >= $2::date
       LIMIT 1`,
      [userId, startDate, endDate]
    );
    if (overlap.rows.length) {
      return res.status(409).json({
        success: false,
        message: 'You already have an open unavailability request overlapping these dates.',
      });
    }

    const inserted = await pool.query(
      `INSERT INTO collector_unavailability
         (branch_id, collector_id, start_date, end_date, status, source, reason, evidence_photo, created_by)
       VALUES ($1, $2, $3::date, $4::date, 'Requested', 'self', $5, $6, $2)
       RETURNING unavailability_id, start_date::text AS start_date, end_date::text AS end_date,
                 status, source, reason, created_at,
                 CASE WHEN evidence_photo IS NOT NULL AND BTRIM(evidence_photo) <> '' THEN TRUE ELSE FALSE END AS has_evidence`,
      [branchId, userId, startDate, endDate, reason, evidencePhoto]
    );

    const managers = await pool.query(
      `SELECT u.id
       FROM users u
       JOIN roles r ON r.role_id = u.role_id
       WHERE u.status = 'Active'
         AND r.slug = 'branch_manager'
         AND u.branch_id = $1`,
      [branchId]
    );
    const collectorName = user.fullName
      || [user.firstName, user.lastName].filter(Boolean).join(' ')
      || 'A collector';
    await Promise.all(managers.rows.map((row) => insertUserNotification(pool, {
      userId: row.id,
      title: 'Collector unavailability request',
      message: `${collectorName} requested unavailability ${startDate}–${endDate}. Open Collector Dispatch to confirm and assign temporary cover.`,
      category: 'Schedule',
      relatedEntity: 'unavailability',
      relatedId: String(inserted.rows[0].unavailability_id),
    })));

    await writeAuditFromReq(pool, req, {
      module: 'Collections',
      activity: 'Unavailability Request',
      action: 'Request Unavailability',
      description: `Requested unavailability ${startDate}–${endDate}.`,
      status: AUDIT_STATUS.CREATED,
      affectedRecord: `unavailability:${inserted.rows[0].unavailability_id}`,
    });

    return res.status(201).json({
      success: true,
      data: inserted.rows[0],
      message: 'Unavailability submitted. Your Branch Manager will confirm and arrange cover if needed.',
    });
  } catch (error) {
    console.error('[Collector] POST /unavailability error:', error);
    return res.status(500).json({ success: false, message: 'Failed to submit unavailability.' });
  }
});

router.patch('/unavailability/:id/cancel', async (req, res) => {
  const pool = req.app.locals.pool;
  const userId = req.currentUser.id;
  const id = Number(req.params.id);
  if (!Number.isFinite(id)) {
    return res.status(400).json({ success: false, message: 'Invalid unavailability id.' });
  }
  try {
    const existing = await pool.query(
      `SELECT unavailability_id, status
       FROM collector_unavailability
       WHERE unavailability_id = $1 AND collector_id = $2`,
      [id, userId]
    );
    if (!existing.rows.length) {
      return res.status(404).json({ success: false, message: 'Unavailability not found.' });
    }
    if (existing.rows[0].status !== 'Requested') {
      return res.status(409).json({
        success: false,
        message: 'Only Requested unavailability can be cancelled by you. Ask your Branch Manager for Confirmed records.',
      });
    }
    const updated = await pool.query(
      `UPDATE collector_unavailability
       SET status = 'Cancelled', updated_at = CURRENT_TIMESTAMP
       WHERE unavailability_id = $1 AND collector_id = $2
       RETURNING unavailability_id, status, start_date::text AS start_date, end_date::text AS end_date`,
      [id, userId]
    );
    return res.status(200).json({ success: true, data: updated.rows[0], message: 'Unavailability request cancelled.' });
  } catch (error) {
    console.error('[Collector] PATCH /unavailability cancel error:', error);
    return res.status(500).json({ success: false, message: 'Failed to cancel unavailability.' });
  }
});

export default router;
