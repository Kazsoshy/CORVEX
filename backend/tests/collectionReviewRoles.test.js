import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';

const { default: approvalsRouter } = await import('../routes/approvals.js');
const { default: digitalReceiptsRouter } = await import('../routes/digitalReceipts.js');
const { default: customersRouter } = await import('../routes/customers.js');

const USERS = {
  bm: { id: 11, roleSlug: 'branch_manager', branchId: 1 },
  om: { id: 12, roleSlug: 'operating_manager', branchId: null },
  admin: { id: 13, roleSlug: 'super_admin', branchId: null },
};

/** Any query returns one permissive row, so a request that passes the role gate can finish. */
const ROW = {
  collectionpayment_id: 5,
  receipt_number: 'R-1',
  customer_id: 9,
  collector_id: 2,
  branch_id: 1,
  amount: '100',
  payment_date: '2026-01-01',
  status: 'Pending',
  outstanding_balance: '500',
  name: 'Tester',
  role_name: 'Role',
};

function makePool({ rows = [ROW], log = [] } = {}) {
  const run = async (sql, params) => {
    log.push({ sql: String(sql), params });
    return { rows, rowCount: rows.length };
  };
  return {
    log,
    query: run,
    connect: async () => {
      log.push({ sql: 'CONNECT' });
      return { query: run, release() {} };
    },
  };
}

async function withServer(mount, pool, fn) {
  const app = express();
  app.use(express.json());
  app.locals.pool = pool;
  app.use((req, _res, next) => {
    req.currentUser = USERS[req.get('x-user')];
    next();
  });
  mount(app);
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    return await fn(async (path, { user, method = 'GET', body } = {}) => {
      const res = await fetch(`${base}${path}`, {
        method,
        headers: { 'content-type': 'application/json', 'x-user': user },
        body: body ? JSON.stringify(body) : undefined,
      });
      return { status: res.status, json: await res.json().catch(() => ({})) };
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

const mountApprovals = (app) => app.use('/api/approvals', approvalsRouter);

test('reverse is refused with 403 for branch manager and operating manager', async () => {
  for (const user of ['bm', 'om']) {
    const pool = makePool();
    await withServer(mountApprovals, pool, async (call) => {
      const res = await call('/api/approvals/collections/5', {
        user, method: 'PATCH', body: { action: 'reverse', review_note: 'Wrong amount' },
      });
      assert.equal(res.status, 403, user);
      assert.equal(res.json.success, false);
      assert.equal(res.json.message, 'Only a Super Admin can reverse a collection.');
    });
    assert.equal(pool.log.length, 0, `${user}: nothing may touch the database`);
  }
});

test('super admin can still reverse a collection', async () => {
  const pool = makePool({ rows: [{ ...ROW, status: 'Completed' }] });
  await withServer(mountApprovals, pool, async (call) => {
    const res = await call('/api/approvals/collections/5', {
      user: 'admin', method: 'PATCH', body: { action: 'reverse', review_note: 'Wrong amount' },
    });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.match(res.json.message, /reversed/);
  });
  assert.ok(pool.log.some((q) => /status = 'Cancelled'/.test(q.sql)), 'reversal logic still runs');
});

test('confirm and reject still work for super admin, operating manager and branch manager', async () => {
  for (const user of ['bm', 'om', 'admin']) {
    const rejectPool = makePool();
    await withServer(mountApprovals, rejectPool, async (call) => {
      const res = await call('/api/approvals/collections/5', {
        user, method: 'PATCH', body: { action: 'reject', review_note: 'Bad data' },
      });
      assert.equal(res.status, 200, `${user} reject: ${JSON.stringify(res.json)}`);
      assert.match(res.json.message, /rejected/);
    });

    // Confirm runs the full balance update; with a fake database it only has to pass the role gate.
    const confirmPool = makePool({ rows: [] });
    await withServer(mountApprovals, confirmPool, async (call) => {
      const res = await call('/api/approvals/collections/5', {
        user, method: 'PATCH', body: { action: 'confirm' },
      });
      assert.notEqual(res.status, 403, `${user} confirm must not be forbidden`);
      assert.equal(res.status, 404, `${user} confirm reaches the review logic`);
    });
  }
});

test('a branch manager only lists receipts for the assigned branch', async () => {
  const pool = makePool({ rows: [] });
  await withServer((app) => app.use('/api/digital-receipts', digitalReceiptsRouter), pool, async (call) => {
    const res = await call('/api/digital-receipts?branch_id=99', { user: 'bm' });
    assert.equal(res.status, 200);
  });
  const listQuery = pool.log.find((q) => /FROM digital_receipts/.test(q.sql));
  assert.ok(listQuery.params.includes(1), 'branch 1 is applied');
  assert.ok(!listQuery.params.includes(99), 'the requested branch is ignored');
  assert.match(listQuery.sql, /cp\.customer_id/);
  assert.match(listQuery.sql, /cp\.review_note/);
  assert.match(listQuery.sql, /cp\.reviewed_at/);
  assert.match(listQuery.sql, /reviewed_by_name/);
});

test('a branch manager cannot open another branch receipt or customer', async () => {
  const otherBranch = makePool({ rows: [{ ...ROW, branch_id: 2, receipts_id: 3 }] });
  await withServer((app) => app.use('/api/digital-receipts', digitalReceiptsRouter), otherBranch, async (call) => {
    const res = await call('/api/digital-receipts/3', { user: 'bm' });
    assert.equal(res.status, 404);
  });

  const customerPool = makePool({ rows: [{ customer_id: 9, branch_id: 2 }] });
  await withServer((app) => app.use('/api/customers', customersRouter), customerPool, async (call) => {
    const res = await call('/api/customers/9', { user: 'bm' });
    assert.equal(res.status, 403);
    assert.match(res.json.message, /assigned branch/);
  });
});
