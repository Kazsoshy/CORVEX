import { manilaDateString } from './sawCollection.js';

export function parseCoverageDate(value) {
  const raw = String(value || '').trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
  return raw;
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
            cbc.start_date::text AS start_date, cbc.end_date::text AS end_date,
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
            cbc.start_date::text AS start_date, cbc.end_date::text AS end_date,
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

export async function findOverlappingActiveCoverage(pool, {
  primaryCollectorId,
  startDate,
  endDate,
  excludeCoverageId = null,
}) {
  const params = [primaryCollectorId, startDate, endDate];
  let excludeSql = '';
  if (excludeCoverageId != null) {
    params.push(Number(excludeCoverageId));
    excludeSql = ` AND coverage_id <> $${params.length}`;
  }
  const result = await pool.query(
    `SELECT coverage_id, covering_collector_id,
            start_date::text AS start_date, end_date::text AS end_date
     FROM collector_book_coverage
     WHERE primary_collector_id = $1
       AND status = 'Active'
       AND start_date <= $3::date
       AND end_date >= $2::date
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
