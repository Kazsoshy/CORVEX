import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const portal = fs.readFileSync(path.join(__dirname, '../routes/customerPortal.js'), 'utf8');
const ledger = fs.readFileSync(path.join(__dirname, '../lib/customerPaymentLedger.js'), 'utf8');

test('customer portal ledger stays on the linked account', () => {
  assert.ok(portal.includes("router.use(requireRole(['customer']))"), 'portal is customer-only');
  assert.ok(portal.includes("router.get('/ledger'"), 'list route exists');
  assert.ok(portal.includes("router.get('/ledger/:id'"), 'detail route exists');
  assert.ok(portal.includes('loadCustomerPaymentLedger(pool, customer.customer_id'), 'list uses linked customer');
  assert.ok(portal.includes('loadCustomerPaymentLedgerById(pool, customer.customer_id'), 'detail uses linked customer');
  assert.ok(ledger.includes("conditions = ['ch.customer_id = $1']"), 'list SQL is account-scoped');
  assert.ok(ledger.includes('WHERE ch.customer_id = $1'), 'detail SQL is account-scoped');
  assert.ok(ledger.includes('AND ch.credit_id = $2'), 'detail requires the requested record');
  assert.ok(!ledger.includes('query.customer_id'), 'caller cannot pick another account');
});
