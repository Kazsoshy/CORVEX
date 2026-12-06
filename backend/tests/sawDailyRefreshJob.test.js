import test from 'node:test';
import assert from 'node:assert/strict';
import { shouldRunSawDailyRefresh } from '../lib/jobs/sawDailyRefreshJob.js';

function atManilaParts({ year, month, day, hour, minute }) {
  // Build a UTC instant that formats as the desired Manila local clock.
  // Asia/Manila is UTC+8 with no DST.
  return new Date(Date.UTC(year, month - 1, day, hour - 8, minute, 0));
}

test('skips before 12:05 AM Manila', () => {
  const now = atManilaParts({ year: 2026, month: 12, day: 5, hour: 0, minute: 4 });
  const decision = shouldRunSawDailyRefresh(now, null);
  assert.equal(decision.run, false);
  assert.equal(decision.reason, 'before_gate');
  assert.equal(decision.asOf, '2026-12-05');
});

test('runs at 12:05 AM Manila when not yet saved', () => {
  const now = atManilaParts({ year: 2026, month: 12, day: 5, hour: 0, minute: 5 });
  const decision = shouldRunSawDailyRefresh(now, null);
  assert.equal(decision.run, true);
  assert.equal(decision.asOf, '2026-12-05');
});

test('idempotent when already ran for Manila date', () => {
  const now = atManilaParts({ year: 2026, month: 12, day: 5, hour: 10, minute: 0 });
  const decision = shouldRunSawDailyRefresh(now, '2026-12-05');
  assert.equal(decision.run, false);
  assert.equal(decision.reason, 'already_ran');
});

test('catch-up when prior Manila date is stale', () => {
  const now = atManilaParts({ year: 2026, month: 12, day: 5, hour: 9, minute: 0 });
  const decision = shouldRunSawDailyRefresh(now, '2026-12-04');
  assert.equal(decision.run, true);
  assert.equal(decision.reason, 'catch_up');
});
