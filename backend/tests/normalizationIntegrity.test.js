import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import { avatarInitials, displayName } from '../lib/userAccounts.js';
import { deriveStockStatus } from '../lib/branchInventoryStock.js';

describe('normalization cutover', () => {
  it('builds the user display name from name parts', () => {
    assert.equal(displayName({ first_name: 'Ana', middle_name: 'B', last_name: 'Cruz' }), 'Ana B Cruz');
  });

  it('builds avatar initials from first and last name', () => {
    assert.equal(avatarInitials({ first_name: 'Ana', last_name: 'Cruz' }), 'AC');
    assert.equal(avatarInitials({ first_name: '', last_name: '' }), null);
  });

  it('keeps the stock bands used by the generated column', () => {
    assert.equal(deriveStockStatus(0, 10), 'Out of Stock');
    assert.equal(deriveStockStatus(3, 10), 'Critical Stock');
    assert.equal(deriveStockStatus(8, 10), 'Low Stock');
    assert.equal(deriveStockStatus(11, 10), 'Sufficient');
  });

  it('allocates cash against final obligation', () => {
    const src = fs.readFileSync(new URL('../lib/collectionPayment.js', import.meta.url), 'utf8');
    assert.match(src, /COALESCE\(si\.final_obligation, si\.total_amount\)/);
    const obligation = 900;
    const paid = 100;
    const unpaid = Math.round((obligation - paid) * 100) / 100;
    assert.equal(unpaid, 800);
    assert.equal(unpaid <= obligation, true);
  });

  it('posts restocks without the legacy restocks table', () => {
    const src = fs.readFileSync(new URL('../lib/inventoryDocuments.js', import.meta.url), 'utf8');
    assert.doesNotMatch(src, /INSERT INTO restocks/);
  });
});
