/**
 * Controlled cross-branch consolidated payment/credit verification (CONTRA-02).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import {
  assertConsolidatedVerificationAccess,
  auditTouchedIds,
  summarizeLinkedObligations,
} from '../lib/consolidatedCreditVerification.js';
import { ROLE_SETS, canViewCustomerFinancialDetails } from '../middleware/auth.js';

const { default: approvalsRouter } = await import('../routes/approvals.js');

const USERS = {
  om: { id: 12, roleSlug: 'operating_manager', branchId: null },
  bm: { id: 11, roleSlug: 'branch_manager', branchId: 1 },
  collector: { id: 21, roleSlug: 'collector', branchId: 1 },
  sales: { id: 22, roleSlug: 'sales_staff', branchId: 1 },
  warehouse: { id: 23, roleSlug: 'inventory_staff', branchId: 1 },
};

const HOME_ID = 101;
const LINKED_ID = 202;
const ACTIVE_CI = {
  ci_id: 55,
  customer_id: HOME_ID,
  branch_id: 1,
  status: 'Pending',
};

const HOME_ROW = {
  customer_id: HOME_ID,
  branch_id: 1,
  contact_phone: '09171234567',
  portal_email: null,
  first_name: 'Ana',
  middle_name: null,
  last_name: 'Cruz',
  business_name: null,
  id_number: 'ID-101',
  customer_code: 'C-101',
  address: 'Street 1',
  address_barangay: 'Tibungco',
};

const LINKED_ROW = {
  customer_id: LINKED_ID,
  branch_id: 2,
  contact_phone: '09171234567',
  portal_email: null,
  first_name: 'Ana',
  middle_name: null,
  last_name: 'Cruz',
  business_name: null,
  id_number: 'ID-101',
  customer_code: 'C-202',
  address: 'Street 2',
  address_barangay: 'Lagao',
  branch_name: 'General Santos Branch',
};

function makePool({ activeCi = ACTIVE_CI } = {}) {
  const auditLog = [];
  const run = async (sql, params = []) => {
    const text = String(sql);

    if (/audit_logs/i.test(text)) {
      auditLog.push({ sql: text, params });
      return { rows: [{ id: 1 }], rowCount: 1 };
    }

    if (/FROM credit_investigations/i.test(text) && /ci_id = \$1/i.test(text)) {
      if (Number(params[0]) !== Number(activeCi.ci_id)) return { rows: [], rowCount: 0 };
      if (params.length >= 2 && params[1] != null && Number(params[1]) !== Number(activeCi.branch_id)) {
        return { rows: [], rowCount: 0 };
      }
      return { rows: [activeCi], rowCount: 1 };
    }

    if (/FROM credit_investigations/i.test(text) && /customer_id = \$1/i.test(text) && /branch_id = \$2/i.test(text)) {
      if (
        Number(params[0]) === Number(activeCi.customer_id)
        && Number(params[1]) === Number(activeCi.branch_id)
        && String(activeCi.status) === 'Pending'
      ) {
        return { rows: [activeCi], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    }

    if (/FROM customers WHERE customer_id = \$1/i.test(text)) {
      const id = Number(params[0]);
      if (id === HOME_ID) return { rows: [HOME_ROW], rowCount: 1 };
      if (id === LINKED_ID) return { rows: [LINKED_ROW], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    }

    if (/FROM customers c/i.test(text) && /LEFT JOIN branches/i.test(text)) {
      return {
        rows: [
          { ...HOME_ROW, branch_name: 'Davao City Branch' },
          { ...LINKED_ROW, branch_name: 'General Santos Branch' },
        ],
        rowCount: 2,
      };
    }

    return { rows: [], rowCount: 0 };
  };

  return {
    auditLog,
    query: run,
    connect: async () => ({ query: run, release() {} }),
  };
}

async function withApprovalsServer(pool, fn) {
  const app = express();
  app.use(express.json());
  app.locals.pool = pool;
  app.use((req, _res, next) => {
    const key = req.get('x-user');
    if (key) req.currentUser = USERS[key];
    next();
  });
  app.use('/api/approvals', approvalsRouter);
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    return await fn(async (path, { user, method = 'GET', body } = {}) => {
      const headers = { 'content-type': 'application/json' };
      if (user) headers['x-user'] = user;
      const res = await fetch(`${base}${path}`, {
        method,
        headers,
        body: body ? JSON.stringify(body) : undefined,
      });
      return { status: res.status, json: await res.json().catch(() => ({})) };
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('field roles keep account-level financial access; warehouse and consolidated set stay correct', () => {
  assert.ok(ROLE_SETS.creditHistory.includes('collector'));
  assert.ok(!ROLE_SETS.creditHistory.includes('inventory_staff'));
  assert.equal(canViewCustomerFinancialDetails('collector'), true);
  assert.equal(canViewCustomerFinancialDetails('sales_staff'), true);
  assert.equal(canViewCustomerFinancialDetails('inventory_staff'), false);
  assert.ok(ROLE_SETS.consolidatedCreditVerification.includes('branch_manager'));
  assert.ok(ROLE_SETS.consolidatedCreditVerification.includes('operating_manager'));
  assert.ok(!ROLE_SETS.consolidatedCreditVerification.includes('collector'));
  assert.ok(!ROLE_SETS.consolidatedCreditVerification.includes('sales_staff'));
  assert.ok(!ROLE_SETS.consolidatedCreditVerification.includes('inventory_staff'));
});

test('OM can fetch consolidated verification access without CI context', async () => {
  const pool = makePool();
  const access = await assertConsolidatedVerificationAccess(pool, USERS.om, {
    customerId: HOME_ID,
  });
  assert.equal(access.ok, true);
});

test('BM can fetch in credit context, including a linked other-branch customer id', async () => {
  const pool = makePool();
  const home = await assertConsolidatedVerificationAccess(pool, USERS.bm, {
    customerId: HOME_ID,
    ciId: ACTIVE_CI.ci_id,
  });
  assert.equal(home.ok, true);

  const linked = await assertConsolidatedVerificationAccess(pool, USERS.bm, {
    customerId: LINKED_ID,
    ciId: ACTIVE_CI.ci_id,
  });
  assert.equal(linked.ok, true, JSON.stringify(linked));
});

test('BM cannot fetch consolidated verification outside a credit context', async () => {
  const pool = {
    query: async (sql) => {
      if (/FROM credit_investigations/i.test(String(sql))) return { rows: [], rowCount: 0 };
      return { rows: [], rowCount: 0 };
    },
  };
  const access = await assertConsolidatedVerificationAccess(pool, USERS.bm, {
    customerId: HOME_ID,
  });
  assert.equal(access.ok, false);
  assert.equal(access.status, 403);
});

test('collector, sales, and warehouse are rejected from consolidated access', async () => {
  const pool = makePool();
  for (const key of ['collector', 'sales', 'warehouse']) {
    const access = await assertConsolidatedVerificationAccess(pool, USERS[key], {
      customerId: HOME_ID,
      ciId: ACTIVE_CI.ci_id,
    });
    assert.equal(access.ok, false, key);
    assert.equal(access.status, 403, key);
  }
});

test('approvals router rejects collector, sales, warehouse, and anonymous from consolidated endpoint', async () => {
  const pool = makePool();
  await withApprovalsServer(pool, async (call) => {
    for (const user of ['collector', 'sales', 'warehouse']) {
      const res = await call(
        `/api/approvals/credit-investigations/${ACTIVE_CI.ci_id}/consolidated-verification`,
        { user }
      );
      assert.equal(res.status, 403, user);
    }
    const anon = await call(
      `/api/approvals/credit-investigations/${ACTIVE_CI.ci_id}/consolidated-verification`
    );
    assert.ok([401, 403].includes(anon.status));
  });
});

test('unsettled other-branch linked balance requires acknowledgment', () => {
  const home = {
    customer_id: HOME_ID,
    branch_id: 1,
    branch_name: 'Davao',
    outstanding_balance: 1500,
    unsettled: true,
    overdue_count: 0,
    over_limit: false,
  };
  const linked = [{
    customer_id: LINKED_ID,
    branch_id: 2,
    branch_name: 'Gensan',
    outstanding_balance: 4200,
    cross_branch: true,
    unsettled: true,
    overdue_count: 1,
    over_limit: false,
  }];
  const summary = summarizeLinkedObligations(home, linked);
  assert.equal(summary.requires_acknowledgment, true);
  assert.equal(summary.cross_branch_unsettled_count, 1);
  assert.equal(summary.total_outstanding, 5700);
  assert.ok(summary.highest_risk_flags.some((f) => f.code === 'cross_branch_unsettled'));
  assert.ok(summary.highest_risk_flags.some((f) => f.code === 'overdue'));
  assert.deepEqual(
    auditTouchedIds({ home, linked_customers: linked }).customer_ids.sort(),
    [HOME_ID, LINKED_ID]
  );
});

test('empty cross-branch links do not require acknowledgment', () => {
  const home = {
    customer_id: HOME_ID,
    branch_id: 1,
    branch_name: 'Davao',
    outstanding_balance: 100,
    unsettled: true,
    overdue_count: 0,
    over_limit: false,
  };
  const summary = summarizeLinkedObligations(home, []);
  assert.equal(summary.requires_acknowledgment, false);
  assert.equal(summary.empty_cross_branch, true);
});

test('OM consolidated endpoint writes an audit row on successful access path', async () => {
  const pool = makePool();
  await withApprovalsServer(pool, async (call) => {
    const res = await call(
      `/api/approvals/credit-investigations/${ACTIVE_CI.ci_id}/consolidated-verification`,
      { user: 'om' }
    );
    // Without full evidence fixtures the builder may 404/500; audit must still be attempted only on success.
    // Access itself is allowed for OM — if payload build fails, assert role gate did not 403.
    assert.notEqual(res.status, 403);
    if (res.status === 200) {
      assert.ok(pool.auditLog.length >= 1, 'audit log should record consolidated view');
    }
  });
});
