import {
  PAYMENT_LEDGER_DETAIL_SELECT,
  PAYMENT_LEDGER_FROM,
  PAYMENT_LEDGER_SELECT,
} from './paymentLedgerQuery.js';

function appendLedgerFilters(query, conditions, params, pIdx) {
  let nextIdx = pIdx;

  const status = String(query.payment_status || query.status || '').trim();
  if (status && status !== 'All') {
    if (status === 'Overdue') {
      conditions.push(`ch.remaining_balance > 0 AND si.due_date IS NOT NULL AND si.due_date < CURRENT_DATE`);
    } else if (status === 'Partial') {
      conditions.push(`ch.remaining_balance > 0 AND (
          ch.payment_status = 'Partial'
          OR (ch.payment_status = 'Paid' AND ch.remaining_balance > 0)
        )`);
    } else if (status === 'Paid') {
      conditions.push(`ch.remaining_balance <= 0`);
    } else {
      conditions.push(`ch.payment_status = $${nextIdx++}`);
      params.push(status);
    }
  }

  const dateFrom = query.date_from || query.from || query.start_date;
  if (dateFrom) {
    conditions.push(`ch.transaction_date >= $${nextIdx++}`);
    params.push(dateFrom);
  }
  const dateTo = query.date_to || query.to || query.end_date;
  if (dateTo) {
    conditions.push(`ch.transaction_date <= $${nextIdx++}`);
    params.push(dateTo);
  }

  const method = query.payment_method || query.method;
  if (method && method !== 'All') {
    conditions.push(`LOWER(COALESCE(pm.method_name, '')) = LOWER($${nextIdx++})`);
    params.push(String(method).trim());
  }

  if (query.received_by) {
    const receiver = String(query.received_by).trim();
    if (receiver) {
      conditions.push(`COALESCE(NULLIF(TRIM(collector.full_name), ''), collector.email, '') ILIKE $${nextIdx++}`);
      params.push(`%${receiver}%`);
    }
  }

  const source = String(query.payment_source || query.source || '').trim().toLowerCase();
  if (source && source !== 'all') {
    if (source === 'spot_cash' || source === 'spot cash (at sale)') {
      conditions.push(`(
          COALESCE(si.spot_cash_settlement, '') IN ('gcash_recorded', 'awaiting_pickup', 'collected')
          OR (si.pay_type = 'full' AND COALESCE(cp.notes, '') ILIKE '%Spot Cash%')
        )`);
    } else if (source === 'installment' || source === 'installment collection') {
      conditions.push(`si.pay_type = 'installment'`);
    } else if (source === 'field' || source === 'field collection') {
      conditions.push(`(
          COALESCE(si.pay_type, '') IS DISTINCT FROM 'installment'
          AND COALESCE(si.spot_cash_settlement, '') NOT IN ('gcash_recorded', 'awaiting_pickup', 'collected')
          AND COALESCE(cp.notes, '') NOT ILIKE '%Spot Cash%'
        )`);
    }
  }

  const q = String(query.q || query.search || '').trim();
  if (q) {
    conditions.push(`(
          COALESCE(si.invoice_number, '') ILIKE $${nextIdx}
          OR COALESCE(cp.receipt_number, '') ILIKE $${nextIdx}
          OR COALESCE(cp.reference_number, '') ILIKE $${nextIdx}
          OR COALESCE(NULLIF(TRIM(collector.full_name), ''), collector.email, '') ILIKE $${nextIdx}
        )`);
    params.push(`%${q}%`);
    nextIdx += 1;
  }

  return nextIdx;
}

function ledgerOrderBy(query) {
  const sortKey = String(query.sort || 'date').toLowerCase();
  const sortDir = String(query.sort_dir || 'desc').toLowerCase() === 'asc' ? 'ASC' : 'DESC';
  const sortMap = {
    date: `ch.transaction_date ${sortDir}, ch.credit_id ${sortDir}`,
    paid: `ch.payment_amount ${sortDir}, ch.credit_id ${sortDir}`,
    remaining: `ch.remaining_balance ${sortDir}, ch.credit_id ${sortDir}`,
    status: `display_status ${sortDir}, ch.credit_id ${sortDir}`,
  };
  return sortMap[sortKey] || sortMap.date;
}

/** Own-account payment ledger. Never accepts a caller-supplied customer id. */
export async function loadCustomerPaymentLedger(pool, customerId, query = {}) {
  const conditions = ['ch.customer_id = $1'];
  const params = [Number(customerId)];
  const pIdx = appendLedgerFilters(query, conditions, params, 2);
  const where = `WHERE ${conditions.join(' AND ')}`;
  const limit = Math.min(Math.max(Number(query.limit) || 500, 1), 1000);
  const page = Math.max(1, Number(query.page) || 1);
  const offset = (page - 1) * limit;

  const countResult = await pool.query(
    `SELECT COUNT(*)::int AS total,
            COALESCE(SUM(ch.payment_amount), 0)::float AS total_collected,
            COALESCE(SUM(CASE WHEN ch.remaining_balance > 0 THEN ch.remaining_balance ELSE 0 END), 0)::float AS total_outstanding,
            COUNT(*) FILTER (
              WHERE ch.remaining_balance > 0
                AND si.due_date IS NOT NULL
                AND si.due_date < CURRENT_DATE
            )::int AS overdue_count
     ${PAYMENT_LEDGER_FROM} ${where}`,
    params
  );
  const total = Number(countResult.rows[0]?.total) || 0;

  const result = await pool.query(
    `SELECT ${PAYMENT_LEDGER_SELECT}
     ${PAYMENT_LEDGER_FROM}
     ${where}
     ORDER BY ${ledgerOrderBy(query)}
     LIMIT $${pIdx} OFFSET $${pIdx + 1}`,
    [...params, limit, offset]
  );

  return {
    data: result.rows,
    summary: {
      total_collected: Number(countResult.rows[0]?.total_collected) || 0,
      total_outstanding: Number(countResult.rows[0]?.total_outstanding) || 0,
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
     LIMIT 1`,
    [Number(customerId), Number(creditId)]
  );
  return result.rows[0] || null;
}
