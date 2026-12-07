/**
 * Optional BM branch goals (cash collected / sales revenue) per week|month.
 * Stored in system_settings key staff_performance_targets:<branchId>.
 * Legacy keys (productiveVisitPct, promisesKeptPct, newCustomers) are ignored.
 * First read of JSON that still contains legacy keys clears cashCollected/salesRevenue
 * so the BM re-enters them as intentional branch totals.
 */
export const STAFF_PERF_TARGET_KEY_PREFIX = 'staff_performance_targets:';

const PERIODS = ['week', 'month'];
const LEGACY_KEYS = ['productiveVisitPct', 'promisesKeptPct', 'newCustomers'];

const EMPTY_PERIOD = Object.freeze({
  cashCollected: null,
  salesRevenue: null,
});

export function staffPerfTargetSettingKey(branchId) {
  return `${STAFF_PERF_TARGET_KEY_PREFIX}${Number(branchId)}`;
}

export function emptyStaffPerformanceTargets() {
  return {
    week: { ...EMPTY_PERIOD },
    month: { ...EMPTY_PERIOD },
  };
}

function optionalAmount(value) {
  if (value == null || value === '') return { value: null };
  const n = Math.round(Number(value) * 100) / 100;
  if (!Number.isFinite(n) || n < 0) {
    return { error: 'Goals must be blank or a number zero or greater.' };
  }
  if (n > 9999999999.99) {
    return { error: 'Amount goal is too large.' };
  }
  return { value: n };
}

function blockHasLegacyKeys(block) {
  if (!block || typeof block !== 'object') return false;
  return LEGACY_KEYS.some((k) => Object.prototype.hasOwnProperty.call(block, k));
}

export function rawHasLegacyTargetKeys(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  return PERIODS.some((period) => blockHasLegacyKeys(src[period]));
}

/**
 * Normalize stored JSON. Ignores legacy keys without error.
 * When clearBranchGoals is true (legacy migration), cash/sales become null.
 */
export function normalizeStaffPerformanceTargets(raw, { clearBranchGoals = false } = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const out = emptyStaffPerformanceTargets();
  for (const period of PERIODS) {
    const block = src[period] && typeof src[period] === 'object' ? src[period] : {};
    if (clearBranchGoals) {
      out[period] = { cashCollected: null, salesRevenue: null };
      continue;
    }
    const cash = block.cashCollected == null || block.cashCollected === ''
      ? null
      : Number(block.cashCollected);
    const sales = block.salesRevenue == null || block.salesRevenue === ''
      ? null
      : Number(block.salesRevenue);
    out[period] = {
      cashCollected: Number.isFinite(cash) ? cash : null,
      salesRevenue: Number.isFinite(sales) ? sales : null,
    };
  }
  return out;
}

export function validateStaffPerformanceTargets(input) {
  const src = input && typeof input === 'object' ? input : {};
  const out = emptyStaffPerformanceTargets();
  for (const period of PERIODS) {
    const block = src[period] && typeof src[period] === 'object' ? src[period] : {};
    const cash = optionalAmount(block.cashCollected);
    if (cash.error) return { error: `Branch cash goal (${period}): ${cash.error}` };
    const sales = optionalAmount(block.salesRevenue);
    if (sales.error) return { error: `Branch sales goal (${period}): ${sales.error}` };
    out[period] = {
      cashCollected: cash.value,
      salesRevenue: sales.value,
    };
  }
  return { targets: out };
}

/**
 * @param {{ persistLegacyClear?: boolean }} [opts] persistLegacyClear=false makes this a pure read (the OM's read-only
 *   goal view): legacy goals are still shown cleared, but nothing is written back.
 */
export async function loadStaffPerformanceTargets(pool, branchId, { persistLegacyClear = true } = {}) {
  const id = Number(branchId);
  if (!Number.isFinite(id) || id <= 0) return emptyStaffPerformanceTargets();
  try {
    const result = await pool.query(
      `SELECT setting_value FROM system_settings WHERE setting_key = $1 LIMIT 1`,
      [staffPerfTargetSettingKey(id)],
    );
    if (!result.rows.length) return emptyStaffPerformanceTargets();
    const raw = result.rows[0].setting_value;
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    const legacy = rawHasLegacyTargetKeys(parsed);
    const normalized = normalizeStaffPerformanceTargets(parsed, { clearBranchGoals: legacy });
    if (legacy && persistLegacyClear) {
      // Persist cleaned shape so BM re-enters branch goals once.
      await saveStaffPerformanceTargets(pool, id, normalized);
    }
    return normalized;
  } catch {
    return emptyStaffPerformanceTargets();
  }
}

export async function saveStaffPerformanceTargets(pool, branchId, targets) {
  const id = Number(branchId);
  if (!Number.isFinite(id) || id <= 0) {
    throw new Error('Branch is required to save staff performance targets.');
  }
  const normalized = normalizeStaffPerformanceTargets(targets);
  await pool.query(
    `INSERT INTO system_settings (setting_key, setting_value, updated_at)
     VALUES ($1, $2, CURRENT_TIMESTAMP)
     ON CONFLICT (setting_key) DO UPDATE
       SET setting_value = EXCLUDED.setting_value, updated_at = CURRENT_TIMESTAMP`,
    [staffPerfTargetSettingKey(id), JSON.stringify(normalized)],
  );
  return normalized;
}

/**
 * Resolve the active branch goal for a metric against the current range bucket.
 * Prefer the exact week/month bucket. If This Week is blank but This Month is set,
 * fall back to the monthly goal (do not show "not set").
 *
 * @param {object} targets - { week, month } from loadStaffPerformanceTargets
 * @param {{ targetsBucket: 'week'|'month'|null, metric: 'cashCollected'|'salesRevenue' }} opts
 * @returns {{ amount: number|null, period: 'week'|'month'|null, fallback: boolean, label: string|null }}
 */
export function resolveActiveBranchGoal(targets, { targetsBucket, metric } = {}) {
  if (!targetsBucket || (metric !== 'cashCollected' && metric !== 'salesRevenue')) {
    return { amount: null, period: null, fallback: false, label: null };
  }
  const primaryRaw = targets?.[targetsBucket]?.[metric];
  const primary = primaryRaw != null && Number(primaryRaw) > 0 ? Number(primaryRaw) : null;
  if (primary != null) {
    return {
      amount: primary,
      period: targetsBucket,
      fallback: false,
      label: targetsBucket === 'month' ? 'monthly goal' : 'weekly goal',
    };
  }
  if (targetsBucket === 'week') {
    const monthRaw = targets?.month?.[metric];
    const monthAmt = monthRaw != null && Number(monthRaw) > 0 ? Number(monthRaw) : null;
    if (monthAmt != null) {
      return {
        amount: monthAmt,
        period: 'month',
        fallback: true,
        label: 'monthly goal',
      };
    }
  }
  return { amount: null, period: targetsBucket, fallback: false, label: null };
}

/** Suggested This Week amount from a monthly goal (monthly ÷ 4). */
export function suggestWeekFromMonth(monthAmount) {
  const n = Number(monthAmount);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.round((n / 4) * 100) / 100;
}
