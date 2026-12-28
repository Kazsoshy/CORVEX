import { loadCreditPolicies } from './creditPolicies.js';

export const ALERT_AGING_POLICY_KEY = 'alert_aging_policies';

export const DEFAULT_ALERT_AGING_POLICIES = {
  amberHours: 24,
  redHours: 48,
};

export function normalizeAlertAgingPolicies(input = {}) {
  const src = input && typeof input === 'object' ? input : {};
  const amber = Number(src.amberHours ?? src.amber_hours ?? DEFAULT_ALERT_AGING_POLICIES.amberHours);
  const red = Number(src.redHours ?? src.red_hours ?? DEFAULT_ALERT_AGING_POLICIES.redHours);
  if (!Number.isFinite(amber) || amber < 1 || amber > 720) {
    const err = new Error('Amber threshold must be between 1 and 720 hours.');
    err.status = 400;
    throw err;
  }
  if (!Number.isFinite(red) || red < 1 || red > 720) {
    const err = new Error('Red threshold must be between 1 and 720 hours.');
    err.status = 400;
    throw err;
  }
  if (red <= amber) {
    const err = new Error('Red threshold must be greater than Amber threshold.');
    err.status = 400;
    throw err;
  }
  return {
    amberHours: Math.round(amber),
    redHours: Math.round(red),
  };
}

export async function loadAlertAgingPolicies(pool) {
  try {
    const result = await pool.query(
      `SELECT setting_value FROM system_settings WHERE setting_key = $1 LIMIT 1`,
      [ALERT_AGING_POLICY_KEY]
    );
    if (!result.rows.length) return { ...DEFAULT_ALERT_AGING_POLICIES };
    const raw = result.rows[0].setting_value;
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return normalizeAlertAgingPolicies({ ...DEFAULT_ALERT_AGING_POLICIES, ...parsed });
  } catch {
    return { ...DEFAULT_ALERT_AGING_POLICIES };
  }
}

export async function saveAlertAgingPolicies(pool, input) {
  const next = normalizeAlertAgingPolicies(input);
  await pool.query(
    `INSERT INTO system_settings (setting_key, setting_value, updated_at)
     VALUES ($1, $2, CURRENT_TIMESTAMP)
     ON CONFLICT (setting_key) DO UPDATE
       SET setting_value = EXCLUDED.setting_value,
           updated_at = CURRENT_TIMESTAMP`,
    [ALERT_AGING_POLICY_KEY, JSON.stringify(next)]
  );
  return next;
}

export const APPROVAL_DEADLINE_POLICY_KEY = 'approval_deadline_policies';

export const APPROVAL_DEADLINE_TYPES = {
  credit: { tab: 'ci', label: 'Escalated credit limit', entityType: 'credit_investigation' },
  transfer: { tab: 'transfers', label: 'Stock transfer', entityType: 'transfer' },
  restock: { tab: 'restocks', label: 'Restock', entityType: 'restock' },
  branch_transfer: { tab: 'branch-transfers', label: 'Customer branch transfer', entityType: 'branch_transfer' },
};

/** Hours per request type. null means the company has not set a timeframe. */
export function normalizeApprovalDeadlinePolicies(input = {}) {
  const src = input && typeof input === 'object' ? input : {};
  const next = {};
  for (const [type, meta] of Object.entries(APPROVAL_DEADLINE_TYPES)) {
    const raw = src[type];
    if (raw == null || String(raw).trim() === '') {
      next[type] = null;
      continue;
    }
    const hours = Number(raw);
    if (!Number.isFinite(hours) || hours < 1 || hours > 720) {
      const err = new Error(`${meta.label} deadline must be between 1 and 720 hours, or blank to disable.`);
      err.status = 400;
      throw err;
    }
    next[type] = Math.round(hours);
  }
  return next;
}

export async function loadApprovalDeadlinePolicies(pool) {
  try {
    const result = await pool.query(
      `SELECT setting_value FROM system_settings WHERE setting_key = $1 LIMIT 1`,
      [APPROVAL_DEADLINE_POLICY_KEY]
    );
    const raw = result.rows[0]?.setting_value;
    return normalizeApprovalDeadlinePolicies(typeof raw === 'string' ? JSON.parse(raw) : raw);
  } catch {
    return normalizeApprovalDeadlinePolicies();
  }
}

export async function saveApprovalDeadlinePolicies(pool, input) {
  const next = normalizeApprovalDeadlinePolicies(input);
  await pool.query(
    `INSERT INTO system_settings (setting_key, setting_value, updated_at)
     VALUES ($1, $2, CURRENT_TIMESTAMP)
     ON CONFLICT (setting_key) DO UPDATE
       SET setting_value = EXCLUDED.setting_value,
           updated_at = CURRENT_TIMESTAMP`,
    [APPROVAL_DEADLINE_POLICY_KEY, JSON.stringify(next)]
  );
  return next;
}

export function computeApprovalDeadline(startedAt, hours, now = Date.now()) {
  if (!startedAt || !hours) return null;
  const start = new Date(startedAt).getTime();
  if (!Number.isFinite(start)) return null;
  const due = start + Number(hours) * 3600000;
  return {
    started_at: new Date(start).toISOString(),
    deadline_at: new Date(due).toISOString(),
    remaining_ms: due - now,
    overdue: now > due,
  };
}

export function pendingOmStartedAt(row) {
  const timeline = Array.isArray(row?.snapshot_json?.timeline) ? row.snapshot_json.timeline : [];
  for (let i = timeline.length - 1; i >= 0; i -= 1) {
    const entry = timeline[i];
    if ((entry?.step === 'source_release' || entry?.status === 'Pending OM') && entry.at) return entry.at;
  }
  return row?.updated_at || row?.created_at || null;
}

export async function loadApprovalDeadlines(pool, policies = null) {
  const config = policies || await loadApprovalDeadlinePolicies(pool);
  const items = [];
  const push = (type, id, branchId, ref, startedAt) => {
    const deadline = computeApprovalDeadline(startedAt, config[type]);
    if (deadline) items.push({ type, id: Number(id), branch_id: branchId, ref, ...deadline });
  };

  if (config.credit) {
    const ceiling = Number((await loadCreditPolicies(pool)).max_first_limit);
    const res = await pool.query(
      `SELECT ci_id, branch_id, COALESCE(resubmitted_at, created_at) AS started_at
       FROM credit_investigations
       WHERE status = 'Pending' AND requested_credit_limit > $1`,
      [ceiling]
    );
    for (const r of res.rows) push('credit', r.ci_id, r.branch_id, `CI-${r.ci_id}`, r.started_at);
  }
  if (config.transfer) {
    const res = await pool.query(
      `SELECT transfer_id, transfer_ref, source_branch_id, created_at
       FROM inventory_transfers WHERE status IN ('Pending Approval', 'Submitted')`
    );
    for (const r of res.rows) push('transfer', r.transfer_id, r.source_branch_id, r.transfer_ref || `TR-${r.transfer_id}`, r.created_at);
  }
  if (config.restock) {
    const res = await pool.query(
      `SELECT restock_id, restock_ref, branch_id, COALESCE(submitted_at, created_at) AS started_at
       FROM restock_headers WHERE status = 'Pending Approval'`
    );
    for (const r of res.rows) push('restock', r.restock_id, r.branch_id, r.restock_ref || `RS-${r.restock_id}`, r.started_at);
  }
  if (config.branch_transfer) {
    const res = await pool.query(
      `SELECT transfer_id, source_branch_id, snapshot_json, created_at, updated_at
       FROM customer_branch_transfers WHERE status = 'Pending OM'`
    );
    for (const r of res.rows) push('branch_transfer', r.transfer_id, r.source_branch_id, `BT-${r.transfer_id}`, pendingOmStartedAt(r));
  }
  return items;
}
