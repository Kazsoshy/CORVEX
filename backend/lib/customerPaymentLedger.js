import {
  PAYMENT_LEDGER_DETAIL_SELECT,
  PAYMENT_LEDGER_FROM,
  PAYMENT_LEDGER_SELECT,
  PAYMENT_LEDGER_SUMMARY_SQL,
  PAYMENT_LEDGER_VISIBLE_SQL,
  appendLedgerFilters,
  ledgerOrderBy,
} from './paymentLedgerQuery.js';

const INTERNAL_LEDGER_FIELDS = [
  'collection_notes',
  'assigned_sales_agent_id',
  'received_by_id',
  'received_by_role_slug',
  'payment_branch_id',
  'branch_id',
];

function customerLedgerRow(row) {
  const safe = { ...row };
  if (!safe.reference_number) {
    const legacyRef = String(row.collection_notes || '').match(/Ref:\s*([^\n·]+)/i);
    if (legacyRef) safe.reference_number = legacyRef[1].trim();
  }
  for (const field of INTERNAL_LEDGER_FIELDS) delete safe[field];
  return safe;
}

/** Own-account payment ledger. Never accepts a caller-supplied customer id. */
export async function loadCustomerPaymentLedger(pool, customerId, query = {}) {
  const conditions = ['ch.customer_id = $1'];
  conditions.push(PAYMENT_LEDGER_VISIBLE_SQL);
  const params = [Number(customerId)];
  const pIdx = appendLedgerFilters(query, conditions, params, 2, { searchCustomer: false });
  const where = `WHERE ${conditions.join(' AND ')}`;
  const limit = Math.min(Math.max(Number(query.limit) || 500, 1), 1000);
  const page = Math.max(1, Number(query.page) || 1);
  const offset = (page - 1) * limit;

  const countResult = await pool.query(
    `SELECT ${PAYMENT_LEDGER_SUMMARY_SQL}
     ${PAYMENT_LEDGER_FROM} ${where}`,
    params
  );
  const total = Number(countResult.rows[0]?.total) || 0;

  const [result, balanceResult] = await Promise.all([
    pool.query(
      `SELECT ${PAYMENT_LEDGER_SELECT}
       ${PAYMENT_LEDGER_FROM}
       ${where}
       ORDER BY ${ledgerOrderBy(query)}
       LIMIT $${pIdx} OFFSET $${pIdx + 1}`,
      [...params, limit, offset]
    ),
    pool.query(
      `SELECT COALESCE(outstanding_balance, 0)::float AS outstanding_balance
       FROM customer_activity WHERE customer_id = $1`,
      [Number(customerId)]
    ),
  ]);

  return {
    data: result.rows.map(customerLedgerRow),
    summary: {
      total_collected: Number(countResult.rows[0]?.total_collected) || 0,
      total_outstanding: Number(balanceResult.rows[0]?.outstanding_balance) || 0,
      overdue_count: Number(countResult.rows[0]?.overdue_count) || 0,
      filtered_count: total,
    },
    pagination: {
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit) || 0,
    },
  };
}

export async function loadCustomerPaymentLedgerById(pool, customerId, creditId) {
  const result = await pool.query(
    `SELECT ${PAYMENT_LEDGER_DETAIL_SELECT}
     ${PAYMENT_LEDGER_FROM}
     WHERE ch.customer_id = $1
       AND ch.credit_id = $2
       AND ${PAYMENT_LEDGER_VISIBLE_SQL}
     LIMIT 1`,
    [Number(customerId), Number(creditId)]
  );
  return result.rows[0] ? customerLedgerRow(result.rows[0]) : null;
}
