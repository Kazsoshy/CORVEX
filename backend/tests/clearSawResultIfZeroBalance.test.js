import test from 'node:test';
import assert from 'node:assert/strict';
import { clearSawResultIfZeroBalance } from '../lib/collectionPayment.js';

test('clearSawResultIfZeroBalance deletes only when remaining is ~0', async () => {
  const calls = [];
  const client = {
    query: async (sql, params) => {
      calls.push({ sql, params });
      return { rowCount: 1 };
    },
  };

  const kept = await clearSawResultIfZeroBalance(client, 42, 10);
  assert.equal(kept.deleted, false);
  assert.equal(calls.length, 0);

  const cleared = await clearSawResultIfZeroBalance(client, 42, 0);
  assert.equal(cleared.deleted, true);
  assert.equal(calls.length, 1);
  assert.match(calls[0].sql, /DELETE FROM saw_results WHERE customer_id = \$1/i);
  assert.deepEqual(calls[0].params, [42]);
});
