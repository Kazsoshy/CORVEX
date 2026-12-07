/**
 * Operating Manager / Super Admin staff oversight aggregates.
 * Reuses loadStaffPerformance (same metrics as BM Staff Performance).
 */
import { loadStaffPerformance } from './staffPerformance.js';
import { loadExpectedCollection } from './expectedCollection.js';

function money(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

async function loadBranchManagers(pool) {
  const res = await pool.query(
    `SELECT b.id AS branch_id, b.name AS branch_name, b.status,
            b.manager_id,
            CASE
              WHEN u.id IS NULL THEN NULL
              ELSE TRIM(CONCAT_WS(' ', u.first_name, u.middle_name, u.last_name))
            END AS manager_name
     FROM branches b
     LEFT JOIN users u ON u.id = b.manager_id
     WHERE b.status = 'Active'
     ORDER BY b.name ASC, b.id ASC`,
  );
  return res.rows.map((r) => ({
    branchId: String(r.branch_id),
    branchName: r.branch_name,
    managerId: r.manager_id == null ? null : String(r.manager_id),
    managerName: r.manager_name || null,
  }));
}

function closedStops(c) {
  return (Number(c.productiveVisits) || 0) + (Number(c.workedNoCash) || 0);
}

/**
 * @param {import('pg').Pool} pool
 * @param {{ from?: string, to?: string, preset?: string, period?: string, branch_id?: string|number, directoryRole?: string, directoryPage?: number, directoryPageSize?: number }} opts
 */
export async function loadOmStaffOversight(pool, opts = {}) {
  const branchFilter = opts.branch_id != null && String(opts.branch_id).trim() !== ''
    ? Number(opts.branch_id)
    : null;
  if (branchFilter != null && (!Number.isFinite(branchFilter) || branchFilter < 1)) {
    const err = new Error('Invalid branch.');
    err.status = 400;
    throw err;
  }

  const staff = await loadStaffPerformance(pool, {
    branchScoped: false,
    bid: null,
    from: opts.from,
    to: opts.to,
    preset: opts.preset,
    period: opts.period,
    status: 'active',
    sort: opts.sort,
  });

  const branches = await loadBranchManagers(pool);
  if (branchFilter != null && !branches.some((b) => Number(b.branchId) === branchFilter)) {
    const err = new Error('Branch not found or not active.');
    err.status = 400;
    throw err;
  }

  const collectors = (staff.collectors || []).filter((c) => (
    branchFilter == null || Number(c.branchId) === branchFilter
  ));
  const agents = (staff.salesAgents || []).filter((a) => (
    branchFilter == null || Number(a.branchId) === branchFilter
  ));

  const rangeStart = staff.dateFrom;
  const rangeEnd = staff.dateTo;
  const rangeLabel = staff.periodLabel || `${rangeStart} – ${rangeEnd}`;

  const expectedByBranch = new Map();
  for (const b of branches) {
    if (branchFilter != null && Number(b.branchId) !== branchFilter) continue;
    const expected = await loadExpectedCollection(pool, {
      from: rangeStart,
      to: rangeEnd,
      branchScoped: true,
      bid: Number(b.branchId),
    });
    expectedByBranch.set(b.branchId, money(expected.branchExpected));
  }

  const scopedBranches = branchFilter == null
    ? branches
    : branches.filter((x) => Number(x.branchId) === branchFilter);

  const teams = [];
  for (const b of scopedBranches) {
    const branchCollectors = collectors.filter((c) => String(c.branchId) === b.branchId);
    const branchAgents = agents.filter((a) => String(a.branchId) === b.branchId);
    const collected = money(branchCollectors.reduce((s, c) => s + (Number(c.collectedAmount) || 0), 0));
    const expected = expectedByBranch.get(b.branchId) || 0;
    const collectorsWithWork = branchCollectors.filter((c) => c.hasAssignments);
    const avgCollectedPerCollector = collectorsWithWork.length
      ? money(collected / collectorsWithWork.length)
      : null;
    const confirmedRevenue = money(branchAgents.reduce((s, a) => s + (Number(a.confirmedRevenue) || 0), 0));
    const stopsClosed = branchCollectors.reduce((s, c) => s + closedStops(c), 0);
    const stopsAssigned = branchCollectors.reduce((s, c) => s + (Number(c.visitsAssigned) || 0), 0);
    const exceptionCount = buildExceptions(branchCollectors, branchAgents, rangeLabel).length;

    teams.push({
      branchId: b.branchId,
      branchName: b.branchName,
      managerName: b.managerName || 'No manager assigned',
      hasManager: Boolean(b.managerName),
      collectors: branchCollectors.length,
      salesAgents: branchAgents.length,
      collected,
      expected,
      avgCollectedPerCollector,
      avgCollectorCount: collectorsWithWork.length,
      confirmedRevenuePerAgent: branchAgents.length ? money(confirmedRevenue / branchAgents.length) : null,
      confirmedRevenue,
      agentCount: branchAgents.length,
      stopsClosed,
      stopsAssigned,
      exceptionCount,
    });
  }

  const exceptions = buildExceptions(collectors, agents, rangeLabel);

  const directoryRole = String(opts.directoryRole || 'collectors').toLowerCase() === 'sales'
    ? 'sales'
    : 'collectors';
  const pageSize = Math.min(100, Math.max(1, Number(opts.directoryPageSize) || 20));
  const page = Math.max(1, Number(opts.directoryPage) || 1);
  const directorySource = directoryRole === 'sales' ? agents : collectors;
  const total = directorySource.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const current = Math.min(page, totalPages);
  const directoryItems = directorySource.slice((current - 1) * pageSize, current * pageSize).map((row) => (
    directoryRole === 'sales'
      ? {
        id: String(row.id),
        name: row.name,
        branchId: row.branchId != null ? String(row.branchId) : null,
        branchName: row.branchName || '—',
        revenue: money(row.confirmedRevenue),
        invoices: Number(row.invoiceCount) || 0,
        hasAssignments: Boolean(row.hasAssignments),
      }
      : {
        id: String(row.id),
        name: row.name,
        branchId: row.branchId != null ? String(row.branchId) : null,
        branchName: row.branchName || '—',
        collected: money(row.collectedAmount),
        stopsClosed: closedStops(row),
        stopsAssigned: Number(row.visitsAssigned) || 0,
        missed: Number(row.missedVisits) || 0,
        hasAssignments: Boolean(row.hasAssignments),
      }
  ));

  return {
    range: {
      start: rangeStart,
      end: rangeEnd,
      label: rangeLabel,
      preset: staff.preset,
    },
    teams,
    exceptions,
    directory: {
      role: directoryRole,
      items: directoryItems,
      pagination: { page: current, pageSize, total, totalPages },
    },
  };
}

function buildExceptions(collectors, agents, rangeLabel) {
  const rows = [];
  for (const c of collectors) {
    if (!c.hasAssignments) continue;
    // Leave days with no assigned stops are excluded upstream via hasAssignments / validAssigned.
    if (Number(c.leaveDaysExcluded) > 0 && Number(c.visitsAssigned) === 0) continue;
    const closed = closedStops(c);
    const assigned = Number(c.visitsAssigned) || 0;
    if (assigned > 0 && closed === 0) {
      rows.push({
        kind: 'collector_none_closed',
        staffId: String(c.id),
        staffName: c.name,
        branchId: c.branchId != null ? String(c.branchId) : null,
        branchName: c.branchName || '—',
        role: 'collector',
        count: assigned,
        detail: `${assigned} assigned, none closed`,
        rangeLabel,
      });
    }
    if (Number(c.missedVisits) > 0) {
      rows.push({
        kind: 'collector_missed',
        staffId: String(c.id),
        staffName: c.name,
        branchId: c.branchId != null ? String(c.branchId) : null,
        branchName: c.branchName || '—',
        role: 'collector',
        count: Number(c.missedVisits) || 0,
        detail: `${c.missedVisits} missed visit${Number(c.missedVisits) === 1 ? '' : 's'}`,
        rangeLabel,
      });
    }
  }
  for (const a of agents) {
    if (Number(a.invoiceCount) === 0 && Number(a.confirmedRevenue) === 0) {
      rows.push({
        kind: 'agent_no_sales',
        staffId: String(a.id),
        staffName: a.name,
        branchId: a.branchId != null ? String(a.branchId) : null,
        branchName: a.branchName || '—',
        role: 'sales',
        count: 0,
        detail: 'No confirmed sales in range',
        rangeLabel,
      });
    }
  }
  return rows;
}
