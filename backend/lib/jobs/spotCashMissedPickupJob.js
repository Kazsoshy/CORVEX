import {
  escalateOverdueMissedSpotCash,
  flagMissedSpotCashPickups,
} from '../spotCashMissedPickup.js';
import { manilaDateString } from '../sawCollection.js';

const DEFAULT_INTERVAL_MS = 15 * 60 * 1000;

/**
 * Periodically flag missed Spot Cash pickups (Manila calendar) and escalate
 * BM-overdue items to Operating Manager. Never cancels sales.
 */
export function startSpotCashMissedPickupJob(pool, { intervalMs = DEFAULT_INTERVAL_MS } = {}) {
  if (!pool) return () => {};

  let running = false;
  let lastFlagAsOf = null;

  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const asOf = manilaDateString();
      // Flag once per Manila day after first tick of that day (idempotent inside).
      if (lastFlagAsOf !== asOf) {
        const flagged = await flagMissedSpotCashPickups(pool, { asOfDate: asOf });
        if (flagged.flaggedCount > 0) {
          console.log(`[spotCashMissedPickup] flagged=${flagged.flaggedCount} asOf=${asOf}`);
        }
        lastFlagAsOf = asOf;
      }
      const escalated = await escalateOverdueMissedSpotCash(pool, { asOfDate: asOf });
      if (escalated.escalatedCount > 0) {
        console.log(`[spotCashMissedPickup] escalated=${escalated.escalatedCount} asOf=${asOf}`);
      }
    } catch (err) {
      console.error('[spotCashMissedPickupJob]', err.message);
    } finally {
      running = false;
    }
  };

  const bootTimer = setTimeout(tick, 20_000);
  const interval = setInterval(tick, Math.max(60_000, Number(intervalMs) || DEFAULT_INTERVAL_MS));
  if (typeof interval.unref === 'function') interval.unref();
  if (typeof bootTimer.unref === 'function') bootTimer.unref();

  return () => {
    clearTimeout(bootTimer);
    clearInterval(interval);
  };
}
