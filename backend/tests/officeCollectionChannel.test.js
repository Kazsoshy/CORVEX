import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'path';
import { isOfficeCollectionChannel } from '../lib/collectionPayment.js';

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
    assert.match(src, /reason_editable:\s*false/);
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
    const customersSrc = readFileSync(path.join(root, 'routes/customers.js'), 'utf8');
    assert.match(customersSrc, /\/:id\/location-verify/);
  });
});
