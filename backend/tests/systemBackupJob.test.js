import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseBackupSchedule,
  shouldRunScheduledBackup,
} from '../lib/systemBackup.js';

function atManilaParts({ year, month, day, hour, minute }) {
  // Asia/Manila is UTC+8 with no DST.
  return new Date(Date.UTC(year, month - 1, day, hour - 8, minute, 0));
}

test('parseBackupSchedule reads Daily at 02:00 AM', () => {
  const parsed = parseBackupSchedule('Daily at 02:00 AM');
  assert.equal(parsed.enabled, true);
  assert.equal(parsed.hour, 2);
  assert.equal(parsed.minute, 0);
});

test('parseBackupSchedule reads PM times', () => {
  const parsed = parseBackupSchedule('Daily at 2:30 PM');
  assert.equal(parsed.enabled, true);
  assert.equal(parsed.hour, 14);
  assert.equal(parsed.minute, 30);
});

test('parseBackupSchedule disables Off/Manual only', () => {
  assert.equal(parseBackupSchedule('Off').enabled, false);
  assert.equal(parseBackupSchedule('Manual only').enabled, false);
});

test('skips before scheduled Manila time', () => {
  const now = atManilaParts({ year: 2026, month: 12, day: 8, hour: 1, minute: 59 });
  const decision = shouldRunScheduledBackup('Daily at 02:00 AM', now, null);
  assert.equal(decision.run, false);
  assert.equal(decision.reason, 'before_gate');
  assert.equal(decision.asOf, '2026-12-08');
});

test('runs at scheduled Manila time when not yet saved', () => {
  const now = atManilaParts({ year: 2026, month: 12, day: 8, hour: 2, minute: 0 });
  const decision = shouldRunScheduledBackup('Daily at 02:00 AM', now, null);
  assert.equal(decision.run, true);
  assert.equal(decision.asOf, '2026-12-08');
  assert.equal(decision.reason, 'scheduled');
});

test('idempotent when already ran for Manila date', () => {
  const now = atManilaParts({ year: 2026, month: 12, day: 8, hour: 10, minute: 0 });
  const decision = shouldRunScheduledBackup('Daily at 02:00 AM', now, '2026-12-08');
  assert.equal(decision.run, false);
  assert.equal(decision.reason, 'already_ran');
});

test('catch-up when prior Manila date is stale', () => {
  const now = atManilaParts({ year: 2026, month: 12, day: 8, hour: 9, minute: 0 });
  const decision = shouldRunScheduledBackup('Daily at 02:00 AM', now, '2026-12-07');
  assert.equal(decision.run, true);
  assert.equal(decision.reason, 'catch_up');
});

test('disabled schedule never runs', () => {
  const now = atManilaParts({ year: 2026, month: 12, day: 8, hour: 15, minute: 0 });
  const decision = shouldRunScheduledBackup('Off', now, null);
  assert.equal(decision.run, false);
  assert.equal(decision.reason, 'disabled');
});
