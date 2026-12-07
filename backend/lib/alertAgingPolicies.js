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
