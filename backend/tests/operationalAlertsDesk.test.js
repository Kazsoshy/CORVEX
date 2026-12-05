import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ALERT_CATEGORIES,
  alertSeverityDisplayLabel,
  categorizeAlertType,
} from '../lib/operationalAlerts.js';

test('desk categories are Field Incident, Inventory, Other only', () => {
  assert.deepEqual(ALERT_CATEGORIES, ['Field Incident', 'Inventory', 'Other']);
});

test('categorizeAlertType maps kept writers', () => {
  assert.equal(categorizeAlertType('Field Incident'), 'Field Incident');
  assert.equal(categorizeAlertType('Inventory Stockout'), 'Inventory');
});

test('severity display matches FAR labels', () => {
  assert.equal(alertSeverityDisplayLabel('Critical'), 'Critical');
  assert.equal(alertSeverityDisplayLabel('Medium'), 'Medium');
  assert.equal(alertSeverityDisplayLabel('Low'), 'Low');
  assert.equal(alertSeverityDisplayLabel('Warning'), 'Medium');
  assert.equal(alertSeverityDisplayLabel('Informational'), 'Low');
});

test('migration 107 resolves refused/dispute without deleting rows', async () => {
  const fs = await import('node:fs/promises');
  const sql = await fs.readFile(
    new URL('../migrations/107_alerts_refused_dispatch_only.sql', import.meta.url),
    'utf8'
  );
  assert.match(sql, /Handled in Collector Dispatch/);
  assert.match(sql, /Customer Refused/);
  assert.match(sql, /Payment Dispute/);
  assert.match(sql, /status = 'Resolved'/);
  assert.doesNotMatch(sql, /^\s*DELETE\b/im);
});
