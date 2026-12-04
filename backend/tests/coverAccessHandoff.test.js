import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'path';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

describe('cover access + next-day handoff wiring', () => {
  it('computeCollectorSawPriority accepts includeCoverage flag', () => {
    const src = readFileSync(path.join(root, 'lib/sawCollectionData.js'), 'utf8');
    assert.match(src, /includeCoverage\s*=\s*true/);
    assert.match(src, /fetchExpiredCoverHandoffPending/);
    assert.match(src, /handoff_from_cover/);
  });

  it('collector SAW routes disable coverage merge', () => {
    const src = readFileSync(path.join(root, 'routes/collector.js'), 'utf8');
    assert.match(src, /includeCoverage:\s*false/);
  });

  it('assertCollectorCustomerAccess requires own book or published visit', () => {
    const src = readFileSync(path.join(root, 'lib/collectionPayment.js'), 'utf8');
    assert.match(src, /account_manager_id/);
    assert.match(src, /not on your published route for today/);
  });

  it('rebook clears expired-cover Pendings back to primary candidates', () => {
    const src = readFileSync(path.join(root, 'lib/sawCollectionData.js'), 'utf8');
    assert.match(src, /handoffClearedCount/);
    assert.match(src, /cbc\.end_date < \$2::date/);
  });
});
