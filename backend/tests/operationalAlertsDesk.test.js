import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ALERT_CATEGORIES,
  alertSeverityDisplayLabel,
  buildFieldIncidentAlertMessage,
  categorizeAlertType,
  parseAlertTriageFields,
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

test('field incident alert message carries triage fields without Activity/Severity', () => {
  const message = buildFieldIncidentAlertMessage({
    remarks: 'Customer raised voice at gate',
    collectorName: 'Ana Reyes',
    customerCode: 'C-100',
    workDate: '2026-05-01',
    hasPhoto: true,
    reportId: 42,
    customerId: 9,
  });
  assert.match(message, /^Customer raised voice at gate/);
  assert.match(message, /Collector: Ana Reyes/);
  assert.match(message, /Customer code: C-100/);
  assert.match(message, /Work date: 2026-05-01/);
  assert.match(message, /Photo: Yes/);
  assert.match(message, /Report #42/);
  assert.doesNotMatch(message, /Activity:/);
  assert.doesNotMatch(message, /Severity:/);

  const parsed = parseAlertTriageFields(message);
  assert.equal(parsed.remarks, 'Customer raised voice at gate');
  assert.equal(parsed.collector, 'Ana Reyes');
  assert.equal(parsed.customerCode, 'C-100');
  assert.equal(parsed.workDate, '2026-05-01');
  assert.equal(parsed.photo, 'Yes');
  assert.equal(parsed.reportId, '42');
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
