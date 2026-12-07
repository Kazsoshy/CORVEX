import { runScheduledSystemBackup } from '../systemBackup.js';

const DEFAULT_INTERVAL_MS = 60 * 1000;

/**
 * Runs Automatic JSON system backups per system_settings.backupSchedule
 * (Asia/Manila clock). Only works while the API process is up.
 */
export function startSystemBackupJob(pool, { intervalMs = DEFAULT_INTERVAL_MS } = {}) {
  if (!pool) return () => {};

  let running = false;

  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const result = await runScheduledSystemBackup(pool);
      if (result.created) {
        console.log(
          `[systemBackup] automatic backup id=${result.backup?.backup_id} asOf=${result.asOf} reason=${result.reason}`
        );
      }
    } catch (err) {
      console.error('[systemBackupJob]', err.message);
    } finally {
      running = false;
    }
  };

  const bootTimer = setTimeout(tick, 30_000);
  const interval = setInterval(tick, Math.max(60_000, Number(intervalMs) || DEFAULT_INTERVAL_MS));
  if (typeof interval.unref === 'function') interval.unref();
  if (typeof bootTimer.unref === 'function') bootTimer.unref();

  return () => {
    clearTimeout(bootTimer);
    clearInterval(interval);
  };
}
