/**
 * Shared SAW freshness helpers for daily job + open-page catch-up.
 */
import { manilaDateString } from './sawCollection.js';
import {
  computeOrgSawPriority,
  persistSawResults,
} from './sawCollectionData.js';

export const SAW_REFRESH_SETTING_KEY = 'saw_daily_refresh_state';

export async function getSawRefreshState(pool) {
  try {
    const result = await pool.query(
      `SELECT setting_value FROM system_settings WHERE setting_key = $1 LIMIT 1`,
      [SAW_REFRESH_SETTING_KEY]
    );
    const raw = result.rows[0]?.setting_value;
    if (!raw) return null;
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

async function saveSawRefreshState(pool, state) {
  await pool.query(
    `INSERT INTO system_settings (setting_key, setting_value, updated_at)
     VALUES ($1, $2, CURRENT_TIMESTAMP)
     ON CONFLICT (setting_key)
     DO UPDATE SET setting_value = EXCLUDED.setting_value, updated_at = CURRENT_TIMESTAMP`,
    [SAW_REFRESH_SETTING_KEY, JSON.stringify(state)]
  );
}

/**
 * Recompute + persist org SAW for a Manila work date.
 * Idempotent for the same asOf when force=false and state already matches.
 */
export async function ensureSawResultsFreshForManilaDate(pool, {
  asOfDate = null,
  force = false,
} = {}) {
  const asOf = asOfDate || manilaDateString();
  const existing = await getSawRefreshState(pool);
  if (!force && existing?.asOf === asOf && Number(existing.saved) >= 0) {
    return {
      refreshed: false,
      asOf,
      saved: Number(existing.saved) || 0,
      branches: Number(existing.branches) || 0,
      reason: 'already_fresh',
    };
  }

  const { ranked, stats } = await computeOrgSawPriority(pool, { asOfDate: asOf });
  const saved = await persistSawResults(pool, ranked, { replaceAll: true });
  const state = {
    asOf,
    saved,
    branches: Number(stats.branches) || 0,
    eligible: Number(stats.eligible) || 0,
    completedAt: new Date().toISOString(),
  };
  await saveSawRefreshState(pool, state);

  return {
    refreshed: true,
    asOf,
    saved,
    branches: state.branches,
    reason: 'recomputed',
  };
}

/** True when persisted SAW work date is before Manila today. */
export async function isSawResultsStale(pool, { asOfDate = null } = {}) {
  const today = asOfDate || manilaDateString();
  const state = await getSawRefreshState(pool);
  if (!state?.asOf) {
    // Fall back to max(generated_at) Manila date from saw_results.
    try {
      const result = await pool.query(
        `SELECT (MAX(generated_at) AT TIME ZONE 'Asia/Manila')::date::text AS as_of
         FROM saw_results`
      );
      const asOf = result.rows[0]?.as_of || null;
      return !asOf || asOf < today;
    } catch {
      return true;
    }
  }
  return String(state.asOf).slice(0, 10) < today;
}
