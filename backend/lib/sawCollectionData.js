import {
  daysOverdueFromDueDate,
  amountDueNowFromInvoice,
  filterEligibleRows,
  filterOrgEligibleRows,
  haversineKm,
  manilaDateString,
  runSawPipeline,
} from './sawCollection.js';
import { osrmDrivingRouteReliable, osrmDrivingTable } from './osrm.js';
import {
  buildHaversineMatrix,
  optimizePriorityAwareRoute,
  optimizeZoneAwareRoute,
  sortStopsBySaw,
} from './routeOrder.js';
import { hasUsableCustomerCoords } from './customerLocation.js';
import {
  loadActiveCoversForCoveringCollector,
  loadActiveCoversForPrimaryCollector,
  effectiveCollector,
  isCoveredByViewer,
} from './collectorCoverage.js';

/** Simple fuel estimate constants (field motorcycle / light vehicle planning — not metering). */
const FUEL_LITERS_PER_KM = 0.1;
const FUEL_PHP_PER_LITER = 70;
/** Planning dwell time per collection stop (not live GPS). */
const SERVICE_MIN_PER_STOP = 15;

function round1(n) {
  return Math.round(Number(n) * 10) / 10;
}

function sumOptimizedLegs(rows) {
  let distanceKm = 0;
  let durationMin = 0;
  let hasDistance = false;
  let hasDuration = false;
  for (const row of rows || []) {
    const d = Number(row.legDistanceKm ?? row.leg_distance_km);
    const t = Number(row.legDurationMin ?? row.leg_duration_min);
    if (Number.isFinite(d)) {
      distanceKm += d;
      hasDistance = true;
    }
    if (Number.isFinite(t)) {
      durationMin += t;
      hasDuration = true;
    }
  }
  return {
    distanceKm: hasDistance ? round1(distanceKm) : null,
    durationMin: hasDuration ? round1(durationMin) : null,
  };
}

function pathTotalsFromMatrices(stopOrder, distanceMatrixKm, durationMatrixMin) {
  if (!Array.isArray(stopOrder) || stopOrder.length < 1) {
    return { distanceKm: null, durationMin: null };
  }
  let distanceKm = 0;
  let durationMin = 0;
  let hasDistance = false;
  let hasDuration = false;
  let prev = 0; // depot
  for (const stop of stopOrder) {
    const node = Number(stop._matrixIndex);
    if (!Number.isFinite(node) || node < 1) continue;
    if (Array.isArray(distanceMatrixKm) && Number.isFinite(distanceMatrixKm[prev]?.[node])) {
      distanceKm += Number(distanceMatrixKm[prev][node]);
      hasDistance = true;
    }
    if (Array.isArray(durationMatrixMin) && Number.isFinite(durationMatrixMin[prev]?.[node])) {
      durationMin += Number(durationMatrixMin[prev][node]);
      hasDuration = true;
    }
    prev = node;
  }
  return {
    distanceKm: hasDistance ? round1(distanceKm) : null,
    durationMin: hasDuration ? round1(durationMin) : null,
  };
}

function buildRouteEstimate({
  optimizedRows,
  naiveTotals,
  roadProvider,
  driveDistanceKm = null,
  driveDurationMin = null,
  geometryAvailable = false,
}) {
  const fromLegs = sumOptimizedLegs(optimizedRows);
  const distanceKm = driveDistanceKm != null ? driveDistanceKm : fromLegs.distanceKm;
  const durationMin = driveDurationMin != null ? driveDurationMin : fromLegs.durationMin;
  const stopCount = Array.isArray(optimizedRows) ? optimizedRows.length : 0;
  const serviceTimeMin = stopCount > 0 ? round1(stopCount * SERVICE_MIN_PER_STOP) : null;
  const totalDispatchMin = durationMin != null && serviceTimeMin != null
    ? round1(durationMin + serviceTimeMin)
    : null;
  const naiveDistanceKm = naiveTotals?.distanceKm ?? null;
  const naiveDurationMin = naiveTotals?.durationMin ?? null;
  const distanceSavedKm = distanceKm != null && naiveDistanceKm != null
    ? round1(Math.max(0, naiveDistanceKm - distanceKm))
    : null;
  const timeSavedMin = durationMin != null && naiveDurationMin != null
    ? round1(Math.max(0, naiveDurationMin - durationMin))
    : null;
  const fuelLiters = distanceKm != null ? round1(distanceKm * FUEL_LITERS_PER_KM) : null;
  const fuelCostPhp = fuelLiters != null ? Math.round(fuelLiters * FUEL_PHP_PER_LITER) : null;
  return {
    roadProvider: roadProvider || null,
    geometryAvailable: Boolean(geometryAvailable),
    distanceKm,
    durationMin,
    driveTimeMin: durationMin,
    serviceTimeMin,
    serviceMinPerStop: SERVICE_MIN_PER_STOP,
    totalDispatchMin,
    naiveDistanceKm,
    naiveDurationMin,
    distanceSavedKm,
    timeSavedMin,
    fuelLiters,
    fuelCostPhp,
    fuelLitersPerKm: FUEL_LITERS_PER_KM,
    fuelPhpPerLiter: FUEL_PHP_PER_LITER,
  };
}

/**
 * Candidate pool for collector priority ranking:
 * - Same branch only
 * - Permanent book = customers.account_manager_id = collector
 * - Never expands via territory default personnel (geography ≠ staff)
 * - Never expands an empty book to the entire branch
 * - Never silently includes another collector's permanent book
 */
/**
 * Shared open-invoice CTE body. When dueOnOrBeforeAsOf is false, include unpaid
 * invoices with any due date (used for PTP/NA retry return days).
 */
function openInvoicesCteSql({ dueOnOrBeforeAsOf = true, asOfParam = '$3' } = {}) {
  const dueFilter = dueOnOrBeforeAsOf
    ? `AND si.due_date <= ${asOfParam}::date`
    : '';
  return `
    invoice_payments AS (
      SELECT ch.sales_id, COALESCE(SUM(ch.payment_amount), 0) AS paid
      FROM credit_history ch
      WHERE ch.sales_id IS NOT NULL
      GROUP BY ch.sales_id
    ),
    open_invoices AS (
      SELECT DISTINCT ON (si.customer_id)
        si.customer_id,
        si.due_date,
        si.total_amount,
        si.pay_type,
        si.monthly_amount,
        si.discount_amount,
        si.final_obligation,
        si.original_maturity_date,
        CASE
          WHEN COALESCE(ip.paid, 0) >= COALESCE(si.final_obligation, si.total_amount) THEN 'Paid'
          WHEN COALESCE(ip.paid, 0) > 0 THEN 'Partial'
          ELSE 'Unpaid'
        END AS invoice_status
      FROM sales_invoices si
      LEFT JOIN invoice_payments ip ON ip.sales_id = si.sales_invoices_id
      WHERE si.status IN ('Confirmed', 'Pending Review')
        AND si.due_date IS NOT NULL
        ${dueFilter}
        AND si.customer_id IS NOT NULL
        AND COALESCE(ip.paid, 0) < COALESCE(si.final_obligation, si.total_amount)
      ORDER BY si.customer_id, si.due_date ASC, si.sales_invoices_id ASC
    )`;
}

export async function fetchSawSourceRows(pool, { collectorId, branchId, asOfDate }) {
  const asOf = asOfDate || manilaDateString();
  const result = await pool.query(
    `
    WITH ${openInvoicesCteSql({ dueOnOrBeforeAsOf: true, asOfParam: '$3' })}
    SELECT
      c.customer_id,
      c.customer_code,
      $1::INTEGER AS collector_id,
      c.account_manager_id,
      'own_book'::text AS book_status,
      COALESCE(
        NULLIF(TRIM(CONCAT_WS(' ', am.first_name, am.last_name)), ''),
        NULL
      ) AS account_manager_name,
      c.status,
      COALESCE(ca.outstanding_balance, 0)::FLOAT AS outstanding_balance,
      oi.invoice_status,
      oi.due_date,
      oi.pay_type,
      oi.monthly_amount,
      oi.discount_amount,
      oi.final_obligation,
      oi.original_maturity_date,
      oi.total_amount AS invoice_total,
      c.latitude::FLOAT AS cust_lat,
      c.longitude::FLOAT AS cust_lon,
      COALESCE(c.location_verified, FALSE) AS location_verified,
      b.latitude::FLOAT AS branch_lat,
      b.longitude::FLOAT AS branch_lon,
      c.first_name,
      c.last_name,
      c.address,
      c.address_barangay,
      c.contact_phone,
      t.territory_id,
      t.territory_name,
      COALESCE(t.status, 'Active') AS territory_status,
      false AS follow_up_return
    FROM customers c
    JOIN customer_activity ca ON ca.customer_id = c.customer_id
    JOIN branches b ON b.id = c.branch_id
    JOIN open_invoices oi ON oi.customer_id = c.customer_id
    LEFT JOIN users am ON am.id = c.account_manager_id
    LEFT JOIN territories t ON t.territory_id = c.territory_id
    WHERE c.branch_id = $2
      AND c.status = 'Active'
      AND c.account_manager_id = $1
      AND COALESCE(ca.outstanding_balance, 0) > 0
      AND oi.invoice_status IN ('Unpaid', 'Partial')
      AND b.latitude IS NOT NULL
      AND b.longitude IS NOT NULL
    `,
    [collectorId, branchId, asOf]
  );
  return result.rows;
}

/**
 * Customers with open PTP/NA retry whose next_visit_date is on/before asOf.
 * Includes unpaid invoices even when the next installment due_date is still future —
 * outstanding balance means they still need a collection visit.
 */
export async function fetchSawFollowUpReturnRows(pool, { collectorId, branchId, asOfDate }) {
  const asOf = asOfDate || manilaDateString();
  const result = await pool.query(
    `
    WITH ${openInvoicesCteSql({ dueOnOrBeforeAsOf: false })},
    follow_due AS (
      SELECT DISTINCT ON (far.customer_id)
        far.customer_id,
        far.next_visit_date,
        far.follow_up_reason,
        far.assignee_collector_id
      FROM field_activity_reports far
      WHERE far.follow_up_status = 'open'
        AND COALESCE(far.is_superseded, false) = false
        AND (
          (
            far.follow_up_reason IN ('ptp', 'retry')
            AND far.next_visit_date IS NOT NULL
            AND far.next_visit_date <= $3::date
          )
          OR (
            far.follow_up_reason = 'return_visit'
            AND far.next_visit_date IS NOT NULL
            AND far.next_visit_date <= $3::date
            AND (
              far.assignee_collector_id = $1
              OR far.assignee_collector_id IS NULL
            )
          )
        )
      ORDER BY far.customer_id, far.created_at DESC
    )
    SELECT
      c.customer_id,
      c.customer_code,
      $1::INTEGER AS collector_id,
      c.account_manager_id,
      'own_book'::text AS book_status,
      COALESCE(
        NULLIF(TRIM(CONCAT_WS(' ', am.first_name, am.last_name)), ''),
        NULL
      ) AS account_manager_name,
      c.status,
      COALESCE(ca.outstanding_balance, 0)::FLOAT AS outstanding_balance,
      oi.invoice_status,
      oi.due_date,
      oi.pay_type,
      oi.monthly_amount,
      oi.discount_amount,
      oi.final_obligation,
      oi.original_maturity_date,
      oi.total_amount AS invoice_total,
      c.latitude::FLOAT AS cust_lat,
      c.longitude::FLOAT AS cust_lon,
      COALESCE(c.location_verified, FALSE) AS location_verified,
      b.latitude::FLOAT AS branch_lat,
      b.longitude::FLOAT AS branch_lon,
      c.first_name,
      c.last_name,
      c.address,
      c.address_barangay,
      c.contact_phone,
      t.territory_id,
      t.territory_name,
      COALESCE(t.status, 'Active') AS territory_status,
      true AS follow_up_return
    FROM follow_due fd
    JOIN customers c ON c.customer_id = fd.customer_id
    JOIN customer_activity ca ON ca.customer_id = c.customer_id
    JOIN branches b ON b.id = c.branch_id
    JOIN open_invoices oi ON oi.customer_id = c.customer_id
    LEFT JOIN users am ON am.id = c.account_manager_id
    LEFT JOIN territories t ON t.territory_id = c.territory_id
    WHERE c.branch_id = $2
      AND c.status = 'Active'
      AND (
        (fd.follow_up_reason = 'return_visit' AND fd.assignee_collector_id = $1)
        OR (
          c.account_manager_id = $1
          AND (
            fd.follow_up_reason IN ('ptp', 'retry')
            OR (fd.follow_up_reason = 'return_visit' AND fd.assignee_collector_id IS NULL)
          )
        )
      )
      AND COALESCE(ca.outstanding_balance, 0) > 0
      AND oi.invoice_status IN ('Unpaid', 'Partial')
      AND b.latitude IS NOT NULL
      AND b.longitude IS NOT NULL
      AND c.latitude IS NOT NULL
      AND c.longitude IS NOT NULL
    `,
    [collectorId, branchId, asOf]
  );
  return result.rows;
}

/**
 * Customers from another Primary Collector's permanent book temporarily covered
 * by this collector on scheduledDate (Active collector_book_coverage).
 */
export async function fetchCoveredSawSourceRows(pool, {
  coveringCollectorId,
  branchId,
  scheduledDate,
  asOfDate,
}) {
  const asOf = asOfDate || scheduledDate || manilaDateString();
  const covers = await loadActiveCoversForCoveringCollector(pool, {
    coveringCollectorId,
    workDate: scheduledDate || asOf,
  });
  const primaryIds = [...new Set(covers.map((c) => Number(c.primary_collector_id)).filter((n) => n > 0))];
  if (!primaryIds.length) return { rows: [], covers: [] };

  const result = await pool.query(
    `
    WITH invoice_payments AS (
      SELECT ch.sales_id, COALESCE(SUM(ch.payment_amount), 0) AS paid
      FROM credit_history ch
      WHERE ch.sales_id IS NOT NULL
      GROUP BY ch.sales_id
    ),
    open_invoices AS (
      SELECT DISTINCT ON (si.customer_id)
        si.customer_id,
        si.due_date,
        si.total_amount,
        si.pay_type,
        si.monthly_amount,
        si.discount_amount,
        si.final_obligation,
        si.original_maturity_date,
        CASE
          WHEN COALESCE(ip.paid, 0) >= COALESCE(si.final_obligation, si.total_amount) THEN 'Paid'
          WHEN COALESCE(ip.paid, 0) > 0 THEN 'Partial'
          ELSE 'Unpaid'
        END AS invoice_status
      FROM sales_invoices si
      LEFT JOIN invoice_payments ip ON ip.sales_id = si.sales_invoices_id
      WHERE si.status IN ('Confirmed', 'Pending Review')
        AND si.due_date IS NOT NULL
        AND si.due_date <= $4::date
        AND si.customer_id IS NOT NULL
        AND COALESCE(ip.paid, 0) < COALESCE(si.final_obligation, si.total_amount)
      ORDER BY si.customer_id, si.due_date ASC, si.sales_invoices_id ASC
    )
    SELECT
      c.customer_id,
      c.customer_code,
      $1::INTEGER AS collector_id,
      c.account_manager_id,
      'coverage'::text AS book_status,
      COALESCE(
        NULLIF(TRIM(CONCAT_WS(' ', am.first_name, am.last_name)), ''),
        NULL
      ) AS account_manager_name,
      c.status,
      COALESCE(ca.outstanding_balance, 0)::FLOAT AS outstanding_balance,
      oi.invoice_status,
      oi.due_date,
      oi.pay_type,
      oi.monthly_amount,
      oi.discount_amount,
      oi.final_obligation,
      oi.original_maturity_date,
      oi.total_amount AS invoice_total,
      c.latitude::FLOAT AS cust_lat,
      c.longitude::FLOAT AS cust_lon,
      COALESCE(c.location_verified, FALSE) AS location_verified,
      b.latitude::FLOAT AS branch_lat,
      b.longitude::FLOAT AS branch_lon,
      c.first_name,
      c.last_name,
      c.address,
      c.address_barangay,
      c.contact_phone,
      t.territory_id,
      t.territory_name,
      COALESCE(t.status, 'Active') AS territory_status
    FROM customers c
    JOIN customer_activity ca ON ca.customer_id = c.customer_id
    JOIN branches b ON b.id = c.branch_id
    JOIN open_invoices oi ON oi.customer_id = c.customer_id
    LEFT JOIN users am ON am.id = c.account_manager_id
    LEFT JOIN territories t ON t.territory_id = c.territory_id
    WHERE c.branch_id = $2
      AND c.status = 'Active'
      AND c.account_manager_id = ANY($3::int[])
      AND COALESCE(ca.outstanding_balance, 0) > 0
      AND oi.invoice_status IN ('Unpaid', 'Partial')
      AND b.latitude IS NOT NULL
      AND b.longitude IS NOT NULL
    `,
    [coveringCollectorId, branchId, primaryIds, asOf]
  );

  // Zone-scoped covers: keep customer if an applicable cover matches (null zone = all).
  const coversByPrimary = new Map();
  for (const cover of covers) {
    const pid = Number(cover.primary_collector_id);
    if (!coversByPrimary.has(pid)) coversByPrimary.set(pid, []);
    coversByPrimary.get(pid).push(cover);
  }
  const rows = result.rows.filter((row) => {
    const pid = Number(row.account_manager_id);
    const list = coversByPrimary.get(pid) || [];
    if (!list.length) return false;
    const territoryId = row.territory_id != null ? Number(row.territory_id) : null;
    return list.some((cover) => {
      const coverZoneRaw = cover.zone_id ?? cover.territory_id ?? null;
      const coverZone = coverZoneRaw == null || coverZoneRaw === '' ? null : Number(coverZoneRaw);
      if (coverZone == null) return true;
      return Number.isFinite(territoryId) && territoryId === coverZone;
    });
  });

  return { rows, covers };
}

export async function computeCollectorSawPriority(pool, {
  collectorId,
  branchId,
  asOfDate,
  scheduledDate,
  /** BM dispatch includes temporary cover books; collector SAW/recompute must not. */
  includeCoverage = true,
}) {
  if (branchId == null) {
    return {
      asOf: asOfDate || manilaDateString(),
      ranked: [],
      stats: { eligible: 0, ranked: 0, ownBook: 0, territoryDefault: 0, unassigned: 0, coverage: 0 },
      bookStats: { ownBook: 0, territoryDefault: 0, unassignedEligible: 0, coverage: 0 },
      activeCovers: [],
      excludedNoGps: [],
      incompletePending: [],
    };
  }

  const asOf = asOfDate || manilaDateString();
  const date = scheduledDate || asOf;
  const ownRaw = await fetchSawSourceRows(pool, { collectorId, branchId, asOfDate: asOf });
  const followReturnRaw = await fetchSawFollowUpReturnRows(pool, {
    collectorId,
    branchId,
    asOfDate: asOf,
  });
  const covered = includeCoverage
    ? await fetchCoveredSawSourceRows(pool, {
      coveringCollectorId: collectorId,
      branchId,
      scheduledDate: date,
      asOfDate: asOf,
    })
    : { rows: [], covers: [] };
  const seen = new Set(ownRaw.map((r) => Number(r.customer_id)));
  const mergedRaw = [...ownRaw];
  for (const row of followReturnRaw) {
    const id = Number(row.customer_id);
    if (seen.has(id)) {
      // Already due/overdue via installment — keep row but mark follow-up return for chips.
      const idx = mergedRaw.findIndex((r) => Number(r.customer_id) === id);
      if (idx >= 0) mergedRaw[idx] = { ...mergedRaw[idx], follow_up_return: true };
      continue;
    }
    seen.add(id);
    mergedRaw.push(row);
  }
  for (const row of covered.rows) {
    const id = Number(row.customer_id);
    if (seen.has(id)) continue;
    seen.add(id);
    mergedRaw.push({ ...row, follow_up_return: Boolean(row.follow_up_return) });
  }
  const eligible = filterEligibleRows(mergedRaw, collectorId, { asOfDate: asOf });
  let ranked = runSawPipeline(eligible, { asOfDate: asOf });

  // Annotate same-day conflicts for BM UI. Active temporary cover means visits still
  // sitting on the absent Primary do NOT block the covering collector's Eligible list.
  // Spot Cash (sales_invoice_id set) must not false-block SAW.
  const activeCoversForViewer = covered.covers || [];
  const primaryOutCovers = await loadActiveCoversForPrimaryCollector(pool, {
    primaryCollectorId: collectorId,
    workDate: date,
  });
  if (ranked.length) {
    const conflictRes = await pool.query(
      `SELECT fv.customer_id, fv.user_id, fv.status,
              COALESCE(NULLIF(TRIM(CONCAT_WS(' ', u.first_name, u.last_name)), ''), 'Collector') AS collector_name
       FROM field_visits fv
       JOIN users u ON u.id = fv.user_id
       WHERE fv.visit_type = 'Collection'
         AND fv.scheduled_date = $1::date
         AND fv.sales_invoice_id IS NULL
         AND fv.status IN ('Pending', 'Completed')
         AND fv.customer_id = ANY($2::int[])`,
      [date, ranked.map((r) => Number(r.customer_id))]
    );
    const byCustomer = new Map(
      conflictRes.rows.map((row) => [Number(row.customer_id), row])
    );
    ranked = ranked.map((row) => {
      const amId = Number(row.account_manager_id);
      const territoryId = row.territory_id != null ? Number(row.territory_id) : null;
      const coveredByViewer = isCoveredByViewer({
        accountManagerId: amId,
        territoryId,
        covers: activeCoversForViewer,
        viewingCollectorId: collectorId,
      });
      const source = coveredByViewer || String(row.book_status) === 'coverage'
        ? 'covering'
        : 'own';
      const coveringFor = source === 'covering'
        ? (row.account_manager_name || null)
        : null;
      const effectiveId = effectiveCollector({
        accountManagerId: amId,
        territoryId,
        covers: activeCoversForViewer,
        viewingCollectorId: collectorId,
      });
      const base = {
        ...row,
        source,
        covering_for: coveringFor,
        effective_collector_id: effectiveId,
        missing_coordinates: !hasUsableCustomerCoords(row),
      };

      // Viewing the absent Primary: their permanent book is temporarily covered.
      if (!coveredByViewer && primaryOutCovers.length && amId === Number(collectorId)) {
        const match = primaryOutCovers.find((cover) => {
          const coverZoneRaw = cover.zone_id ?? cover.territory_id ?? null;
          const coverZone = coverZoneRaw == null || coverZoneRaw === '' ? null : Number(coverZoneRaw);
          if (coverZone == null) return true;
          return Number.isFinite(territoryId) && territoryId === coverZone;
        });
        if (match) {
          const annotated = {
            ...base,
            assignment_block: 'covered_by_other',
            assigned_collector_name: match.covering_collector_name || 'another collector',
            covering_collector_id: Number(match.covering_collector_id) || null,
          };
          return { ...annotated, visit_reasons: buildVisitReasons(annotated) };
        }
      }

      const hit = byCustomer.get(Number(row.customer_id));
      if (!hit) {
        return { ...base, visit_reasons: buildVisitReasons(base) };
      }
      const visitOwner = Number(hit.user_id);
      const same = visitOwner === Number(collectorId);
      if (same) {
        const annotated = {
          ...base,
          assignment_block: 'already_scheduled',
          assigned_collector_name: hit.collector_name,
          assigned_visit_status: hit.status,
        };
        return { ...annotated, visit_reasons: buildVisitReasons(annotated) };
      }
      // Visit on absent Primary while we are covering → still Eligible for covering collector.
      if (coveredByViewer && visitOwner === amId && String(hit.status) === 'Pending') {
        return {
          ...base,
          pending_on_primary: true,
          assigned_visit_status: hit.status,
          visit_reasons: buildVisitReasons(base),
        };
      }
      if (coveredByViewer && visitOwner === amId && String(hit.status) === 'Completed') {
        const annotated = {
          ...base,
          assignment_block: 'completed_on_primary',
          assigned_collector_name: hit.collector_name,
          assigned_visit_status: hit.status,
        };
        return { ...annotated, visit_reasons: buildVisitReasons(annotated) };
      }
      const annotated = {
        ...base,
        assignment_block: 'assigned_to_other_collector',
        assigned_collector_name: hit.collector_name,
        assigned_visit_status: hit.status,
      };
      return { ...annotated, visit_reasons: buildVisitReasons(annotated) };
    });
  }

  // Cross-date open Pending: do not treat as fresh Eligible while an earlier Pending still exists.
  if (ranked.length) {
    const earlierRes = await pool.query(
      `SELECT DISTINCT ON (fv.customer_id)
          fv.customer_id,
          fv.user_id,
          fv.status,
          fv.scheduled_date::text AS earlier_scheduled_date,
          COALESCE(NULLIF(TRIM(CONCAT_WS(' ', u.first_name, u.last_name)), ''), 'Collector') AS collector_name
       FROM field_visits fv
       JOIN users u ON u.id = fv.user_id
       WHERE fv.visit_type = 'Collection'
         AND fv.scheduled_date < $1::date
         AND fv.sales_invoice_id IS NULL
         AND fv.status = 'Pending'
         AND fv.customer_id = ANY($2::int[])
       ORDER BY fv.customer_id, fv.scheduled_date DESC, fv.visit_id DESC`,
      [date, ranked.map((r) => Number(r.customer_id))]
    );
    const earlierByCustomer = new Map(
      earlierRes.rows.map((row) => [Number(row.customer_id), row])
    );
    ranked = ranked.map((row) => {
      if (row.assignment_block) {
        return { ...row, visit_reasons: buildVisitReasons(row) };
      }
      const hit = earlierByCustomer.get(Number(row.customer_id));
      if (!hit) return { ...row, visit_reasons: buildVisitReasons(row) };
      const annotated = {
        ...row,
        assignment_block: 'open_pending_earlier',
        assigned_collector_name: hit.collector_name,
        assigned_visit_status: hit.status,
        earlier_scheduled_date: hit.earlier_scheduled_date,
        earlier_collector_id: Number(hit.user_id) || null,
      };
      return { ...annotated, visit_reasons: buildVisitReasons(annotated) };
    });
  }

  // Follow-up repair / exclusion / chips (PTP, NA retry, BM hold). Does not change SAW 40/30/30 weights.
  try {
    const {
      markBrokenPromises,
      loadSawExcludedCustomerIds,
      loadOpenFollowUpsByCustomer,
      loadBranchFollowUpConfig,
      repairOpenFollowUpConsistency,
    } = await import('./collectionFollowUp.js');
    const fuConfig = await loadBranchFollowUpConfig(pool, branchId);
    await repairOpenFollowUpConsistency(pool, { asOfDate: asOf });
    try {
      const { repairInstallmentDueDatesAfterCollections } = await import('./collectionPayment.js');
      await repairInstallmentDueDatesAfterCollections(pool, {
        customerIds: ranked.map((r) => Number(r.customer_id)),
      });
    } catch (dueRepairErr) {
      console.warn('[SAW] installment due repair skipped:', dueRepairErr.message);
    }
    await markBrokenPromises(pool, {
      asOfDate: asOf,
      ptpGraceDays: fuConfig.ptpGraceDays,
    });
    if (ranked.length) {
      const ids = ranked.map((r) => Number(r.customer_id));
      const [excluded, followMap] = await Promise.all([
        loadSawExcludedCustomerIds(pool, ids, asOf, { collectorId }),
        loadOpenFollowUpsByCustomer(pool, ids, asOf),
      ]);
      ranked = ranked
        .filter((r) => !excluded.has(Number(r.customer_id)))
        .map((row) => {
          const fu = followMap.get(Number(row.customer_id));
          const chip = fu?.chip || null;
          const reason = fu?.follow_up_reason || null;
          const next = {
            ...row,
            has_promise_to_pay: reason === 'ptp',
            has_follow_up: reason === 'retry'
              || reason === 'return_visit'
              || reason === 'bm_review'
              || reason === 'dispute_hold',
            ptp_remark: reason === 'ptp' ? (fu?.remarks || null) : null,
            followup_remark: (reason === 'retry' || reason === 'return_visit'
              || reason === 'bm_review' || reason === 'dispute_hold')
              ? (fu?.remarks || null)
              : null,
            follow_up_chip: chip,
            follow_up_reason: reason,
            follow_up_status: fu?.follow_up_status || null,
            next_visit_date: fu?.next_visit_date || null,
            promise_date: fu?.promise_date || null,
            promised_amount: fu?.promised_amount != null ? Number(fu.promised_amount) : null,
            not_available_count: fu?.not_available_count != null
              ? Number(fu.not_available_count)
              : null,
          };
          return { ...next, visit_reasons: buildVisitReasons(next) };
        });
      const boost = (chip) => {
        if (chip === 'Broken promise') return 2;
        if (chip === 'PTP due today') return 1;
        if (chip && String(chip).startsWith('Retry')) return 1;
        if (chip === 'Return visit' || chip === 'Assigned by BM') return 1;
        return 0;
      };
      ranked = [...ranked]
        .sort((a, b) => (
          boost(b.follow_up_chip) - boost(a.follow_up_chip)
          || Number(b.score) - Number(a.score)
          || Number(a.customer_id) - Number(b.customer_id)
        ))
        .map((row, index) => ({ ...row, rank: index + 1 }));
    }
  } catch (fuErr) {
    console.warn('[SAW] follow-up annotate skipped:', fuErr.message);
  }

  const ownBook = ranked.filter((r) => r.book_status === 'own_book').length;
  const coverageBook = ranked.filter((r) => r.book_status === 'coverage').length;

  const [excludedNoGps, ownIncomplete, coverHandoff] = await Promise.all([
    fetchNoGpsDispatchCandidates(pool, {
      collectorId,
      branchId,
      asOfDate: asOf,
      scheduledDate: date,
      coveredPrimaryIds: (covered.covers || []).map((c) => Number(c.primary_collector_id)),
    }),
    fetchIncompletePendingByDate(pool, { collectorId, beforeDate: date }),
    fetchExpiredCoverHandoffPending(pool, { primaryCollectorId: collectorId, beforeDate: date }),
  ]);
  const incompletePending = [...coverHandoff, ...ownIncomplete];

  return {
    asOf,
    ranked,
    activeCovers: covered.covers || [],
    excludedNoGps,
    incompletePending,
    stats: {
      sourceRows: mergedRaw.length,
      eligible: eligible.length,
      ranked: ranked.length,
      ownBook,
      coverage: coverageBook,
      territoryDefault: 0,
      unassigned: 0,
      blocked: ranked.filter((r) => r.assignment_block).length,
      excludedNoGps: excludedNoGps.length,
      incompletePendingStops: incompletePending.reduce((n, d) => n + Number(d.count || 0), 0),
    },
    bookStats: {
      ownBook,
      coverage: coverageBook,
      territoryDefault: 0,
      unassignedEligible: 0,
    },
  };
}

/** Due today / overdue in book or cover but missing coordinates (cannot enter SAW rank). */
async function fetchNoGpsDispatchCandidates(pool, {
  collectorId,
  branchId,
  asOfDate,
  scheduledDate,
  coveredPrimaryIds = [],
}) {
  const asOf = asOfDate || scheduledDate || manilaDateString();
  const primaryIds = [...new Set(
    [Number(collectorId), ...coveredPrimaryIds.map(Number)].filter((n) => Number.isFinite(n) && n > 0)
  )];
  if (!primaryIds.length || branchId == null) return [];

  const result = await pool.query(
    `
    WITH invoice_payments AS (
      SELECT ch.sales_id, COALESCE(SUM(ch.payment_amount), 0) AS paid
      FROM credit_history ch
      WHERE ch.sales_id IS NOT NULL
      GROUP BY ch.sales_id
    ),
    open_due AS (
      SELECT si.customer_id, MIN(si.due_date) AS due_date
      FROM sales_invoices si
      LEFT JOIN invoice_payments ip ON ip.sales_id = si.sales_invoices_id
      WHERE si.status IN ('Confirmed', 'Pending Review')
        AND si.due_date IS NOT NULL
        AND si.due_date <= $3::date
        AND (
          CASE
            WHEN COALESCE(ip.paid, 0) >= COALESCE(si.final_obligation, si.total_amount) THEN 'Paid'
            WHEN COALESCE(ip.paid, 0) > 0 THEN 'Partial'
            ELSE 'Unpaid'
          END
        ) IN ('Unpaid', 'Partial')
      GROUP BY si.customer_id
    )
    SELECT
      c.customer_id,
      c.customer_code,
      COALESCE(NULLIF(TRIM(CONCAT_WS(' ', c.first_name, c.last_name)), ''), 'Customer') AS customer_name,
      c.address,
      c.address_barangay,
      c.account_manager_id,
      od.due_date::text AS due_date,
      COALESCE(ca.outstanding_balance, 0)::float AS outstanding_balance,
      CASE WHEN c.account_manager_id = $1 THEN 'own_book' ELSE 'coverage' END AS book_status
    FROM customers c
    JOIN customer_activity ca ON ca.customer_id = c.customer_id
    JOIN open_due od ON od.customer_id = c.customer_id
    WHERE c.branch_id = $2
      AND c.status = 'Active'
      AND c.account_manager_id = ANY($4::int[])
      AND COALESCE(ca.outstanding_balance, 0) > 0
      AND (
        c.latitude IS NULL OR c.longitude IS NULL
        OR ABS(c.latitude) > 90 OR ABS(c.longitude) > 180
        OR (ABS(c.latitude) < 0.01 AND ABS(c.longitude) < 0.01)
      )
    ORDER BY od.due_date ASC, c.customer_id ASC
    LIMIT 50
    `,
    [collectorId, branchId, asOf, primaryIds]
  );
  return result.rows;
}

/**
 * Pending general Collection visits before the current work date (do not auto-roll).
 * Own-book leftovers only — expired cover Pendings on this collector are surfaced
 * on the primary via fetchExpiredCoverHandoffPending instead.
 */
async function fetchIncompletePendingByDate(pool, { collectorId, beforeDate }) {
  const before = beforeDate || manilaDateString();
  const result = await pool.query(
    `SELECT fv.scheduled_date::text AS scheduled_date,
            COUNT(*)::int AS count,
            ARRAY_AGG(fv.customer_id ORDER BY fv.visit_id) AS customer_ids
     FROM field_visits fv
     JOIN customers c ON c.customer_id = fv.customer_id
     WHERE fv.user_id = $1
       AND fv.visit_type = 'Collection'
       AND fv.sales_invoice_id IS NULL
       AND fv.status = 'Pending'
       AND fv.scheduled_date < $2::date
       AND c.account_manager_id = $1
     GROUP BY fv.scheduled_date
     ORDER BY fv.scheduled_date DESC
     LIMIT 14`,
    [collectorId, before]
  );
  return result.rows.map((row) => ({
    scheduled_date: row.scheduled_date,
    count: Number(row.count) || 0,
    customer_ids: row.customer_ids || [],
    handoff_from_cover: false,
  }));
}

/**
 * Unfinished Pendings left on a covering collector after coverage end_date —
 * handed back to the permanent Primary for BM rebook (ownership never moved).
 */
export async function fetchExpiredCoverHandoffPending(pool, { primaryCollectorId, beforeDate }) {
  const before = beforeDate || manilaDateString();
  const result = await pool.query(
    `SELECT fv.scheduled_date::text AS scheduled_date,
            COUNT(*)::int AS count,
            ARRAY_AGG(fv.customer_id ORDER BY fv.visit_id) AS customer_ids,
            fv.user_id AS covering_collector_id,
            COALESCE(NULLIF(TRIM(CONCAT_WS(' ', u.first_name, u.last_name)), ''), u.full_name, 'Collector')
              AS covering_collector_name
     FROM field_visits fv
     JOIN customers c ON c.customer_id = fv.customer_id
     JOIN users u ON u.id = fv.user_id
     JOIN collector_book_coverage cbc
       ON cbc.covering_collector_id = fv.user_id
      AND cbc.primary_collector_id = $1
      AND cbc.status = 'Active'
      AND fv.scheduled_date >= cbc.start_date
      AND fv.scheduled_date <= cbc.end_date
      AND cbc.end_date < $2::date
     WHERE c.account_manager_id = $1
       AND fv.user_id <> $1
       AND fv.visit_type = 'Collection'
       AND fv.sales_invoice_id IS NULL
       AND fv.status = 'Pending'
       AND fv.scheduled_date < $2::date
     GROUP BY fv.scheduled_date, fv.user_id, u.first_name, u.last_name, u.full_name
     ORDER BY fv.scheduled_date DESC
     LIMIT 14`,
    [primaryCollectorId, before]
  );
  return result.rows.map((row) => ({
    scheduled_date: row.scheduled_date,
    count: Number(row.count) || 0,
    customer_ids: row.customer_ids || [],
    covering_collector_id: Number(row.covering_collector_id) || null,
    covering_collector_name: row.covering_collector_name || null,
    handoff_from_cover: true,
  }));
}

/**
 * Load invoice-level rows for org-wide SAW (all branches, no collector portfolio filter).
 */
export async function fetchOrgSawSourceRows(pool, { asOfDate } = {}) {
  const asOf = asOfDate || manilaDateString();
  const result = await pool.query(
    `
    WITH invoice_payments AS (
      SELECT ch.sales_id, COALESCE(SUM(ch.payment_amount), 0) AS paid
      FROM credit_history ch
      WHERE ch.sales_id IS NOT NULL
      GROUP BY ch.sales_id
    ),
    open_invoices AS (
      SELECT
        si.customer_id,
        si.due_date,
        si.total_amount,
        si.pay_type,
        si.monthly_amount,
        si.discount_amount,
        si.final_obligation,
        si.original_maturity_date,
        CASE
          WHEN COALESCE(ip.paid, 0) >= COALESCE(si.final_obligation, si.total_amount) THEN 'Paid'
          WHEN COALESCE(ip.paid, 0) > 0 THEN 'Partial'
          ELSE 'Unpaid'
        END AS invoice_status
      FROM sales_invoices si
      LEFT JOIN invoice_payments ip ON ip.sales_id = si.sales_invoices_id
      WHERE si.status IN ('Confirmed', 'Pending Review')
        AND si.due_date IS NOT NULL
        AND si.due_date <= $1::date
        AND si.customer_id IS NOT NULL
    )
    SELECT
      c.customer_id,
      COALESCE(c.account_manager_id, 0)::INTEGER AS collector_id,
      c.status,
      COALESCE(ca.outstanding_balance, 0)::FLOAT AS outstanding_balance,
      oi.invoice_status,
      oi.due_date,
      oi.pay_type,
      oi.monthly_amount,
      oi.discount_amount,
      oi.final_obligation,
      oi.original_maturity_date,
      oi.total_amount AS invoice_total,
      c.latitude::FLOAT AS cust_lat,
      c.longitude::FLOAT AS cust_lon,
      COALESCE(c.location_verified, FALSE) AS location_verified,
      b.latitude::FLOAT AS branch_lat,
      b.longitude::FLOAT AS branch_lon,
      c.first_name,
      c.last_name,
      c.address,
      c.address_barangay,
      c.contact_phone,
      c.branch_id,
      false AS follow_up_return
    FROM customers c
    JOIN customer_activity ca ON ca.customer_id = c.customer_id
    JOIN branches b ON b.id = c.branch_id
    JOIN open_invoices oi ON oi.customer_id = c.customer_id
    WHERE c.status = 'Active'
      AND COALESCE(b.status, 'Active') = 'Active'
      AND COALESCE(ca.outstanding_balance, 0) > 0
      AND oi.invoice_status IN ('Unpaid', 'Partial')
      AND c.latitude IS NOT NULL
      AND c.longitude IS NOT NULL
      AND b.latitude IS NOT NULL
      AND b.longitude IS NOT NULL
    `,
    [asOf]
  );
  return result.rows;
}

/**
 * Org-wide PTP / NA / BM retry returns due on/before asOf, including future installment dues.
 * Mirrors fetchSawFollowUpReturnRows so the daily job and SAW Results stay aligned with live dispatch.
 */
export async function fetchOrgSawFollowUpReturnRows(pool, { asOfDate } = {}) {
  const asOf = asOfDate || manilaDateString();
  const result = await pool.query(
    `
    WITH ${openInvoicesCteSql({ dueOnOrBeforeAsOf: false })},
    follow_due AS (
      SELECT DISTINCT ON (far.customer_id)
        far.customer_id,
        far.next_visit_date,
        far.follow_up_reason
      FROM field_activity_reports far
      WHERE far.follow_up_status = 'open'
        AND COALESCE(far.is_superseded, false) = false
        AND far.follow_up_reason IN ('ptp', 'retry')
        AND far.next_visit_date IS NOT NULL
        AND far.next_visit_date <= $1::date
      ORDER BY far.customer_id, far.created_at DESC
    )
    SELECT
      c.customer_id,
      COALESCE(c.account_manager_id, 0)::INTEGER AS collector_id,
      c.status,
      COALESCE(ca.outstanding_balance, 0)::FLOAT AS outstanding_balance,
      oi.invoice_status,
      oi.due_date,
      oi.pay_type,
      oi.monthly_amount,
      oi.discount_amount,
      oi.final_obligation,
      oi.original_maturity_date,
      oi.total_amount AS invoice_total,
      c.latitude::FLOAT AS cust_lat,
      c.longitude::FLOAT AS cust_lon,
      COALESCE(c.location_verified, FALSE) AS location_verified,
      b.latitude::FLOAT AS branch_lat,
      b.longitude::FLOAT AS branch_lon,
      c.first_name,
      c.last_name,
      c.address,
      c.address_barangay,
      c.contact_phone,
      c.branch_id,
      true AS follow_up_return
    FROM follow_due fd
    JOIN customers c ON c.customer_id = fd.customer_id
    JOIN customer_activity ca ON ca.customer_id = c.customer_id
    JOIN branches b ON b.id = c.branch_id
    JOIN open_invoices oi ON oi.customer_id = c.customer_id
    WHERE c.status = 'Active'
      AND COALESCE(b.status, 'Active') = 'Active'
      AND COALESCE(ca.outstanding_balance, 0) > 0
      AND oi.invoice_status IN ('Unpaid', 'Partial')
      AND c.latitude IS NOT NULL
      AND c.longitude IS NOT NULL
      AND b.latitude IS NOT NULL
      AND b.longitude IS NOT NULL
    `,
    [asOf]
  );
  return result.rows;
}

function mergeOrgSawSourceRows(dueRows, followReturnRows) {
  const seen = new Set();
  const merged = [];
  for (const row of dueRows || []) {
    const id = Number(row.customer_id);
    if (!Number.isFinite(id)) continue;
    seen.add(id);
    merged.push({ ...row, follow_up_return: Boolean(row.follow_up_return) });
  }
  for (const row of followReturnRows || []) {
    const id = Number(row.customer_id);
    if (!Number.isFinite(id)) continue;
    if (seen.has(id)) {
      const idx = merged.findIndex((r) => Number(r.customer_id) === id);
      if (idx >= 0) merged[idx] = { ...merged[idx], follow_up_return: true };
      continue;
    }
    seen.add(id);
    merged.push({ ...row, follow_up_return: true });
  }
  return merged;
}

export async function computeOrgSawPriority(pool, { asOfDate } = {}) {
  const asOf = asOfDate || manilaDateString();
  const dueRaw = await fetchOrgSawSourceRows(pool, { asOfDate: asOf });
  const followReturnRaw = await fetchOrgSawFollowUpReturnRows(pool, { asOfDate: asOf });
  const raw = mergeOrgSawSourceRows(dueRaw, followReturnRaw);
  const eligible = filterOrgEligibleRows(raw, { asOfDate: asOf });
  const ranked = runSawPipeline(eligible, { asOfDate: asOf });

  return {
    asOf,
    ranked,
    stats: {
      sourceRows: raw.length,
      eligible: eligible.length,
      ranked: ranked.length,
      followUpReturns: followReturnRaw.length,
      branches: new Set(ranked.map((r) => Number(r.branch_id)).filter(Boolean)).size,
    },
  };
}

/** Why this customer appears as a collection prospect (chips; no new tables). */
export function buildVisitReasons(row = {}) {
  const reasons = [];
  // Spot Cash first so the Payment / reason columns stay obvious on mixed routes.
  if (row.is_spot_cash || row.sales_invoice_id != null || row.visit_type === 'SpotCash') {
    reasons.push('Spot Cash');
  }

  const chip = row.follow_up_chip ? String(row.follow_up_chip).trim() : '';
  // Structured follow-up chips are the single visit reason — no Overdue + PTP duplicates.
  if (chip === 'PTP due today') {
    reasons.push('Promise to Pay Today');
    return [...new Set(reasons)];
  }
  if (chip === 'Broken promise') {
    reasons.push('Broken promise');
    return [...new Set(reasons)];
  }
  if (chip.startsWith('Retry')) {
    reasons.push(chip);
    return [...new Set(reasons)];
  }
  if (
    chip === 'Needs BM decision'
    || chip === 'Dispute hold'
    || chip === 'Return visit'
    || chip === 'Assigned by BM'
  ) {
    reasons.push(chip);
    return [...new Set(reasons)];
  }

  // PTP / Follow-up alone — do not stack Overdue beside them.
  if (row.has_promise_to_pay || row.far_promise_to_pay) {
    reasons.push('Promise to Pay');
    return [...new Set(reasons)];
  }
  if (row.has_follow_up || row.far_follow_up) {
    reasons.push('Follow-up');
    return [...new Set(reasons)];
  }

  // Visit reason = why the stop was scheduled (Due / Overdue).
  const days = Number(row.days_overdue);
  if (Number.isFinite(days) && days > 0) reasons.push('Overdue');
  else if (row.due_date != null || row.invoice_status) reasons.push('Due');
  if (chip) reasons.push(chip);
  return [...new Set(reasons)];
}

/**
 * Short hover text for Visit reason chips (BM dispatch detail).
 * Uses row fields already returned by SAW priority / published stops.
 */
export function visitReasonTooltip(reason, row = {}) {
  const label = String(reason || '').trim();
  const due = row.due_date ? String(row.due_date).slice(0, 10) : null;
  const days = Number(row.days_overdue);
  const bal = Number(row.outstanding_balance);
  const balText = Number.isFinite(bal) && bal > 0 ? `Outstanding ₱${bal.toLocaleString('en-PH', { maximumFractionDigits: 0 })}.` : null;
  if (label === 'Overdue') {
    const dayPart = Number.isFinite(days) && days > 0 ? `${days} day${days === 1 ? '' : 's'} past due` : 'Past due';
    const duePart = due ? ` (due ${due})` : '';
    return [dayPart + duePart + '.', balText].filter(Boolean).join(' ');
  }
  if (label === 'Due') {
    return [
      due ? `Open invoice due on ${due}.` : 'Open invoice with a due date and unpaid balance.',
      balText,
    ].filter(Boolean).join(' ');
  }
  if (label === 'Promise to Pay' || label === 'Promise to Pay Today' || label === 'PTP due today') {
    const remark = String(row.ptp_remark || row.far_ptp_remark || '').trim();
    const promise = row.promise_date ? String(row.promise_date).slice(0, 10) : null;
    if (label === 'Promise to Pay Today' || label === 'PTP due today') {
      return promise
        ? `Promise to pay is due today (${promise}).`
        : 'Promise to pay is due today — collect the promised amount.';
    }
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
  if (label === 'Return visit' || label === 'Assigned by BM') {
    const remark = String(row.followup_remark || row.far_followup_remark || '').trim();
    const bmLine = remark
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => /^BM decision:/i.test(line))
      .pop();
    if (bmLine) return bmLine.slice(0, 160);
    if (remark) return remark.slice(0, 140);
    return label === 'Assigned by BM'
      ? 'Branch Manager assigned this return visit to you.'
      : 'Branch Manager set a return visit for this customer.';
  }
  if (label === 'Spot Cash') {
    return 'Spot Cash sale awaiting cash pickup on this visit.';
  }
  return label || 'Visit reason';
}

/**
 * Lightweight roster hints: SAW-eligible candidate counts + PTP/Follow-up flags per collector.
 * Does not run full SAW scoring (roster only).
 */
export async function loadDispatchRosterSawHints(pool, { collectorIds, workDate }) {
  const ids = [...new Set((collectorIds || []).map((id) => Number(id)).filter((n) => n > 0))];
  const map = new Map(ids.map((id) => [id, { eligibleCount: 0, hasPtpOrFollowUp: false }]));
  if (!ids.length) return map;

  const asOf = workDate || manilaDateString();

  const ownEligible = await pool.query(
    `
    WITH invoice_payments AS (
      SELECT ch.sales_id, COALESCE(SUM(ch.payment_amount), 0) AS paid
      FROM credit_history ch
      WHERE ch.sales_id IS NOT NULL
      GROUP BY ch.sales_id
    ),
    open_invoices AS (
      SELECT
        si.customer_id,
        CASE
          WHEN COALESCE(ip.paid, 0) >= COALESCE(si.final_obligation, si.total_amount) THEN 'Paid'
          WHEN COALESCE(ip.paid, 0) > 0 THEN 'Partial'
          ELSE 'Unpaid'
        END AS invoice_status
      FROM sales_invoices si
      LEFT JOIN invoice_payments ip ON ip.sales_id = si.sales_invoices_id
      WHERE si.status IN ('Confirmed', 'Pending Review')
        AND si.due_date IS NOT NULL
        AND si.due_date <= $2::date
        AND si.customer_id IS NOT NULL
    ),
    eligible AS (
      SELECT DISTINCT c.customer_id, c.account_manager_id AS collector_id
      FROM customers c
      JOIN customer_activity ca ON ca.customer_id = c.customer_id
      JOIN branches b ON b.id = c.branch_id
      JOIN open_invoices oi ON oi.customer_id = c.customer_id
      WHERE c.status = 'Active'
        AND c.account_manager_id = ANY($1::int[])
        AND COALESCE(ca.outstanding_balance, 0) > 0
        AND oi.invoice_status IN ('Unpaid', 'Partial')
        AND c.latitude IS NOT NULL
        AND c.longitude IS NOT NULL
        AND b.latitude IS NOT NULL
        AND b.longitude IS NOT NULL
    )
    SELECT collector_id, COUNT(*)::int AS eligible_count
    FROM eligible
    GROUP BY collector_id
    `,
    [ids, asOf]
  );
  for (const row of ownEligible.rows) {
    const id = Number(row.collector_id);
    const cur = map.get(id) || { eligibleCount: 0, hasPtpOrFollowUp: false };
    cur.eligibleCount += Number(row.eligible_count) || 0;
    map.set(id, cur);
  }

  const coverEligible = await pool.query(
    `
    WITH covers AS (
      SELECT covering_collector_id, primary_collector_id
      FROM collector_book_coverage
      WHERE status = 'Active'
        AND covering_collector_id = ANY($1::int[])
        AND start_date <= $2::date
        AND end_date >= $2::date
    ),
    invoice_payments AS (
      SELECT ch.sales_id, COALESCE(SUM(ch.payment_amount), 0) AS paid
      FROM credit_history ch
      WHERE ch.sales_id IS NOT NULL
      GROUP BY ch.sales_id
    ),
    open_invoices AS (
      SELECT
        si.customer_id,
        CASE
          WHEN COALESCE(ip.paid, 0) >= COALESCE(si.final_obligation, si.total_amount) THEN 'Paid'
          WHEN COALESCE(ip.paid, 0) > 0 THEN 'Partial'
          ELSE 'Unpaid'
        END AS invoice_status
      FROM sales_invoices si
      LEFT JOIN invoice_payments ip ON ip.sales_id = si.sales_invoices_id
      WHERE si.status IN ('Confirmed', 'Pending Review')
        AND si.due_date IS NOT NULL
        AND si.due_date <= $2::date
        AND si.customer_id IS NOT NULL
    ),
    eligible AS (
      SELECT DISTINCT c.customer_id, cov.covering_collector_id AS collector_id
      FROM covers cov
      JOIN customers c ON c.account_manager_id = cov.primary_collector_id
      JOIN customer_activity ca ON ca.customer_id = c.customer_id
      JOIN branches b ON b.id = c.branch_id
      JOIN open_invoices oi ON oi.customer_id = c.customer_id
      WHERE c.status = 'Active'
        AND COALESCE(ca.outstanding_balance, 0) > 0
        AND oi.invoice_status IN ('Unpaid', 'Partial')
        AND c.latitude IS NOT NULL
        AND c.longitude IS NOT NULL
        AND b.latitude IS NOT NULL
        AND b.longitude IS NOT NULL
    )
    SELECT collector_id, COUNT(*)::int AS eligible_count
    FROM eligible
    GROUP BY collector_id
    `,
    [ids, asOf]
  );
  for (const row of coverEligible.rows) {
    const id = Number(row.collector_id);
    const cur = map.get(id) || { eligibleCount: 0, hasPtpOrFollowUp: false };
    cur.eligibleCount += Number(row.eligible_count) || 0;
    map.set(id, cur);
  }

  const farFlags = await pool.query(
    `
    SELECT c.account_manager_id AS collector_id
    FROM customers c
    JOIN customer_activity ca ON ca.customer_id = c.customer_id
    WHERE c.account_manager_id = ANY($1::int[])
      AND c.status = 'Active'
      AND COALESCE(ca.outstanding_balance, 0) > 0
      AND EXISTS (
        SELECT 1
        FROM field_activity_reports far
        WHERE far.customer_id = c.customer_id
          AND far.activity_type IN ('Promise to Pay', 'Follow-up')
          AND COALESCE(far.is_superseded, false) = false
      )
    GROUP BY c.account_manager_id
    `,
    [ids]
  );
  for (const row of farFlags.rows) {
    const id = Number(row.collector_id);
    const cur = map.get(id) || { eligibleCount: 0, hasPtpOrFollowUp: false };
    cur.hasPtpOrFollowUp = true;
    map.set(id, cur);
  }

  return map;
}

export function mapSawPriorityRow(row) {
  const name = `${row.first_name || ''} ${row.last_name || ''}`.trim() || 'Customer';
  const visit_reasons = Array.isArray(row.visit_reasons) && row.visit_reasons.length
    ? row.visit_reasons
    : buildVisitReasons(row);
  const locationVerified = Boolean(row.location_verified);
  const hasCoords = hasUsableCustomerCoords(row);
  const locationStatus = !hasCoords
    ? 'missing'
    : (locationVerified ? 'verified' : 'unverified');
  return {
    customer_id: row.customer_id,
    collector_id: row.collector_id,
    customer_code: row.customer_code || null,
    customer_name: name,
    address: row.address || '',
    phone: row.contact_phone || '',
    account_manager_id: row.account_manager_id ?? null,
    account_manager_name: row.account_manager_name || null,
    book_status: row.book_status || null,
    territory_name: row.territory_name || null,
    assignment_block: row.assignment_block || null,
    assigned_collector_name: row.assigned_collector_name || null,
    assigned_visit_status: row.assigned_visit_status || null,
    earlier_scheduled_date: row.earlier_scheduled_date || null,
    earlier_collector_id: row.earlier_collector_id ?? null,
    source: row.source === 'covering' ? 'covering' : 'own',
    covering_for: row.covering_for || null,
    effective_collector_id: row.effective_collector_id ?? null,
    missing_coordinates: Boolean(row.missing_coordinates),
    territory_id: row.territory_id ?? null,
    pending_on_primary: Boolean(row.pending_on_primary),
    visit_reasons,
    follow_up_return: Boolean(row.follow_up_return),
    follow_up_chip: row.follow_up_chip || null,
    follow_up_reason: row.follow_up_reason || null,
    follow_up_status: row.follow_up_status || null,
    next_visit_date: row.next_visit_date || null,
    promise_date: row.promise_date || null,
    promised_amount: row.promised_amount != null ? Number(row.promised_amount) : null,
    ptp_remark: row.ptp_remark || row.far_ptp_remark || null,
    followup_remark: row.followup_remark || row.far_followup_remark || null,
    outstanding_balance: Number(row.outstanding_balance) || 0,
    amount_due_now: amountDueNowFromInvoice(row),
    pay_type: row.pay_type || 'full',
    monthly_amount: row.monthly_amount != null ? Number(row.monthly_amount) : null,
    discount_amount: row.discount_amount != null ? Number(row.discount_amount) : null,
    final_obligation: row.final_obligation != null ? Number(row.final_obligation) : null,
    original_maturity_date: row.original_maturity_date || null,
    invoice_status: row.invoice_status,
    due_date: row.due_date,
    days_overdue: row.days_overdue,
    distance_km: row.distance_km,
    balance_norm: row.balance_norm,
    days_norm: row.days_norm,
    distance_norm: row.distance_norm,
    cohort_max_balance: row.cohort_max_balance,
    cohort_max_days: row.cohort_max_days,
    cohort_min_distance: row.cohort_min_distance,
    weight_balance: row.weight_balance,
    weight_days: row.weight_days,
    weight_distance: row.weight_distance,
    score: row.score,
    rank: row.rank,
    route_sequence: row.route_sequence ?? row.routeIndex ?? row.rank ?? null,
    leg_distance_km: row.legDistanceKm ?? null,
    leg_duration_min: row.legDurationMin ?? null,
    generated_at: row.generated_at,
    latitude: hasCoords ? row.cust_lat : null,
    longitude: hasCoords ? row.cust_lon : null,
    location_verified: locationVerified,
    location_status: locationStatus,
    branch_lat: row.branch_lat ?? null,
    branch_lon: row.branch_lon ?? null,
    visit_id: row.visit_id ?? null,
    visit_status: row.visit_status ?? null,
    visit_outcome: row.visit_outcome ?? null,
    visit_remarks: row.visit_remarks ?? null,
    visited_at: row.visited_at ?? null,
    sales_invoice_id: row.sales_invoice_id ?? null,
    is_spot_cash: Boolean(row.is_spot_cash || row.sales_invoice_id),
  };
}

export async function getCollectionAssignmentsForDate(pool, collectorId, scheduledDate) {
  const date = scheduledDate || manilaDateString();
  try {
    const result = await pool.query(
      `SELECT fv.visit_id, fv.customer_id, fv.status, fv.scheduled_date,
              fv.visit_outcome, fv.visit_remarks, fv.visited_at, fv.sales_invoice_id,
              fv.route_sequence
       FROM field_visits fv
       WHERE fv.user_id = $1
         AND fv.visit_type = 'Collection'
         AND fv.scheduled_date = $2::date
         AND fv.status <> 'Cancelled'
       ORDER BY fv.route_sequence ASC NULLS LAST, fv.visit_id ASC`,
      [collectorId, date]
    );
    return result.rows;
  } catch {
    const fallback = await pool.query(
      `SELECT fv.visit_id, fv.customer_id, fv.status, fv.scheduled_date
       FROM field_visits fv
       WHERE fv.user_id = $1
         AND fv.visit_type = 'Collection'
         AND fv.scheduled_date = $2::date
       ORDER BY fv.visit_id ASC`,
      [collectorId, date]
    );
    return fallback.rows;
  }
}

/**
 * Attach visit fields to SAW / extra rows. Used by preview (SAW-rank order) and
 * published assigned routes (visit_id / publish order).
 */
export function mergeAssignedSawStops(scoredRows, extraRows, visitByCustomer) {
  return [...scoredRows, ...extraRows].map((row) => {
    const visit = visitByCustomer.get(Number(row.customer_id));
    const rank = row.rank == null || row.rank === '' ? null : Number(row.rank);
    const score = row.score == null || row.score === '' ? null : Number(row.score);
    const salesInvoiceId = visit?.sales_invoice_id ?? row.sales_invoice_id ?? null;
    const merged = {
      ...row,
      rank: Number.isFinite(rank) ? rank : null,
      score: Number.isFinite(score) ? score : null,
      visit_id: visit?.visit_id ?? null,
      visit_status: visit?.status ?? null,
      visit_outcome: visit?.visit_outcome ?? null,
      visit_remarks: visit?.visit_remarks ?? null,
      visited_at: visit?.visited_at ?? null,
      sales_invoice_id: salesInvoiceId,
      is_spot_cash: Boolean(row.is_spot_cash || salesInvoiceId),
    };
    return {
      ...merged,
      visit_reasons: buildVisitReasons(merged),
    };
  });
}

/**
 * Keep the SAW rank from scoring. Visit status does not assign a new rank.
 * Assigned customers who no longer qualify stay on the list with a blank rank.
 * Preview / unassigned lists may still sort by SAW rank; published routes must not.
 */
export function orderAssignedSawStops(scoredRows, extraRows, visitByCustomer) {
  const withVisit = mergeAssignedSawStops(scoredRows, extraRows, visitByCustomer);
  const sortKey = (rank) => (rank == null ? Number.POSITIVE_INFINITY : rank);
  return withVisit.sort((a, b) => (
    sortKey(a.rank) - sortKey(b.rank) || Number(a.customer_id) - Number(b.customer_id)
  ));
}

/**
 * Published Collection visits for a date — same stop order as BM Published Route
 * (field_visits.visit_id ASC = Confirm & Publish sequence).
 * SAW score/rank stay as metadata; do not re-sort or re-optimize after publish.
 */
export async function computeAssignedSawRoute(pool, {
  collectorId,
  branchId,
  scheduledDate,
  asOfDate,
  // Kept for callers; published assigned routes never reshuffle after Confirm & Publish.
  optimizeRoute: _optimizeRoute = false,
}) {
  const date = scheduledDate || manilaDateString();
  const assignments = await getCollectionAssignmentsForDate(pool, collectorId, date);

  if (!assignments.length) {
    return {
      asOf: asOfDate || manilaDateString(),
      ranked: [],
      stats: { assigned: 0, onRoute: 0, completed: 0, pending: 0 },
      assignmentMode: true,
      published: false,
      scheduledDate: date,
    };
  }

  const assignedIds = new Set(assignments.map((a) => Number(a.customer_id)));
  // Prefer Spot Cash pickup visits (sales_invoice_id set) over general Collection stops
  // when the same customer has both on the day — otherwise Payment falls back to "Balance due".
  const visitByCustomer = new Map();
  for (const assignment of assignments) {
    const key = Number(assignment.customer_id);
    const prev = visitByCustomer.get(key);
    if (!prev) {
      visitByCustomer.set(key, assignment);
      continue;
    }
    const prevSpot = prev.sales_invoice_id != null;
    const nextSpot = assignment.sales_invoice_id != null;
    if (nextSpot && !prevSpot) visitByCustomer.set(key, assignment);
    else if (nextSpot === prevSpot && Number(assignment.visit_id) > Number(prev.visit_id)) {
      visitByCustomer.set(key, assignment);
    }
  }

  const { asOf, ranked, stats } = await computeCollectorSawPriority(pool, {
    collectorId,
    branchId,
    asOfDate,
    scheduledDate: date,
  });

  const filtered = ranked.filter((r) => assignedIds.has(Number(r.customer_id)));
  const rankedIds = new Set(filtered.map((r) => Number(r.customer_id)));
  const missingIds = [...assignedIds].filter((id) => !rankedIds.has(id));
  const extras = missingIds.length
    ? await fetchAssignedCustomersOutsideSaw(pool, missingIds, collectorId, asOf)
    : [];

  const mergedByCustomer = new Map(
    mergeAssignedSawStops(filtered, extras, visitByCustomer)
      .map((row) => [Number(row.customer_id), row])
  );

  // Match BM Published Route: stored sequence, then insertion order for legacy rows.
  // assignments arrive in stored order; a customer keeps its earliest position.
  const publishOrderedVisits = [...assignedIds].map((id) => visitByCustomer.get(id));

  const publishedAssigned = publishOrderedVisits.map((visit, idx) => {
    const row = mergedByCustomer.get(Number(visit.customer_id));
    const base = row || {
      customer_id: visit.customer_id,
      visit_id: visit.visit_id,
      visit_status: visit.status,
      visit_outcome: visit.visit_outcome ?? null,
      visit_remarks: visit.visit_remarks ?? null,
      visited_at: visit.visited_at ?? null,
      sales_invoice_id: visit.sales_invoice_id ?? null,
      is_spot_cash: visit.sales_invoice_id != null,
      rank: null,
      score: null,
    };
    return {
      ...base,
    route_sequence: idx + 1,
    routeIndex: idx + 1,
    };
  });

  const completedCount = publishedAssigned.filter((row) => row.visit_status === 'Completed').length;

  return {
    asOf,
    ranked: publishedAssigned,
    stats: {
      ...stats,
      assigned: assignments.length,
      onRoute: publishedAssigned.length,
      completed: completedCount,
      pending: Math.max(0, publishedAssigned.length - completedCount),
      roadProvider: 'published-order',
    },
    assignmentMode: true,
    published: true,
    scheduledDate: date,
  };
}

/** Assigned stops that no longer qualify for SAW (usually collected in full) still belong on today's route. */
async function fetchAssignedCustomersOutsideSaw(pool, customerIds, collectorId, asOf) {
  const result = await pool.query(
    `SELECT
       c.customer_id,
       c.customer_code,
       c.first_name,
       c.last_name,
       c.address,
       c.address_barangay,
       c.contact_phone,
       c.latitude::FLOAT AS cust_lat,
      c.longitude::FLOAT AS cust_lon,
      COALESCE(c.location_verified, FALSE) AS location_verified,
       COALESCE(ca.outstanding_balance, 0)::FLOAT AS outstanding_balance,
       b.latitude::FLOAT AS branch_lat,
       b.longitude::FLOAT AS branch_lon,
       t.territory_id,
       t.territory_name,
       latest_inv.due_date,
       latest_inv.pay_type,
       latest_inv.monthly_amount,
       latest_inv.discount_amount,
       latest_inv.final_obligation
     FROM customers c
     LEFT JOIN customer_activity ca ON ca.customer_id = c.customer_id
     LEFT JOIN branches b ON b.id = c.branch_id
     LEFT JOIN territories t ON t.territory_id = c.territory_id
     LEFT JOIN LATERAL (
       SELECT si.due_date, si.pay_type, si.monthly_amount, si.discount_amount, si.final_obligation
       FROM sales_invoices si
       WHERE si.customer_id = c.customer_id
         AND si.status IN ('Confirmed', 'Pending Review')
       ORDER BY si.sales_invoices_id DESC
       LIMIT 1
     ) latest_inv ON TRUE
     WHERE c.customer_id = ANY($1::int[])
     ORDER BY c.last_name, c.first_name`,
    [customerIds]
  );

  return result.rows.map((row) => {
    const hasCoords = hasUsableCustomerCoords(row)
      && hasUsableCustomerCoords({ latitude: row.branch_lat, longitude: row.branch_lon });
    const balance = Number(row.outstanding_balance) || 0;
    return {
      customer_id: row.customer_id,
      customer_code: row.customer_code || null,
      collector_id: collectorId,
      first_name: row.first_name,
      last_name: row.last_name,
      address: row.address,
      address_barangay: row.address_barangay,
      contact_phone: row.contact_phone,
      outstanding_balance: balance,
      invoice_status: balance > 0 ? 'Partial' : 'Paid',
      due_date: row.due_date,
      pay_type: row.pay_type || null,
      monthly_amount: row.monthly_amount != null ? Number(row.monthly_amount) : null,
      discount_amount: row.discount_amount != null ? Number(row.discount_amount) : null,
      final_obligation: row.final_obligation != null ? Number(row.final_obligation) : null,
      days_overdue: daysOverdueFromDueDate(asOf, row.due_date),
      distance_km: hasCoords
        ? haversineKm(row.branch_lat, row.branch_lon, row.cust_lat, row.cust_lon)
        : 0,
      cust_lat: row.cust_lat,
      cust_lon: row.cust_lon,
      location_verified: row.location_verified,
      branch_lat: row.branch_lat,
      branch_lon: row.branch_lon,
      territory_id: row.territory_id,
      territory_name: row.territory_name,
      missing_coordinates: !hasUsableCustomerCoords(row),
      score: null,
      rank: null,
      generated_at: asOf,
    };
  });
}

/**
 * Preview an optimized visiting order for selected customers without publishing.
 * Uses the same Priority-Aware optimizer as the Collector published route.
 */
export async function previewCollectionRoute(pool, {
  collectorId,
  branchId,
  customerIds,
  scheduledDate,
  asOfDate,
  preserveOrder = false,
  includeGeometry = true,
}) {
  const date = scheduledDate || manilaDateString();
  const asOf = asOfDate || date;
  // Keep first-seen order when preserveOrder (BM drag / selection sequence).
  const orderedIds = [];
  const seenIds = new Set();
  for (const raw of customerIds || []) {
    const id = Number(raw);
    if (!Number.isFinite(id) || id <= 0 || seenIds.has(id)) continue;
    seenIds.add(id);
    orderedIds.push(id);
  }
  if (!orderedIds.length) {
    return {
      asOf,
      ranked: [],
      stats: { selected: 0, optimized: 0, roadProvider: null, routePolyline: null },
      depot: null,
      routePolyline: null,
      scheduledDate: date,
      published: false,
    };
  }

  const { ranked } = await computeCollectorSawPriority(pool, {
    collectorId,
    branchId,
    asOfDate: asOf,
    scheduledDate: date,
  });
  const byId = new Map(ranked.map((r) => [Number(r.customer_id), r]));
  const selected = [];
  const missingIds = [];
  for (const id of orderedIds) {
    const hit = byId.get(id);
    if (hit) selected.push(hit);
    else missingIds.push(id);
  }
  const extras = missingIds.length
    ? await fetchAssignedCustomersOutsideSaw(pool, missingIds, collectorId, asOf)
    : [];
  const extrasById = new Map(extras.map((r) => [Number(r.customer_id), r]));
  let combined;
  if (preserveOrder) {
    combined = orderedIds
      .map((id) => byId.get(id) || extrasById.get(id))
      .filter(Boolean)
      .map((row, idx) => ({ ...row, route_sequence: idx + 1, routeIndex: idx + 1 }));
  } else {
    combined = orderAssignedSawStops(selected, extras, new Map());
  }

  let depotLat = combined[0]?.branch_lat ?? null;
  let depotLon = combined[0]?.branch_lon ?? null;
  if (!hasUsableCustomerCoords({ latitude: depotLat, longitude: depotLon }) && branchId != null) {
    const bRes = await pool.query(
      `SELECT latitude::float AS lat, longitude::float AS lon FROM branches WHERE id = $1`,
      [branchId]
    );
    depotLat = bRes.rows[0]?.lat ?? null;
    depotLon = bRes.rows[0]?.lon ?? null;
  }
  const hasDepot = hasUsableCustomerCoords({ latitude: depotLat, longitude: depotLon });
  depotLat = Number(depotLat);
  depotLon = Number(depotLon);

  let optimized = combined.map((row, idx) => ({
    ...row,
    route_sequence: idx + 1,
    routeIndex: idx + 1,
  }));
  let roadProvider = preserveOrder ? 'manual-order' : 'priority-order';
  let naiveTotals = { distanceKm: null, durationMin: null };
  let routePolyline = null;
  let driveDistanceKm = null;
  let driveDurationMin = null;
  let geometryAvailable = false;

  if (hasDepot && combined.length >= 1) {
    const coordRows = combined.filter((r) => hasUsableCustomerCoords(r));
    let costMatrix = null;
    let distanceMatrixKm = null;
    let durationMatrixMin = null;
    if (coordRows.length >= 1) {
      const waypointsLonLat = [
        [depotLon, depotLat],
        ...coordRows.map((r) => [Number(r.cust_lon), Number(r.cust_lat)]),
      ];
      if (coordRows.length >= 2 && !preserveOrder) {
        try {
          const table = await Promise.race([
            osrmDrivingTable(waypointsLonLat),
            new Promise((_, reject) => setTimeout(() => reject(new Error('OSRM table timeout')), 4500)),
          ]);
          costMatrix = table.durationsMin;
          distanceMatrixKm = table.distancesKm;
          durationMatrixMin = table.durationsMin;
          roadProvider = 'osrm';
        } catch {
          roadProvider = 'haversine-fallback';
        }
      }
      if (!distanceMatrixKm) {
        const hv = buildHaversineMatrix(
          { lat: depotLat, lon: depotLon },
          coordRows.map((r) => ({ lat: Number(r.cust_lat), lon: Number(r.cust_lon) }))
        );
        distanceMatrixKm = hv;
        durationMatrixMin = hv.map((row) => row.map((km) => (
          Number.isFinite(km) ? Math.round((km / 25) * 60 * 10) / 10 : null
        )));
        if (!costMatrix) costMatrix = durationMatrixMin;
        if (roadProvider !== 'osrm') {
          roadProvider = preserveOrder ? 'manual-order-haversine' : 'haversine-fallback';
        }
      }
    }
    const withMatrixIndex = coordRows.map((row, idx) => ({ ...row, _matrixIndex: idx + 1 }));
    const sawNaiveOrder = sortStopsBySaw(withMatrixIndex);
    naiveTotals = pathTotalsFromMatrices(sawNaiveOrder, distanceMatrixKm, durationMatrixMin);

    if (!preserveOrder) {
      // Zone-grouped NN + 2-opt; SAW rank stays on each stop unchanged.
      optimized = optimizeZoneAwareRoute({
        depot: { lat: depotLat, lon: depotLon },
        stops: combined,
        costMatrix,
        distanceMatrixKm,
        durationMatrixMin,
      });
    } else {
      // Attach leg estimates from the matrix for the preserved sequence.
      let prev = 0;
      const nodeByRow = new Map(coordRows.map((row, i) => [row, i + 1]));
      optimized = combined.map((row, idx) => {
        const node = nodeByRow.get(row);
        const legDist = node && Array.isArray(distanceMatrixKm) && Number.isFinite(distanceMatrixKm[prev]?.[node])
          ? Math.round(Number(distanceMatrixKm[prev][node]) * 10) / 10
          : null;
        const legDur = node && Array.isArray(durationMatrixMin) && Number.isFinite(durationMatrixMin[prev]?.[node])
          ? Math.round(Number(durationMatrixMin[prev][node]) * 10) / 10
          : null;
        if (node) prev = node;
        return {
          ...row,
          route_sequence: idx + 1,
          routeIndex: idx + 1,
          legDistanceKm: legDist,
          legDurationMin: legDur,
        };
      });
    }

    // Road geometry for the final visit order — never invent straight-line polylines.
    const orderedCoords = optimized.filter((r) => hasUsableCustomerCoords(r));
    if (includeGeometry && orderedCoords.length >= 1) {
      const routeWaypoints = [
        [depotLon, depotLat],
        ...orderedCoords.map((r) => [Number(r.cust_lon), Number(r.cust_lat)]),
      ];
      try {
        const route = await osrmDrivingRouteReliable(routeWaypoints, { timeoutMs: 12000 });
        if (route?.positions?.length >= 2) {
          routePolyline = route.positions;
          driveDistanceKm = route.distanceKm;
          driveDurationMin = route.durationMin;
          geometryAvailable = true;
          if (roadProvider === 'haversine-fallback' || String(roadProvider).startsWith('manual-order')) {
            roadProvider = route.provider === 'osrm-legs' ? 'osrm-route-only' : 'osrm-route-only';
          } else if (roadProvider !== 'osrm') {
            roadProvider = 'osrm-route-only';
          } else if (route.provider === 'osrm-legs') {
            roadProvider = 'osrm-route-only';
          }
        }
      } catch (err) {
        console.warn(
          '[previewCollectionRoute] OSRM route geometry unavailable:',
          err?.message || 'unknown'
        );
      }
    }
  }

  const routeEstimate = buildRouteEstimate({
    optimizedRows: optimized,
    naiveTotals,
    roadProvider,
    driveDistanceKm,
    driveDurationMin,
    geometryAvailable,
  });

  return {
    asOf,
    ranked: optimized,
    depot: hasDepot ? { lat: depotLat, lon: depotLon } : null,
    routePolyline,
    stats: {
      selected: orderedIds.length,
      optimized: optimized.length,
      roadProvider,
      blocked: optimized.filter((r) => r.assignment_block).length,
      missingCoordinates: optimized.filter((r) => !hasUsableCustomerCoords(r)).length,
      zones: [...new Set(optimized.map((r) => r.territory_name).filter(Boolean))],
      routeEstimate,
      routePolyline,
      geometryAvailable,
      depot: hasDepot ? { lat: depotLat, lon: depotLon } : null,
    },
    scheduledDate: date,
    published: false,
  };
}

/**
 * Pre-publish eligibility map for general Collection assignment.
 * Keys = customer_id; value = ok:true or { ok:false, reason }.
 */
async function loadPublishEligibilityMap(client, {
  collectorId,
  branchId,
  customerIds,
  scheduledDate,
}) {
  const map = new Map();
  if (!customerIds.length) return map;

  const covers = await loadActiveCoversForCoveringCollector(client, {
    coveringCollectorId: collectorId,
    workDate: scheduledDate,
  });
  const coveredPrimaryIds = new Set(
    covers.map((c) => Number(c.primary_collector_id)).filter((n) => n > 0)
  );

  const result = await client.query(
    `
    WITH invoice_payments AS (
      SELECT ch.sales_id, COALESCE(SUM(ch.payment_amount), 0) AS paid
      FROM credit_history ch
      WHERE ch.sales_id IS NOT NULL
      GROUP BY ch.sales_id
    ),
    open_overdue AS (
      SELECT
        si.customer_id,
        CASE
          WHEN COALESCE(ip.paid, 0) >= COALESCE(si.final_obligation, si.total_amount) THEN 'Paid'
          WHEN COALESCE(ip.paid, 0) > 0 THEN 'Partial'
          ELSE 'Unpaid'
        END AS invoice_status
      FROM sales_invoices si
      LEFT JOIN invoice_payments ip ON ip.sales_id = si.sales_invoices_id
      WHERE si.status IN ('Confirmed', 'Pending Review')
        AND si.due_date IS NOT NULL
        AND si.due_date <= $3::date
        AND si.customer_id = ANY($1::int[])
    ),
    follow_return AS (
      SELECT DISTINCT ON (far.customer_id) far.customer_id, far.follow_up_reason, far.assignee_collector_id
      FROM field_activity_reports far
      WHERE far.customer_id = ANY($1::int[])
        AND far.follow_up_status = 'open'
        AND COALESCE(far.is_superseded, false) = false
        AND far.follow_up_reason IN ('ptp', 'retry', 'return_visit')
        AND far.next_visit_date IS NOT NULL
        AND far.next_visit_date <= $3::date
      ORDER BY far.customer_id, far.created_at DESC
    )
    SELECT
      c.customer_id,
      c.status AS customer_status,
      c.branch_id,
      c.account_manager_id,
      c.territory_id,
      c.latitude::float AS latitude,
      c.longitude::float AS longitude,
      COALESCE(ca.outstanding_balance, 0)::float AS outstanding_balance,
      EXISTS (
        SELECT 1 FROM open_overdue oi
        WHERE oi.customer_id = c.customer_id
          AND oi.invoice_status IN ('Unpaid', 'Partial')
      ) AS has_overdue_open,
      EXISTS (
        SELECT 1 FROM follow_return fr WHERE fr.customer_id = c.customer_id
      ) AS has_follow_up_return,
      EXISTS (
        SELECT 1 FROM follow_return fr
        WHERE fr.customer_id = c.customer_id
          AND fr.follow_up_reason = 'return_visit'
          AND fr.assignee_collector_id = $4
      ) AS has_assigned_return
    FROM customers c
    LEFT JOIN customer_activity ca ON ca.customer_id = c.customer_id
    WHERE c.customer_id = ANY($1::int[])
      AND c.branch_id = $2
    `,
    [customerIds, branchId, scheduledDate, collectorId]
  );

  const found = new Set();
  for (const row of result.rows) {
    const id = Number(row.customer_id);
    found.add(id);
    if (String(row.customer_status) !== 'Active') {
      map.set(id, { ok: false, reason: 'inactive_customer' });
      continue;
    }
    if (!(Number(row.outstanding_balance) > 0)) {
      map.set(id, { ok: false, reason: 'no_balance' });
      continue;
    }
    if (!row.has_overdue_open && !row.has_follow_up_return) {
      map.set(id, { ok: false, reason: 'not_overdue' });
      continue;
    }
    const am = Number(row.account_manager_id);
    const inOwnBook = am === Number(collectorId) || row.has_assigned_return;
    const inCover = coveredPrimaryIds.has(am) && covers.some((cover) => {
      if (Number(cover.primary_collector_id) !== am) return false;
      const zone = cover.zone_id ?? cover.territory_id ?? null;
      return zone == null || zone === '' || Number(zone) === Number(row.territory_id);
    });
    if (!inOwnBook && !inCover) {
      map.set(id, { ok: false, reason: 'not_in_book' });
      continue;
    }
    if (!hasUsableCustomerCoords(row)) {
      map.set(id, { ok: false, reason: 'missing_coordinates' });
      continue;
    }
    map.set(id, { ok: true });
  }
  for (const id of customerIds) {
    if (!found.has(id) && !map.has(id)) {
      map.set(id, { ok: false, reason: 'not_in_branch' });
    }
  }
  return map;
}

async function buildDispatchSnapshots(client, { customerIds, scheduledDate }) {
  const ids = (customerIds || []).map(Number).filter((n) => Number.isFinite(n) && n > 0);
  const map = new Map();
  if (!ids.length) return map;

  const balRes = await client.query(
    `
    WITH invoice_payments AS (
      SELECT ch.sales_id, COALESCE(SUM(ch.payment_amount), 0) AS paid
      FROM credit_history ch
      WHERE ch.sales_id IS NOT NULL
      GROUP BY ch.sales_id
    )
    SELECT
      c.customer_id,
      COALESCE(ca.outstanding_balance, 0)::float AS outstanding_balance,
      (
        SELECT MIN(si.due_date)::text
        FROM sales_invoices si
        LEFT JOIN invoice_payments ip ON ip.sales_id = si.sales_invoices_id
        WHERE si.customer_id = c.customer_id
          AND si.status IN ('Confirmed', 'Pending Review')
          AND si.due_date IS NOT NULL
          AND COALESCE(ip.paid, 0) < si.total_amount
      ) AS due_date,
      si_open.pay_type,
      si_open.monthly_amount,
      si_open.sales_invoice_id
    FROM customers c
    LEFT JOIN customer_activity ca ON ca.customer_id = c.customer_id
    LEFT JOIN LATERAL (
      SELECT si.sales_invoices_id AS sales_invoice_id, si.pay_type, si.monthly_amount
      FROM sales_invoices si
      LEFT JOIN invoice_payments ip ON ip.sales_id = si.sales_invoices_id
      WHERE si.customer_id = c.customer_id
        AND si.status IN ('Confirmed', 'Pending Review')
        AND si.due_date IS NOT NULL
        AND COALESCE(ip.paid, 0) < si.total_amount
      ORDER BY si.due_date ASC, si.sales_invoices_id ASC
      LIMIT 1
    ) si_open ON true
    WHERE c.customer_id = ANY($1::int[])
    `,
    [ids]
  );

  let followMap = new Map();
  try {
    const { loadOpenFollowUpsByCustomer } = await import('./collectionFollowUp.js');
    followMap = await loadOpenFollowUpsByCustomer(client, ids, scheduledDate);
  } catch {
    followMap = new Map();
  }

  for (const row of balRes.rows) {
    const id = Number(row.customer_id);
    const fu = followMap.get(id);
    const reason = fu?.follow_up_reason || null;
    const daysOverdue = daysOverdueFromDueDate(scheduledDate, row.due_date);
    const flags = {
      days_overdue: daysOverdue,
      due_date: row.due_date,
      invoice_status: row.due_date ? 'Unpaid' : null,
      sales_invoice_id: row.sales_invoice_id,
      outstanding_balance: Number(row.outstanding_balance) || 0,
      has_promise_to_pay: reason === 'ptp',
      has_follow_up: reason === 'retry'
        || reason === 'return_visit'
        || reason === 'bm_review'
        || reason === 'dispute_hold',
      follow_up_chip: fu?.chip || null,
      follow_up_reason: reason,
      ptp_remark: reason === 'ptp' ? (fu?.remarks || null) : null,
      followup_remark: (reason === 'retry' || reason === 'return_visit'
        || reason === 'bm_review' || reason === 'dispute_hold')
        ? (fu?.remarks || null)
        : null,
    };
    map.set(id, {
      outstanding_balance: Number(row.outstanding_balance) || 0,
      due_date: row.due_date || null,
      days_overdue: daysOverdue,
      amount_due: amountDueNowFromInvoice({
        outstanding_balance: row.outstanding_balance,
        pay_type: row.pay_type,
        monthly_amount: row.monthly_amount,
      }),
      visit_reasons: buildVisitReasons(flags),
      follow_up_chip: fu?.chip || null,
      follow_up_reason: reason,
      followup_remark: flags.followup_remark || null,
      ptp_remark: flags.ptp_remark || null,
      snapshotted_at: scheduledDate,
    });
  }
  return map;
}

export async function assignCollectionVisits(pool, {
  collectorId,
  branchId,
  customerIds,
  scheduledDate,
}) {
  const date = scheduledDate || manilaDateString();
  const uniqueIds = [...new Set(customerIds.map(Number).filter((n) => Number.isFinite(n) && n > 0))];
  const created = [];
  const skipped = [];

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const eligibility = await loadPublishEligibilityMap(client, {
      collectorId,
      branchId,
      customerIds: uniqueIds,
      scheduledDate: date,
    });
    const snapshots = await buildDispatchSnapshots(client, {
      customerIds: uniqueIds,
      scheduledDate: date,
    });
    const covers = await loadActiveCoversForCoveringCollector(client, {
      coveringCollectorId: collectorId,
      workDate: date,
    });
    const coveredPrimaryIds = new Set(
      covers.map((c) => Number(c.primary_collector_id)).filter((n) => n > 0)
    );

    await client.query(
      `WITH day_visits AS (
         SELECT visit_id, route_sequence,
                ROW_NUMBER() OVER (ORDER BY route_sequence ASC NULLS LAST, visit_id ASC)::int AS seq
         FROM field_visits
         WHERE user_id = $1 AND visit_type = 'Collection' AND scheduled_date = $2::date
       )
       UPDATE field_visits fv SET route_sequence = d.seq
       FROM day_visits d
       WHERE fv.visit_id = d.visit_id AND fv.route_sequence IS DISTINCT FROM d.seq`,
      [collectorId, date]
    );
    const seqRes = await client.query(
      `SELECT COALESCE(MAX(route_sequence), 0)::int AS last_seq
       FROM field_visits
       WHERE user_id = $1 AND visit_type = 'Collection' AND scheduled_date = $2::date`,
      [collectorId, date]
    );
    let nextSeq = Number(seqRes.rows[0]?.last_seq) || 0;

    for (const customerId of uniqueIds) {
      const gate = eligibility.get(customerId);
      if (!gate?.ok) {
        skipped.push({
          customer_id: customerId,
          reason: gate?.reason || 'not_eligible',
        });
        continue;
      }

      // Same customer + same date: one general (non-invoice) Collection visit for any collector.
      // Spot Cash invoice-specific visits are tracked separately via sales_invoice_id.
      const existing = await client.query(
        `SELECT fv.visit_id, fv.user_id, fv.status,
                COALESCE(NULLIF(TRIM(CONCAT_WS(' ', u.first_name, u.last_name)), ''), 'Collector') AS collector_name
         FROM field_visits fv
         JOIN users u ON u.id = fv.user_id
         WHERE fv.customer_id = $1
           AND fv.visit_type = 'Collection'
           AND fv.scheduled_date = $2::date
           AND fv.sales_invoice_id IS NULL
           AND fv.status IN ('Pending', 'Completed')
         ORDER BY fv.visit_id ASC
         LIMIT 1
         FOR UPDATE`,
        [customerId, date]
      );
      if (existing.rows.length) {
        const row = existing.rows[0];
        const visitOwner = Number(row.user_id);
        const sameCollector = visitOwner === Number(collectorId);
        if (sameCollector) {
        skipped.push({
          customer_id: customerId,
          reason: 'already_scheduled',
            visit_id: row.visit_id,
            assigned_collector_id: row.user_id,
            assigned_collector_name: row.collector_name,
            visit_status: row.status,
        });
        continue;
        }
        // Transfer Pending visit from absent Primary when this collector is covering their book.
        if (
          String(row.status) === 'Pending'
          && coveredPrimaryIds.has(visitOwner)
        ) {
          await client.query(
            `DELETE FROM field_visits
             WHERE visit_id = $1
               AND user_id = $2
               AND status = 'Pending'
               AND sales_invoice_id IS NULL`,
            [row.visit_id, visitOwner]
          );
        } else {
          skipped.push({
            customer_id: customerId,
            reason: 'assigned_to_other_collector',
            visit_id: row.visit_id,
            assigned_collector_id: row.user_id,
            assigned_collector_name: row.collector_name,
            visit_status: row.status,
          });
          continue;
        }
      }

      // Block a later-date publish while any earlier open Pending still exists.
      const earlierOpen = await client.query(
        `SELECT fv.visit_id, fv.user_id, fv.status,
                fv.scheduled_date::text AS earlier_scheduled_date,
                COALESCE(NULLIF(TRIM(CONCAT_WS(' ', u.first_name, u.last_name)), ''), 'Collector') AS collector_name
         FROM field_visits fv
         JOIN users u ON u.id = fv.user_id
         WHERE fv.customer_id = $1
           AND fv.visit_type = 'Collection'
           AND fv.scheduled_date < $2::date
           AND fv.sales_invoice_id IS NULL
           AND fv.status = 'Pending'
         ORDER BY fv.scheduled_date DESC, fv.visit_id DESC
         LIMIT 1
         FOR UPDATE`,
        [customerId, date]
      );
      if (earlierOpen.rows.length) {
        const row = earlierOpen.rows[0];
        skipped.push({
          customer_id: customerId,
          reason: 'open_pending_earlier',
          visit_id: row.visit_id,
          assigned_collector_id: row.user_id,
          assigned_collector_name: row.collector_name,
          visit_status: row.status,
          earlier_scheduled_date: row.earlier_scheduled_date,
        });
        continue;
      }

      try {
        const snapshot = snapshots.get(customerId) || {
          outstanding_balance: null,
          visit_reasons: [],
          snapshotted_at: date,
        };
      const ins = await client.query(
          `INSERT INTO field_visits (
             customer_id, user_id, visit_type, scheduled_date, status, sales_invoice_id,
             dispatch_snapshot_json, route_sequence
           )
           VALUES ($1, $2, 'Collection', $3::date, 'Pending', NULL, $4::jsonb, $5)
         RETURNING visit_id, customer_id, scheduled_date, status, route_sequence`,
          [customerId, collectorId, date, JSON.stringify(snapshot), nextSeq + 1]
      );
      nextSeq += 1;
      created.push(ins.rows[0]);
      } catch (insertErr) {
        // Concurrent insert race — unique index may reject duplicates.
        if (insertErr?.code === '23505') {
          skipped.push({
            customer_id: customerId,
            reason: 'assignment_conflict',
          });
          continue;
        }
        throw insertErr;
      }
    }
    await client.query('COMMIT');
    return { created, skipped, scheduledDate: date };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Assisted rebook: clear this collector's earlier Pending stops, then return
 * customers that are eligible to publish on the target date (BM still confirms).
 * Does not silently create visits and never touches Completed / Spot Cash rows.
 */
export async function rebookIncompleteCollectionVisits(pool, {
  collectorId,
  branchId,
  targetDate,
  fromDates = null,
}) {
  const date = targetDate || manilaDateString();
  const dateFilter = Array.isArray(fromDates)
    ? [...new Set(fromDates.map((d) => String(d || '').slice(0, 10)).filter(Boolean))]
    : null;

  const params = [collectorId, date];
  let fromSql = '';
  if (dateFilter?.length) {
    params.push(dateFilter);
    fromSql = ` AND fv.scheduled_date = ANY($${params.length}::date[])`;
  }

  // Own-book earlier Pendings on this collector.
  const removedOwnRes = await pool.query(
    `DELETE FROM field_visits fv
     USING customers c
     WHERE fv.customer_id = c.customer_id
       AND fv.user_id = $1
       AND c.account_manager_id = $1
       AND fv.visit_type = 'Collection'
       AND fv.scheduled_date < $2::date
       AND fv.sales_invoice_id IS NULL
       AND fv.status = 'Pending'
       ${fromSql}
     RETURNING fv.visit_id, fv.customer_id, fv.scheduled_date::text AS scheduled_date, fv.status,
               false AS handoff_from_cover`,
    params
  );

  // Expired-cover Pendings sitting on covering collectors → clear so primary can republish.
  const handoffParams = [collectorId, date];
  let handoffFromSql = '';
  if (dateFilter?.length) {
    handoffParams.push(dateFilter);
    handoffFromSql = ` AND fv.scheduled_date = ANY($${handoffParams.length}::date[])`;
  }
  const removedHandoffRes = await pool.query(
    `DELETE FROM field_visits fv
     USING customers c, collector_book_coverage cbc
     WHERE fv.customer_id = c.customer_id
       AND c.account_manager_id = $1
       AND fv.user_id <> $1
       AND fv.visit_type = 'Collection'
       AND fv.sales_invoice_id IS NULL
       AND fv.status = 'Pending'
       AND fv.scheduled_date < $2::date
       AND cbc.covering_collector_id = fv.user_id
       AND cbc.primary_collector_id = $1
       AND cbc.status = 'Active'
       AND fv.scheduled_date >= cbc.start_date
       AND fv.scheduled_date <= cbc.end_date
       AND cbc.end_date < $2::date
       ${handoffFromSql}
     RETURNING fv.visit_id, fv.customer_id, fv.scheduled_date::text AS scheduled_date, fv.status,
               true AS handoff_from_cover`,
    handoffParams
  );

  const removed = [...removedOwnRes.rows, ...removedHandoffRes.rows];
  const removedCustomerIds = [...new Set(removed.map((r) => Number(r.customer_id)).filter((n) => n > 0))];

  const { ranked, incompletePending } = await computeCollectorSawPriority(pool, {
    collectorId,
    branchId,
    asOfDate: date,
    scheduledDate: date,
    includeCoverage: true,
  });

  const removedSet = new Set(removedCustomerIds);
  const candidateCustomerIds = ranked
    .filter((row) => removedSet.has(Number(row.customer_id)) && !row.assignment_block)
    .map((row) => Number(row.customer_id));

  const stillBlocked = ranked
    .filter((row) => removedSet.has(Number(row.customer_id)) && row.assignment_block)
    .map((row) => ({
      customer_id: Number(row.customer_id),
      assignment_block: row.assignment_block,
      earlier_scheduled_date: row.earlier_scheduled_date || null,
      assigned_collector_name: row.assigned_collector_name || null,
    }));

  return {
    targetDate: date,
    removed,
    removedCount: removed.length,
    removedCustomerIds,
    candidateCustomerIds,
    stillBlocked,
    incompletePending: incompletePending || [],
    handoffClearedCount: removedHandoffRes.rows.length,
  };
}

/**
 * Remove Pending general Collection visits for a collector/work date.
 * Never deletes Completed or Spot Cash (sales_invoice_id set) visits.
 */
export async function unpublishCollectionVisits(pool, {
  collectorId,
  customerIds = null,
  scheduledDate,
}) {
  const date = scheduledDate || manilaDateString();
  const ids = Array.isArray(customerIds)
    ? [...new Set(customerIds.map(Number).filter((n) => Number.isFinite(n) && n > 0))]
    : null;

  const params = [collectorId, date];
  let customerSql = '';
  if (ids?.length) {
    params.push(ids);
    customerSql = ` AND customer_id = ANY($${params.length}::int[])`;
  }

  const result = await pool.query(
    `DELETE FROM field_visits
     WHERE user_id = $1
       AND visit_type = 'Collection'
       AND scheduled_date = $2::date
       AND sales_invoice_id IS NULL
       AND status = 'Pending'
       ${customerSql}
     RETURNING visit_id, customer_id, scheduled_date::text AS scheduled_date, status`,
    params
  );

  return {
    removed: result.rows,
    scheduledDate: date,
    removedCount: result.rows.length,
  };
}

function finiteOrNull(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export async function persistSawResults(pool, rankedRows, { replaceAll = false } = {}) {
  const scoredRows = rankedRows.filter(
    (row) => Number.isFinite(Number(row.score)) && Number.isFinite(Number(row.rank))
  );
  if (!scoredRows.length) {
    if (replaceAll) await pool.query(`DELETE FROM saw_results`);
    return 0;
  }

  const customerIds = scoredRows.map((r) => Number(r.customer_id));
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (replaceAll) {
      await client.query(`DELETE FROM saw_results`);
    } else {
      await client.query(
        `DELETE FROM saw_results WHERE customer_id = ANY($1::int[])`,
        [customerIds]
      );
    }
    for (const row of scoredRows) {
      await client.query(
        `INSERT INTO saw_results (
           customer_id, score, ranking, generated_at,
           outstanding_balance, days_overdue, distance_km,
           balance_norm, days_norm, distance_norm,
           cohort_max_balance, cohort_max_days, cohort_min_distance,
           weight_balance, weight_days, weight_distance
         )
         VALUES (
           $1, $2, $3, CURRENT_TIMESTAMP,
           $4, $5, $6,
           $7, $8, $9,
           $10, $11, $12,
           $13, $14, $15
         )`,
        [
          Number(row.customer_id),
          row.score,
          row.rank,
          finiteOrNull(row.outstanding_balance),
          finiteOrNull(row.days_overdue) == null ? null : Math.round(Number(row.days_overdue)),
          finiteOrNull(row.distance_km),
          finiteOrNull(row.balance_norm),
          finiteOrNull(row.days_norm),
          finiteOrNull(row.distance_norm),
          finiteOrNull(row.cohort_max_balance),
          finiteOrNull(row.cohort_max_days) == null ? null : Math.round(Number(row.cohort_max_days)),
          finiteOrNull(row.cohort_min_distance),
          finiteOrNull(row.weight_balance),
          finiteOrNull(row.weight_days),
          finiteOrNull(row.weight_distance),
        ]
      );
    }
    await client.query('COMMIT');
    return scoredRows.length;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Create or reuse an invoice-specific Collection visit for a Spot Cash Cash pickup.
 * Does not collide with general SAW Collection stops for the same customer/day.
 */
export async function assignSpotCashPickupVisit(pool, {
  collectorId,
  branchId,
  customerId,
  invoiceId,
  scheduledDate,
}) {
  const date = scheduledDate || manilaDateString();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const cust = await client.query(
      `SELECT customer_id FROM customers WHERE customer_id = $1 AND branch_id = $2`,
      [customerId, branchId]
    );
    if (!cust.rows.length) {
      await client.query('ROLLBACK');
      return { ok: false, reason: 'not_in_branch' };
    }

    const linked = await client.query(
      `SELECT fv.visit_id, fv.user_id, fv.status,
              COALESCE(NULLIF(TRIM(CONCAT_WS(' ', u.first_name, u.last_name)), ''), u.full_name, 'Collector') AS collector_name
       FROM field_visits fv
       JOIN users u ON u.id = fv.user_id
       WHERE fv.sales_invoice_id = $1
         AND fv.visit_type = 'Collection'
         AND fv.scheduled_date = $2::date
         AND fv.status IN ('Pending', 'Completed')
       ORDER BY fv.visit_id DESC
       LIMIT 1
       FOR UPDATE`,
      [invoiceId, date]
    );

    if (linked.rows.length) {
      const row = linked.rows[0];
      if (Number(row.user_id) !== Number(collectorId)) {
        await client.query('ROLLBACK');
        return {
          ok: false,
          reason: 'assigned_to_other_collector',
          visit_id: row.visit_id,
          assigned_collector_id: row.user_id,
          assigned_collector_name: row.collector_name,
          visit_status: row.status,
        };
      }
      await client.query(
        `UPDATE sales_invoices
         SET spot_cash_pickup_visit_id = $1, updated_at = CURRENT_TIMESTAMP
         WHERE sales_invoices_id = $2`,
        [row.visit_id, invoiceId]
      );
      await client.query('COMMIT');
      return {
        ok: true,
        created: false,
        visit_id: row.visit_id,
        visit_status: row.status,
        scheduledDate: date,
      };
    }

    const ins = await client.query(
      `INSERT INTO field_visits (customer_id, user_id, visit_type, scheduled_date, status, sales_invoice_id)
       VALUES ($1, $2, 'Collection', $3::date, 'Pending', $4)
       RETURNING visit_id, status`,
      [customerId, collectorId, date, invoiceId]
    );
    const visit = ins.rows[0];
    await client.query(
      `UPDATE sales_invoices
       SET spot_cash_pickup_visit_id = $1, updated_at = CURRENT_TIMESTAMP
       WHERE sales_invoices_id = $2`,
      [visit.visit_id, invoiceId]
    );
    await client.query('COMMIT');
    return {
      ok: true,
      created: true,
      visit_id: visit.visit_id,
      visit_status: visit.status,
      scheduledDate: date,
    };
  } catch (err) {
    await client.query('ROLLBACK');
    if (err?.code === '23505') {
      return { ok: false, reason: 'assignment_conflict' };
    }
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Suggest collectors for Spot Cash Cash same-day pickups using SAW proximity:
 * prefer a collector who already has a published Collection stop near the pickup
 * customer today (Haversine, same distance idea as SAW's 30% distance factor).
 * Falls back to portfolio account manager, then branch→customer distance.
 *
 * @param {import('pg').Pool} pool
 * @param {{ branchId: number, scheduledDate?: string, pickups: Array<{ customer_id: number, cust_lat?: number|null, cust_lon?: number|null, account_manager_id?: number|null, branch_lat?: number|null, branch_lon?: number|null }> }} args
 */
export async function suggestCollectorsForSpotCashPickups(pool, {
  branchId,
  scheduledDate,
  pickups = [],
}) {
  const date = scheduledDate || manilaDateString();
  if (!pickups.length || branchId == null) return new Map();

  const collectorsRes = await pool.query(
    `SELECT u.id,
            COALESCE(NULLIF(TRIM(u.full_name), ''), NULLIF(TRIM(CONCAT_WS(' ', u.first_name, u.last_name)), ''), u.email) AS name
     FROM users u
     JOIN roles r ON r.role_id = u.role_id
     WHERE u.branch_id = $1
       AND r.slug = 'collector'
       AND COALESCE(u.status, 'Active') = 'Active'
     ORDER BY name ASC`,
    [branchId]
  );
  const collectors = collectorsRes.rows.map((r) => ({
    id: Number(r.id),
    name: r.name || `Collector ${r.id}`,
  }));
  if (!collectors.length) return new Map();

  const stopsRes = await pool.query(
    `SELECT fv.user_id AS collector_id,
            fv.customer_id,
            COALESCE(NULLIF(TRIM(CONCAT_WS(' ', c.first_name, c.last_name)), ''), 'Customer') AS stop_customer_name,
            c.latitude::float AS stop_lat,
            COALESCE(c.location_verified, FALSE) AS location_verified,
            c.longitude::float AS stop_lon
     FROM field_visits fv
     JOIN customers c ON c.customer_id = fv.customer_id
     JOIN users u ON u.id = fv.user_id
     WHERE fv.visit_type = 'Collection'
       AND fv.scheduled_date = $1::date
       AND fv.status IN ('Pending', 'Completed')
       AND u.branch_id = $2
       AND c.latitude IS NOT NULL
       AND c.longitude IS NOT NULL`,
    [date, branchId]
  );

  const stopsByCollector = new Map();
  for (const stop of stopsRes.rows) {
    const cid = Number(stop.collector_id);
    if (!stopsByCollector.has(cid)) stopsByCollector.set(cid, []);
    stopsByCollector.get(cid).push({
      customer_id: Number(stop.customer_id),
      name: stop.stop_customer_name,
      lat: Number(stop.stop_lat),
      lon: Number(stop.stop_lon),
    });
  }

  const round1 = (n) => Math.round(Number(n) * 10) / 10;
  const suggestions = new Map();

  for (const pickup of pickups) {
    const pickupId = Number(pickup.customer_id);
    const plat = Number(pickup.cust_lat);
    const plon = Number(pickup.cust_lon);
    const hasPickupCoords = Number.isFinite(plat) && Number.isFinite(plon);
    const portfolioId = pickup.account_manager_id != null
      ? Number(pickup.account_manager_id)
      : null;
    const branchLat = Number(pickup.branch_lat);
    const branchLon = Number(pickup.branch_lon);
    const hasBranchCoords = Number.isFinite(branchLat) && Number.isFinite(branchLon);

    const ranked = collectors.map((collector) => {
      const stops = stopsByCollector.get(collector.id) || [];
      let nearestKm = null;
      let nearestStopName = null;
      if (hasPickupCoords && stops.length) {
        for (const stop of stops) {
          const d = haversineKm(plat, plon, stop.lat, stop.lon);
          if (!Number.isFinite(d)) continue;
          if (nearestKm == null || d < nearestKm) {
            nearestKm = d;
            nearestStopName = stop.name;
          }
        }
      }
      const branchDistanceKm = hasPickupCoords && hasBranchCoords
        ? haversineKm(branchLat, branchLon, plat, plon)
        : null;
      const isPortfolio = portfolioId != null && collector.id === portfolioId;
      // Lower sort key = better. Prefer route proximity, then portfolio, then branch distance, then load.
      const proximityKey = nearestKm != null ? nearestKm : Number.POSITIVE_INFINITY;
      const portfolioKey = isPortfolio ? 0 : 1;
      const branchKey = branchDistanceKm != null ? branchDistanceKm : Number.POSITIVE_INFINITY;
      const loadKey = stops.length;
      return {
        collector_id: collector.id,
        collector_name: collector.name,
        nearest_stop_km: nearestKm != null ? round1(nearestKm) : null,
        nearest_stop_customer: nearestStopName,
        stops_today: stops.length,
        is_portfolio: isPortfolio,
        branch_distance_km: branchDistanceKm != null ? round1(branchDistanceKm) : null,
        _sort: [proximityKey, portfolioKey, branchKey, loadKey, collector.id],
      };
    });

    ranked.sort((a, b) => {
      for (let i = 0; i < a._sort.length; i += 1) {
        if (a._sort[i] !== b._sort[i]) return a._sort[i] - b._sort[i];
      }
      return 0;
    });

    const top = ranked.slice(0, 3).map(({ _sort, ...rest }) => rest);
    const best = top[0] || null;
    let reason = null;
    if (best) {
      if (best.nearest_stop_km != null) {
        reason = `Nearest to today's SAW route — ${best.nearest_stop_km} km from stop at ${best.nearest_stop_customer || 'a scheduled customer'} (${best.stops_today} stop${best.stops_today === 1 ? '' : 's'} today)`;
      } else if (best.is_portfolio) {
        reason = 'Assigned collector on this customer\'s permanent collection portfolio';
      } else if (best.branch_distance_km != null) {
        reason = `Closest available collector by branch→customer distance (${best.branch_distance_km} km) — no nearby published stops today`;
      } else {
        reason = 'Available collector in this branch';
      }
    }

    suggestions.set(pickupId, {
      suggested: best
        ? {
          collector_id: best.collector_id,
          collector_name: best.collector_name,
          nearest_stop_km: best.nearest_stop_km,
          nearest_stop_customer: best.nearest_stop_customer,
          stops_today: best.stops_today,
          is_portfolio: best.is_portfolio,
          reason,
        }
        : null,
      alternatives: top,
    });
  }

  return suggestions;
}
