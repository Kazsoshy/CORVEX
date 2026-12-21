import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  BLACKLIST_BLOCKS_ARRANGEMENT_MESSAGE,
  isCreditBlacklisted,
} from '../lib/customerBlacklist.js';

describe('customerBlacklist', () => {
  it('detects blacklisted credit rows', () => {
    assert.equal(isCreditBlacklisted({ is_blacklisted: true }), true);
    assert.equal(isCreditBlacklisted({ is_blacklisted: false }), false);
    assert.equal(isCreditBlacklisted(null), false);
    assert.equal(isCreditBlacklisted({}), false);
  });

  it('exposes a stable block message for installment arrangements', () => {
    assert.match(BLACKLIST_BLOCKS_ARRANGEMENT_MESSAGE, /blacklisted/i);
    assert.match(BLACKLIST_BLOCKS_ARRANGEMENT_MESSAGE, /Branch Manager/i);
  });
});
