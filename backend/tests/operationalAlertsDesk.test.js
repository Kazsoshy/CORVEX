import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ALERT_CATEGORIES,
  categorizeAlertType,
} from '../lib/operationalAlerts.js';

test('desk categories are Field Incident, Inventory, Other only', () => {
  assert.deepEqual(ALERT_CATEGORIES, ['Field Incident', 'Inventory', 'Other']);
});

test('categorizeAlertType maps kept writers', () => {
  assert.equal(categorizeAlertType('Field Incident'), 'Field Incident');
  assert.equal(categorizeAlertType('Inventory Stockout'), 'Inventory');
});

test('categorizeAlertType maps removed types to Other or Inventory leftovers', () => {
  assert.equal(categorizeAlertType('Territory Exception Review'), 'Other');
  assert.equal(categorizeAlertType('Customer Branch Transfer'), 'Other');
  assert.equal(categorizeAlertType('Inventory Stock Count Variance'), 'Inventory');
});

test('migration SQL resolves removed types without delete', async () => {
  const fs = await import('node:fs/promises');
  const sql = await fs.readFile(
    new URL('../migrations/106_resolve_non_urgent_operational_alerts.sql', import.meta.url),
    'utf8'
  );
  assert.match(sql, /Handled in Approval Center/);
  assert.match(sql, /status = 'Resolved'/);
  assert.doesNotMatch(sql, /^\s*DELETE\b/im);
  assert.doesNotMatch(sql, /^\s*DROP\b/im);
  assert.match(sql, /stock_count:/);
  assert.match(sql, /customer-territory-review:/);
  assert.match(sql, /customer-branch-transfer/);
});
