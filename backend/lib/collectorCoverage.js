import { manilaDateString } from './sawCollection.js';

export function parseCoverageDate(value) {
  const raw = String(value || '').trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
  return raw;
}

/**
 * Who effectively owns dispatch for a customer on a work date.
 * Active coverage for the permanent Primary Collector (optionally zone-scoped)
 * routes eligibility to the covering collector; otherwise stays with account_manager.
 *
 * @param {object} args
 * @param {number|null|undefined} args.accountManagerId - permanent Primary Collector
 * @param {number|null|undefined} [args.territoryId] - customer zone / territory
 * @param {string} [args.workDate] - YYYY-MM-DD (informational; covers already date-filtered)
 * @param {Array<object>} [args.covers] - active covers for the *viewing* covering collector
 *   (rows with primary_collector_id, covering_collector_id, zone_id|territory_id|null)
 * @param {number} [args.viewingCollectorId] - collector whose dispatch list is being built
 * @returns {number|null}
 */
export function effectiveCollector({
  accountManagerId,
  territoryId = null,
  covers = [],
  viewingCollectorId = null,
}) {
  const primaryId = Number(accountManagerId);
  if (!Number.isFinite(primaryId) || primaryId <= 0) return null;
  const viewer = Number(viewingCollectorId);
  const zone = territoryId == null || territoryId === '' ? null : Number(territoryId);

  for (const cover of covers || []) {
    const coveringId = Number(cover.covering_collector_id);
    const absentId = Number(cover.primary_collector_id ?? cover.absent_collector_id);
    if (!Number.isFinite(coveringId) || coveringId <= 0) continue;
    if (absentId !== primaryId) continue;
    if (Number.isFinite(viewer) && viewer > 0 && coveringId !== viewer) continue;
    const coverZoneRaw = cover.zone_id ?? cover.territory_id ?? null;
    const coverZone = coverZoneRaw == null || coverZoneRaw === '' ? null : Number(coverZoneRaw);
    if (coverZone != null && Number.isFinite(coverZone)) {
      if (!Number.isFinite(zone) || zone !== coverZone) continue;
    }
    return coveringId;
  }
  return primaryId;
}

/** True when viewingCollector is covering this customer's permanent Primary on workDate. */
export function isCoveredByViewer({
  accountManagerId,
  territoryId = null,
  covers = [],
  viewingCollectorId,
}) {
  const viewer = Number(viewingCollectorId);
  const effective = effectiveCollector({
    accountManagerId,
    territoryId,
    covers,
    viewingCollectorId: viewer,
  });
  return Number.isFinite(viewer) && viewer > 0 && effective === viewer
    && Number(accountManagerId) !== viewer;
}

export function coversDateSql(alias = 'c') {
  return `${alias}.start_date <= $DATE::date AND ${alias}.end_date >= $DATE::date`;
}

/** Active/confirmed unavailability overlapping a work date for many collectors. */
export async function loadUnavailabilityByCollector(pool, { branchId = null, collectorIds = [], workDate }) {
  const date = parseCoverageDate(workDate) || manilaDateString();
  const ids = [...new Set(collectorIds.map(Number).filter((n) => Number.isFinite(n) && n > 0))];
  if (!ids.length) return new Map();

  const params = [date, ids];
  let branchSql = '';
  if (branchId != null) {
    params.push(Number(branchId));
    branchSql = ` AND cu.branch_id = $${params.length}`;
  }

  const result = await pool.query(
    `SELECT cu.unavailability_id, cu.collector_id, cu.branch_id,
            cu.start_date::text AS start_date, cu.end_date::text AS end_date,
            cu.status, cu.source, cu.reason
     FROM collector_unavailability cu
     WHERE cu.collector_id = ANY($2::int[])
       AND cu.status IN ('Requested', 'Confirmed')
       AND cu.start_date <= $1::date
       AND cu.end_date >= $1::date
       ${branchSql}
     ORDER BY cu.status DESC, cu.start_date ASC, cu.unavailability_id ASC`,
    params
  );

  const map = new Map();
  for (const row of result.rows) {
    const cid = Number(row.collector_id);
    if (!map.has(cid)) map.set(cid, []);
    map.get(cid).push(row);
  }
  return map;
}

/** Active whole-book covers where this collector is the covering agent on workDate. */
export async function loadActiveCoversForCoveringCollector(pool, { coveringCollectorId, workDate }) {
  const date = parseCoverageDate(workDate) || manilaDateString();
  const result = await pool.query(
    `SELECT cbc.coverage_id, cbc.branch_id, cbc.primary_collector_id, cbc.covering_collector_id,
            cbc.zone_id, cbc.start_date::text AS start_date, cbc.end_date::text AS end_date,
            cbc.status, cbc.notes, cbc.unavailability_id,
            COALESCE(NULLIF(TRIM(CONCAT_WS(' ', u.first_name, u.last_name)), ''), u.full_name, 'Collector') AS primary_collector_name
     FROM collector_book_coverage cbc
     JOIN users u ON u.id = cbc.primary_collector_id
     WHERE cbc.covering_collector_id = $1
       AND cbc.status = 'Active'
       AND cbc.start_date <= $2::date
       AND cbc.end_date >= $2::date
     ORDER BY cbc.coverage_id ASC`,
    [coveringCollectorId, date]
  );
  return result.rows;
}

/** Active covers where this collector is the primary (their book is being covered). */
export async function loadActiveCoversForPrimaryCollector(pool, { primaryCollectorId, workDate }) {
  const date = parseCoverageDate(workDate) || manilaDateString();
  const result = await pool.query(
    `SELECT cbc.coverage_id, cbc.branch_id, cbc.primary_collector_id, cbc.covering_collector_id,
            cbc.zone_id, cbc.start_date::text AS start_date, cbc.end_date::text AS end_date,
            cbc.status, cbc.notes,
            COALESCE(NULLIF(TRIM(CONCAT_WS(' ', u.first_name, u.last_name)), ''), u.full_name, 'Collector') AS covering_collector_name
     FROM collector_book_coverage cbc
     JOIN users u ON u.id = cbc.covering_collector_id
     WHERE cbc.primary_collector_id = $1
       AND cbc.status = 'Active'
       AND cbc.start_date <= $2::date
       AND cbc.end_date >= $2::date
     ORDER BY cbc.coverage_id ASC`,
    [primaryCollectorId, date]
  );
  return result.rows;
}

/**
 * Duty status for a collector on a work date: confirmed leave + who covers their book.
 * Used by collector Today’s Route messaging and to block field actions while unavailable.
 */
export async function loadCollectorDutyStatus(pool, { collectorId, workDate, branchId = null }) {
  const date = parseCoverageDate(workDate) || manilaDateString();
  const params = [collectorId, date];
  let branchSql = '';
  if (branchId != null) {
    params.push(Number(branchId));
    branchSql = ` AND branch_id = $${params.length}`;
  }
  const unavailRes = await pool.query(
    `SELECT unavailability_id, start_date::text AS start_date, end_date::text AS end_date,
            status, source, reason, review_notes
     FROM collector_unavailability
     WHERE collector_id = $1
       AND status = 'Confirmed'
       AND start_date <= $2::date
       AND end_date >= $2::date
       ${branchSql}
     ORDER BY unavailability_id DESC
     LIMIT 1`,
    params
  );
  const covers = await loadActiveCoversForPrimaryCollector(pool, {
    primaryCollectorId: collectorId,
    workDate: date,
  });
  const unavailability = unavailRes.rows[0] || null;
  const primaryCover = covers[0] || null;
  return {
    scheduledDate: date,
    unavailable: Boolean(unavailability),
    unavailability,
    coveredBy: covers.map((row) => ({
      coverage_id: row.coverage_id,
      covering_collector_id: Number(row.covering_collector_id),
      covering_collector_name: row.covering_collector_name,
      start_date: row.start_date,
      end_date: row.end_date,
      notes: row.notes || null,
    })),
    coveringCollectorId: primaryCover ? Number(primaryCover.covering_collector_id) : null,
    coveringCollectorName: primaryCover?.covering_collector_name || null,
  };
}

export async function findOverlappingActiveCoverage(pool, {
  primaryCollectorId,
  startDate,
  endDate,
  zoneId = null,
  excludeCoverageId = null,
}) {
  const params = [primaryCollectorId, startDate, endDate];
  let excludeSql = '';
  if (excludeCoverageId != null) {
    params.push(Number(excludeCoverageId));
    excludeSql = ` AND coverage_id <> $${params.length}`;
  }
  // Overlap when dates collide AND zones collide:
  // null zone_id = whole book (conflicts with every zone); same zone_id conflicts.
  let zoneSql = '';
  if (zoneId == null || zoneId === '') {
    // New whole-book cover conflicts with any active cover in the range.
    zoneSql = '';
  } else {
    params.push(Number(zoneId));
    zoneSql = ` AND (zone_id IS NULL OR zone_id = $${params.length})`;
  }
  const result = await pool.query(
    `SELECT coverage_id, covering_collector_id, zone_id,
            start_date::text AS start_date, end_date::text AS end_date
     FROM collector_book_coverage
     WHERE primary_collector_id = $1
       AND status = 'Active'
       AND start_date <= $3::date
       AND end_date >= $2::date
       ${zoneSql}
       ${excludeSql}
     LIMIT 5`,
    params
  );
  return result.rows;
}

export async function assertBranchCollector(pool, userId, branchId) {
  const result = await pool.query(
    `SELECT u.id, u.branch_id, u.status, r.slug AS role_slug
     FROM users u
     JOIN roles r ON r.role_id = u.role_id
     WHERE u.id = $1
     LIMIT 1`,
    [userId]
  );
  const row = result.rows[0];
  if (!row || row.role_slug !== 'collector') {
    return { ok: false, message: 'Select a valid collector.' };
  }
  if (Number(row.branch_id) !== Number(branchId)) {
    return { ok: false, message: 'Collector must belong to this branch.' };
  }
  if (String(row.status || '') !== 'Active') {
    return { ok: false, message: 'Collector account must be Active.' };
  }
  return { ok: true, row };
}

function haversineKmSuggest(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const p1 = (Number(lat1) * Math.PI) / 180;
  const p2 = (Number(lat2) * Math.PI) / 180;
  const dlat = p2 - p1;
  const dlon = ((Number(lon2) - Number(lon1)) * Math.PI) / 180;
  const a = Math.sin(dlat / 2) ** 2
    + Math.cos(p1) * Math.cos(p2) * Math.sin(dlon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

/**
 * Suggest top covering collectors for an absent primary (never auto-assigns).
 * Uses roster territory_assignments (same Zones column as Dispatch).
 * score = 0.65 * zoneOverlap + 0.25 * availability + 0.10 * proximity
 * Zero-overlap candidates are ranked last and omitted from top-N when any overlap exists.
 */
export async function suggestCoveringCollectors(pool, {
  branchId,
  primaryCollectorId,
  workDate,
  limit = 3,
  capacity = 25,
}) {
  const date = parseCoverageDate(workDate) || manilaDateString();
  const primaryId = Number(primaryCollectorId);
  const bid = Number(branchId);
  if (!Number.isFinite(primaryId) || !Number.isFinite(bid)) {
    return { suggestions: [], splitByZone: [] };
  }

  const [rosterZonesRes, bookZonesRes, candidatesRes, leaveRes, alreadyCoveringRes, primaryCustRes] = await Promise.all([
    // Roster staffing — matches Dispatch "Zones" column
    pool.query(
      `SELECT t.territory_id, t.territory_name
       FROM territory_assignments ta
       JOIN territories t ON t.territory_id = ta.territory_id
       WHERE ta.user_id = $1
         AND (t.branch_id IS NULL OR t.branch_id = $2)
       ORDER BY t.territory_name ASC`,
      [primaryId, bid]
    ),
    // Fallback: permanent book customer territories
    pool.query(
      `SELECT DISTINCT c.territory_id, t.territory_name
       FROM customers c
       LEFT JOIN territories t ON t.territory_id = c.territory_id
       WHERE c.account_manager_id = $1
         AND c.branch_id = $2
         AND c.status = 'Active'
         AND c.territory_id IS NOT NULL`,
      [primaryId, bid]
    ),
    pool.query(
      `SELECT u.id,
              COALESCE(NULLIF(TRIM(CONCAT_WS(' ', u.first_name, u.last_name)), ''), u.full_name, 'Collector') AS name
       FROM users u
       JOIN roles r ON r.role_id = u.role_id
       WHERE u.branch_id = $1
         AND u.status = 'Active'
         AND r.slug = 'collector'
         AND u.id <> $2`,
      [bid, primaryId]
    ),
    pool.query(
      `SELECT collector_id
       FROM collector_unavailability
       WHERE branch_id = $1
         AND status = 'Confirmed'
         AND start_date <= $2::date
         AND end_date >= $2::date`,
      [bid, date]
    ),
    pool.query(
      `SELECT covering_collector_id
       FROM collector_book_coverage
       WHERE branch_id = $1
         AND status = 'Active'
         AND start_date <= $2::date
         AND end_date >= $2::date`,
      [bid, date]
    ),
    pool.query(
      `SELECT c.customer_id, c.territory_id, t.territory_name,
              c.latitude::float AS lat, c.longitude::float AS lon
       FROM customers c
       LEFT JOIN territories t ON t.territory_id = c.territory_id
       JOIN customer_activity ca ON ca.customer_id = c.customer_id
       WHERE c.account_manager_id = $1
         AND c.branch_id = $2
         AND c.status = 'Active'
         AND COALESCE(ca.outstanding_balance, 0) > 0`,
      [primaryId, bid]
    ),
  ]);

  const primaryZoneRows = rosterZonesRes.rows.length ? rosterZonesRes.rows : bookZonesRes.rows;
  const primaryZoneIds = new Set(
    primaryZoneRows.map((r) => Number(r.territory_id)).filter((n) => Number.isFinite(n) && n > 0)
  );
  const primaryZoneNames = primaryZoneRows.map((r) => r.territory_name).filter(Boolean);
  const onLeave = new Set(leaveRes.rows.map((r) => Number(r.collector_id)));
  const alreadyCovering = new Set(alreadyCoveringRes.rows.map((r) => Number(r.covering_collector_id)));
  const primaryCustomers = primaryCustRes.rows;
  const primaryCentroid = (() => {
    const pts = primaryCustomers.filter((c) => Number.isFinite(Number(c.lat)) && Number.isFinite(Number(c.lon)));
    if (!pts.length) return null;
    return {
      lat: pts.reduce((s, c) => s + Number(c.lat), 0) / pts.length,
      lon: pts.reduce((s, c) => s + Number(c.lon), 0) / pts.length,
    };
  })();

  const candidateIds = candidatesRes.rows
    .map((r) => Number(r.id))
    .filter((id) => Number.isFinite(id) && !onLeave.has(id) && !alreadyCovering.has(id));
  if (!candidateIds.length) {
    return { suggestions: [], splitByZone: buildSplitByZone(primaryZoneRows) };
  }

  const allStaffIds = [...new Set([primaryId, ...candidateIds])];
  const [staffZonesRes, plannedRes, candBookCentroidRes] = await Promise.all([
    pool.query(
      `SELECT ta.user_id AS collector_id, t.territory_id, t.territory_name
       FROM territory_assignments ta
       JOIN territories t ON t.territory_id = ta.territory_id
       WHERE ta.user_id = ANY($1::int[])
         AND (t.branch_id IS NULL OR t.branch_id = $2)`,
      [allStaffIds, bid]
    ),
    pool.query(
      `SELECT fv.user_id AS collector_id, COUNT(*)::int AS planned
       FROM field_visits fv
       WHERE fv.user_id = ANY($1::int[])
         AND fv.visit_type = 'Collection'
         AND fv.scheduled_date = $2::date
         AND fv.status IN ('Pending', 'Completed')
         AND fv.sales_invoice_id IS NULL
       GROUP BY fv.user_id`,
      [candidateIds, date]
    ),
    // Candidate book centroid when they have no published route yet
    pool.query(
      `SELECT c.account_manager_id AS collector_id,
              AVG(c.latitude::float) AS lat,
              AVG(c.longitude::float) AS lon
       FROM customers c
       WHERE c.account_manager_id = ANY($1::int[])
         AND c.branch_id = $2
         AND c.status = 'Active'
         AND c.latitude IS NOT NULL
         AND c.longitude IS NOT NULL
       GROUP BY c.account_manager_id`,
      [candidateIds, bid]
    ),
  ]);

  const zonesByCollector = new Map();
  const zoneNamesByCollector = new Map();
  for (const row of staffZonesRes.rows) {
    const cid = Number(row.collector_id);
    if (!zonesByCollector.has(cid)) {
      zonesByCollector.set(cid, new Set());
      zoneNamesByCollector.set(cid, new Map());
    }
    const tid = Number(row.territory_id);
    zonesByCollector.get(cid).add(tid);
    zoneNamesByCollector.get(cid).set(tid, row.territory_name);
  }
  // If a candidate has no staffing rows, fall back to their permanent book territories
  const missingStaff = candidateIds.filter((id) => !(zonesByCollector.get(id)?.size));
  if (missingStaff.length) {
    const bookFallback = await pool.query(
      `SELECT c.account_manager_id AS collector_id, c.territory_id, t.territory_name
       FROM customers c
       LEFT JOIN territories t ON t.territory_id = c.territory_id
       WHERE c.account_manager_id = ANY($1::int[])
         AND c.branch_id = $2
         AND c.status = 'Active'
         AND c.territory_id IS NOT NULL`,
      [missingStaff, bid]
    );
    for (const row of bookFallback.rows) {
      const cid = Number(row.collector_id);
      if (!zonesByCollector.has(cid)) {
        zonesByCollector.set(cid, new Set());
        zoneNamesByCollector.set(cid, new Map());
      }
      const tid = Number(row.territory_id);
      zonesByCollector.get(cid).add(tid);
      if (row.territory_name) zoneNamesByCollector.get(cid).set(tid, row.territory_name);
    }
  }

  const plannedByCollector = new Map(
    plannedRes.rows.map((r) => [Number(r.collector_id), Number(r.planned) || 0])
  );
  const centroidByCollector = new Map(
    candBookCentroidRes.rows
      .filter((r) => Number.isFinite(Number(r.lat)) && Number.isFinite(Number(r.lon)))
      .map((r) => [Number(r.collector_id), { lat: Number(r.lat), lon: Number(r.lon) }])
  );

  const nameById = new Map(candidatesRes.rows.map((r) => [Number(r.id), r.name]));
  const scored = [];
  for (const cid of candidateIds) {
    const planned = plannedByCollector.get(cid) || 0;
    if (planned >= capacity) continue;
    const ownZones = zonesByCollector.get(cid) || new Set();
    let overlapCount = 0;
    const uniqueOverlap = [];
    for (const z of primaryZoneIds) {
      if (ownZones.has(z)) {
        overlapCount += 1;
        const name = zoneNamesByCollector.get(cid)?.get(z)
          || primaryZoneRows.find((r) => Number(r.territory_id) === z)?.territory_name;
        if (name) uniqueOverlap.push(name);
      }
    }
    const zoneOverlap = primaryZoneIds.size
      ? overlapCount / primaryZoneIds.size
      : (ownZones.size ? 0.5 : 0);
    const availability = Math.max(0, Math.min(1, 1 - (planned / capacity)));
    let proximityKm = null;
    let proximity = 0.4;
    if (primaryCentroid) {
      const candPt = centroidByCollector.get(cid);
      if (candPt) {
        proximityKm = haversineKmSuggest(primaryCentroid.lat, primaryCentroid.lon, candPt.lat, candPt.lon);
        proximity = Math.max(0, Math.min(1, 1 - (proximityKm / 20)));
      }
    }
    // Zone fit dominates so same-zone collectors outrank empty-route outsiders.
    const score = 0.65 * zoneOverlap + 0.25 * availability + 0.10 * proximity;
    const reasonParts = [];
    if (uniqueOverlap.length) {
      reasonParts.push(`Same zone: ${[...new Set(uniqueOverlap)].slice(0, 4).join(', ')}`);
    } else {
      reasonParts.push('No shared roster zones');
    }
    reasonParts.push(`${planned} stop${planned === 1 ? '' : 's'} planned`);
    if (proximityKm != null) reasonParts.push(`${proximityKm.toFixed(1)} km away`);
    scored.push({
      collector_id: cid,
      collector_name: nameById.get(cid) || `Collector #${cid}`,
      score: Math.round(score * 1000) / 1000,
      zone_overlap: Math.round(zoneOverlap * 1000) / 1000,
      shared_zone_count: overlapCount,
      availability: Math.round(availability * 1000) / 1000,
      proximity: Math.round(proximity * 1000) / 1000,
      planned_stops: planned,
      capacity,
      proximity_km: proximityKm != null ? Math.round(proximityKm * 10) / 10 : null,
      shared_zones: [...new Set(uniqueOverlap)],
      reason: reasonParts.join(', '),
    });
  }

  scored.sort((a, b) => (
    b.shared_zone_count - a.shared_zone_count
    || b.score - a.score
    || a.planned_stops - b.planned_stops
    || String(a.collector_name).localeCompare(String(b.collector_name))
  ));

  const withOverlap = scored.filter((s) => s.shared_zone_count > 0);
  const poolForTop = withOverlap.length ? withOverlap : scored;
  const top = poolForTop.slice(0, Math.max(1, Number(limit) || 3));
  const bestOverlap = top[0]?.shared_zone_count ?? 0;
  // Suggest split when no candidate shares most of the absent collector's zones.
  const splitByZone = bestOverlap <= 0 || (primaryZoneIds.size >= 2 && bestOverlap < Math.ceil(primaryZoneIds.size / 2))
    ? buildSplitByZone(primaryZoneRows)
    : [];

  return {
    suggestions: top,
    all_scored: scored,
    splitByZone,
    primary_zones: [...new Set(primaryZoneNames)],
    work_date: date,
  };
}

function buildSplitByZone(zoneRows) {
  const byId = new Map();
  for (const row of zoneRows || []) {
    const id = Number(row.territory_id);
    if (!Number.isFinite(id) || id <= 0) continue;
    if (!byId.has(id)) {
      byId.set(id, {
        zone_id: id,
        zone_name: row.territory_name || `Zone #${id}`,
        suggestion: 'Assign a separate covering collector for this zone',
      });
    }
  }
  return [...byId.values()];
}
