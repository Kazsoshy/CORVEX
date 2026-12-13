/**
 * Collector ↔ multi-territory staffing via existing territory_assignments.
 * Does not change customers.account_manager_id (Primary Collector).
 */

export async function listTerritoriesForCollector(pool, { collectorId, branchId = null }) {
  const params = [collectorId];
  let branchSql = '';
  if (branchId != null) {
    params.push(Number(branchId));
    branchSql = ` AND t.branch_id = $${params.length}`;
  }
  const result = await pool.query(
    `SELECT
       t.territory_id,
       t.territory_name,
       t.status,
       t.branch_id,
       t.barangay_name,
       t.municipality_name,
       t.province_name,
       t.latitude::float AS latitude,
       t.longitude::float AS longitude,
       t.radius_meters,
       t.coverage_area
     FROM territory_assignments ta
     JOIN territories t ON t.territory_id = ta.territory_id
     WHERE ta.user_id = $1
       ${branchSql}
     ORDER BY t.territory_name ASC`,
    params
  );
  return result.rows;
}

export async function listCollectorsForTerritory(pool, { territoryId, branchId = null }) {
  const params = [territoryId];
  let branchSql = '';
  if (branchId != null) {
    params.push(Number(branchId));
    branchSql = ` AND u.branch_id = $${params.length}`;
  }
  const result = await pool.query(
    `SELECT u.id AS collector_id,
            COALESCE(NULLIF(TRIM(CONCAT_WS(' ', u.first_name, u.last_name)), ''), u.full_name, 'Collector') AS name,
            u.status, u.branch_id, r.slug AS role_slug
     FROM territory_assignments ta
     JOIN users u ON u.id = ta.user_id
     JOIN roles r ON r.role_id = u.role_id
     WHERE ta.territory_id = $1
       AND r.slug = 'collector'
       ${branchSql}
     ORDER BY u.first_name ASC, u.last_name ASC`,
    params
  );
  return result.rows;
}

export async function loadTerritoriesByCollectorIds(pool, collectorIds = []) {
  const ids = [...new Set(collectorIds.map(Number).filter((n) => Number.isFinite(n) && n > 0))];
  if (!ids.length) return new Map();
  const result = await pool.query(
    `SELECT ta.user_id AS collector_id, t.territory_id, t.territory_name, t.status
     FROM territory_assignments ta
     JOIN territories t ON t.territory_id = ta.territory_id
     WHERE ta.user_id = ANY($1::int[])
     ORDER BY t.territory_name ASC`,
    [ids]
  );
  const map = new Map();
  for (const row of result.rows) {
    const cid = Number(row.collector_id);
    if (!map.has(cid)) map.set(cid, []);
    map.get(cid).push({
      territory_id: Number(row.territory_id),
      territory_name: row.territory_name,
      status: row.status,
    });
  }
  return map;
}

/**
 * Replace a collector's territory set (same branch only).
 * @returns {{ ok: boolean, status?: number, message?: string, territories?: array }}
 */
export async function replaceCollectorTerritories(pool, {
  collectorId,
  branchId,
  territoryIds = [],
}) {
  const uniqueIds = [...new Set(territoryIds.map(Number).filter((n) => Number.isFinite(n) && n > 0))];

  const collector = await pool.query(
    `SELECT u.id, u.branch_id, u.status, r.slug AS role_slug, r.role_id
     FROM users u
     JOIN roles r ON r.role_id = u.role_id
     WHERE u.id = $1`,
    [collectorId]
  );
  const row = collector.rows[0];
  if (!row || row.role_slug !== 'collector') {
    return { ok: false, status: 404, message: 'Collector not found.' };
  }
  if (Number(row.branch_id) !== Number(branchId)) {
    return { ok: false, status: 400, message: 'Collector must belong to this branch.' };
  }

  if (uniqueIds.length) {
    const check = await pool.query(
      `SELECT territory_id, territory_name, status, branch_id
       FROM territories
       WHERE territory_id = ANY($1::int[])`,
      [uniqueIds]
    );
    if (check.rows.length !== uniqueIds.length) {
      return { ok: false, status: 400, message: 'One or more territories were not found.' };
    }
    for (const t of check.rows) {
      if (Number(t.branch_id) !== Number(branchId)) {
        return { ok: false, status: 400, message: `Territory "${t.territory_name}" is not in this branch.` };
      }
      if (String(t.status || '') !== 'Active') {
        return { ok: false, status: 400, message: `Territory "${t.territory_name}" must be Active.` };
      }
    }
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `DELETE FROM territory_assignments
       WHERE user_id = $1
         AND territory_id IN (
           SELECT territory_id FROM territories WHERE branch_id = $2
         )`,
      [collectorId, branchId]
    );
    for (const tid of uniqueIds) {
      await client.query(
        `INSERT INTO territory_assignments (territory_id, user_id, role_id)
         VALUES ($1, $2, $3)
         ON CONFLICT (territory_id, user_id) DO UPDATE SET role_id = EXCLUDED.role_id`,
        [tid, collectorId, row.role_id]
      );
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }

  const territories = await listTerritoriesForCollector(pool, { collectorId, branchId });
  return { ok: true, territories };
}

/**
 * Replace collectors assigned to one territory (branch-scoped).
 */
export async function replaceTerritoryCollectors(pool, {
  territoryId,
  branchId,
  collectorIds = [],
}) {
  const uniqueIds = [...new Set(collectorIds.map(Number).filter((n) => Number.isFinite(n) && n > 0))];

  const territory = await pool.query(
    `SELECT territory_id, territory_name, branch_id, status
     FROM territories WHERE territory_id = $1`,
    [territoryId]
  );
  const t = territory.rows[0];
  if (!t) return { ok: false, status: 404, message: 'Territory not found.' };
  if (Number(t.branch_id) !== Number(branchId)) {
    return { ok: false, status: 400, message: 'Territory is not in this branch.' };
  }

  let collectorRoleId = null;
  if (uniqueIds.length) {
    const check = await pool.query(
      `SELECT u.id, u.branch_id, u.status, r.slug AS role_slug, r.role_id
       FROM users u
       JOIN roles r ON r.role_id = u.role_id
       WHERE u.id = ANY($1::int[])`,
      [uniqueIds]
    );
    if (check.rows.length !== uniqueIds.length) {
      return { ok: false, status: 400, message: 'One or more collectors were not found.' };
    }
    for (const c of check.rows) {
      if (c.role_slug !== 'collector') {
        return { ok: false, status: 400, message: 'Only collectors can be assigned to territories for collection staffing.' };
      }
      if (Number(c.branch_id) !== Number(branchId)) {
        return { ok: false, status: 400, message: 'All collectors must belong to this branch.' };
      }
      collectorRoleId = c.role_id;
    }
  } else {
    const role = await pool.query(`SELECT role_id FROM roles WHERE slug = 'collector' LIMIT 1`);
    collectorRoleId = role.rows[0]?.role_id ?? null;
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Remove only collector-role assignments for this territory (preserve any other roles if present)
    await client.query(
      `DELETE FROM territory_assignments ta
       USING users u, roles r
       WHERE ta.territory_id = $1
         AND ta.user_id = u.id
         AND u.role_id = r.role_id
         AND r.slug = 'collector'`,
      [territoryId]
    );
    for (const cid of uniqueIds) {
      await client.query(
        `INSERT INTO territory_assignments (territory_id, user_id, role_id)
         VALUES ($1, $2, $3)
         ON CONFLICT (territory_id, user_id) DO UPDATE SET role_id = EXCLUDED.role_id`,
        [territoryId, cid, collectorRoleId]
      );
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }

  const collectors = await listCollectorsForTerritory(pool, { territoryId, branchId });
  return { ok: true, collectors };
}

export async function collectorCoversTerritory(pool, { collectorId, territoryId }) {
  if (!collectorId || !territoryId) return false;
  const result = await pool.query(
    `SELECT 1 FROM territory_assignments
     WHERE user_id = $1 AND territory_id = $2
     LIMIT 1`,
    [collectorId, territoryId]
  );
  return result.rows.length > 0;
}

/**
 * Primary Collector must cover the customer's territory unless an authorized
 * manager explicitly allows a cross-zone exception.
 *
 * @returns {{ ok: true } | { ok: false, status: number, message: string, code?: string }}
 */
export async function assertPrimaryCollectorTerritory(pool, {
  collectorId,
  territoryId,
  allowCrossZone = false,
  canApproveException = false,
}) {
  if (!collectorId) return { ok: true };
  if (!territoryId) return { ok: true };

  const covers = await collectorCoversTerritory(pool, {
    collectorId: Number(collectorId),
    territoryId: Number(territoryId),
  });
  if (covers) return { ok: true };

  if (allowCrossZone && canApproveException) {
    return { ok: true, exception: true };
  }

  return {
    ok: false,
    status: 400,
    code: 'CROSS_ZONE_COLLECTOR',
    message: allowCrossZone && !canApproveException
      ? 'Only Branch Manager or Operating Manager can approve a cross-zone Primary Collector assignment.'
      : 'Primary Collector is not staffed on this customer\'s collection territory. Assign a zone collector, or have an authorized manager approve a cross-zone exception.',
  };
}
