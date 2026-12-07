import { manilaDateString } from '../sawCollection.js';
import {
  ensureSawResultsFreshForManilaDate,
  getSawRefreshState,
} from '../sawRefresh.js';

const DEFAULT_INTERVAL_MS = 60 * 1000;
const RUN_AFTER_HOUR = 0;
const RUN_AFTER_MINUTE = 5;

function manilaClockParts(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const get = (type) => parts.find((p) => p.type === type)?.value || '0';
  return {
    asOf: `${get('year')}-${get('month')}-${get('day')}`,
    hour: Number(get('hour')),
    minute: Number(get('minute')),
  };
}

export function shouldRunSawDailyRefresh(now = new Date(), lastAsOf = null) {
  const { asOf, hour, minute } = manilaClockParts(now);
  const pastGate = hour > RUN_AFTER_HOUR
    || (hour === RUN_AFTER_HOUR && minute >= RUN_AFTER_MINUTE);
  if (!pastGate) return { run: false, asOf, reason: 'before_gate' };
  if (lastAsOf && String(lastAsOf).slice(0, 10) === asOf) {
    return { run: false, asOf, reason: 'already_ran' };
  }
  return { run: true, asOf, reason: lastAsOf ? 'catch_up' : 'scheduled' };
}

/**
 * Daily SAW recompute at 12:05 AM Asia/Manila (catch-up on later ticks / boot).
 * Idempotent per Manila date via system_settings.
 */
export function startSawDailyRefreshJob(pool, { intervalMs = DEFAULT_INTERVAL_MS } = {}) {
  if (!pool) return () => {};

  let running = false;

  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const state = await getSawRefreshState(pool);
      const decision = shouldRunSawDailyRefresh(new Date(), state?.asOf || null);
      if (!decision.run) return;

      console.log(
        `[sawDailyRefresh] start asOf=${decision.asOf} reason=${decision.reason}`
      );
      const result = await ensureSawResultsFreshForManilaDate(pool, {
        asOfDate: decision.asOf,
        force: true,
      });
      console.log(
        `[sawDailyRefresh] end asOf=${decision.asOf} branches=${result.branches} rows=${result.saved}`
      );
    } catch (err) {
      console.error('[sawDailyRefreshJob]', err.message);
    } finally {
      running = false;
    }
  };

  const bootTimer = setTimeout(tick, 25_000);
  const interval = setInterval(tick, Math.max(60_000, Number(intervalMs) || DEFAULT_INTERVAL_MS));
  if (typeof interval.unref === 'function') interval.unref();
  if (typeof bootTimer.unref === 'function') bootTimer.unref();

  return () => {
    clearTimeout(bootTimer);
    clearInterval(interval);
  };
}

export { manilaDateString };
