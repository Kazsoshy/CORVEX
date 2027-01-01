import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'path';
import {
  isBranchOfficeRecorder,
  isOfficeCollectionChannel,
} from '../lib/collectionPayment.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

describe('office collection channel', () => {
  it('detects office / walk-in channel aliases', () => {
    assert.equal(isOfficeCollectionChannel({ collection_channel: 'office' }), true);
    assert.equal(isOfficeCollectionChannel({ collectionChannel: 'walk_in' }), true);
    assert.equal(isOfficeCollectionChannel({ collection_channel: 'walk-in' }), true);
    assert.equal(isOfficeCollectionChannel({ collection_channel: 'field' }), false);
    assert.equal(isOfficeCollectionChannel({}), false);
  });

  it('wires office-batch and long-overdue collector routes', () => {
    const src = readFileSync(path.join(root, 'routes/collector.js'), 'utf8');
    assert.match(src, /\/payments\/office-batch/);
    assert.match(src, /collection_channel:\s*'office'/);
    assert.match(src, /\/long-overdue/);
    assert.match(src, /loadOverdueAccounts\(pool, \{ \.\.\.user, roleSlug: 'collector' \}/);
    const shared = readFileSync(path.join(root, 'lib/branchReports.js'), 'utf8');
    assert.match(shared, /reason_editable:\s*false/);
  });

  it('lets Branch Manager record office collections and close pending visits', () => {
    assert.equal(isBranchOfficeRecorder({ roleSlug: 'branch_manager' }), true);
    assert.equal(isBranchOfficeRecorder({ roleSlug: 'collector' }), false);
    assert.equal(isBranchOfficeRecorder({ roleSlug: 'customer' }), false);
    const applySrc = readFileSync(path.join(root, 'lib/collectionPayment.js'), 'utf8');
    assert.match(applySrc, /isBranchOfficeRecorder/);
    assert.match(applySrc, /closePendingOfficeCollectionVisits/);
    const bmSrc = readFileSync(path.join(root, 'routes/branchManager.js'), 'utf8');
    assert.match(bmSrc, /\/office-collections\/candidates/);
    assert.match(bmSrc, /\/office-collections\/batch/);
    assert.match(bmSrc, /collection_channel:\s*'office'/);
    const customerSrc = readFileSync(path.join(root, 'routes/customerPortal.js'), 'utf8');
    assert.doesNotMatch(customerSrc, /office-collections/);
  });

  it('requires vehicle when transport is available on transfer create', () => {
    const src = readFileSync(path.join(root, 'routes/inventory.js'), 'utf8');
    assert.match(src, /Select an available delivery truck for the expected delivery date/);
    assert.match(src, /transport_available/);
    assert.match(src, /alternative delivery arrangements/);
  });

  it('wires long-overdue not-present visit and location verify routes', () => {
    const collectorSrc = readFileSync(path.join(root, 'routes/collector.js'), 'utf8');
    assert.match(collectorSrc, /\/long-overdue\/:customerId\/not-present-visit/);
    assert.match(collectorSrc, /daysOverdue < DELINQUENT_FLAG_DAYS/);
    assert.match(collectorSrc, /Not-present proof is only for accounts 61 or more days overdue/);
    const customersSrc = readFileSync(path.join(root, 'routes/customers.js'), 'utf8');
    assert.match(customersSrc, /\/:id\/location-verify/);
  });

  it('opens Customer Not Available proof from the long-overdue desk', () => {
    const pageSrc = readFileSync(path.join(root, '../src/components/collector/LongOverduePage.jsx'), 'utf8');
    assert.match(pageSrc, /VisitOutcomeDrawer/);
    assert.match(pageSrc, /lockOutcome="not_available"/);
    assert.match(pageSrc, /LONG_OVERDUE_DAYS/);
    assert.doesNotMatch(pageSrc, /field-reports\?customer=/);
    const drawerSrc = readFileSync(path.join(root, '../src/components/collector/VisitOutcomeDrawer.jsx'), 'utf8');
    assert.match(drawerSrc, /A storefront photo is required/);
    assert.match(drawerSrc, /lockOutcome === 'not_available'/);
  });
});
