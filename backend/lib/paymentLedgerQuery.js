/** Shared customer payment ledger SELECT (credit_history). */
export const PAYMENT_LEDGER_SELECT = `
  ch.credit_id,
  ch.customer_id,
  COALESCE(NULLIF(TRIM(CONCAT_WS(' ', c.first_name, c.middle_name, c.last_name)), ''), 'Customer') AS customer_name,
  c.customer_code,
  c.contact_phone,
  c.assigned_sales_agent_id,
  b.name AS branch_name,
  c.branch_id,
  ch.sales_id,
  si.invoice_number,
  si.total_amount AS invoice_amount,
  si.original_total_amount,
  si.discount_rate,
  si.discount_amount,
  si.final_obligation,
  si.pay_type,
  si.payment_arrangement,
  si.spot_cash_settlement,
  si.term_months,
  si.monthly_amount,
  si.first_due_date::text AS first_due_date,
  si.due_date AS invoice_due_date,
  si.invoices_date::text AS invoices_date,
  ch.collection_id,
  cp.receipt_number,
  cp.notes AS collection_notes,
  cp.status AS collection_status,
  cp.branch_id AS payment_branch_id,
  cp.reference_number,
  cp.payment_date::text AS payment_date,
  cp.payment_time::text AS payment_time,
  cp.collector_id AS received_by_id,
  pm.method_name AS payment_method,
  COALESCE(NULLIF(TRIM(collector.full_name), ''), collector.email) AS collector_name,
  COALESCE(NULLIF(TRIM(collector.full_name), ''), collector.email) AS received_by_name,
  receiver_role.slug AS received_by_role_slug,
  receiver_role.role_name AS received_by_role_name,
  CASE
    WHEN COALESCE(si.spot_cash_settlement, '') IN ('gcash_recorded', 'awaiting_pickup', 'collected')
      OR (si.pay_type = 'full' AND COALESCE(cp.notes, '') ILIKE '%Spot Cash%')
      THEN 'Spot Cash (at sale)'
    WHEN si.pay_type = 'installment'
      THEN 'Installment collection'
    ELSE 'Field collection'
  END AS payment_source,
  CASE
    WHEN receiver_role.slug = 'sales_staff' THEN 'Sales Agent'
    WHEN receiver_role.slug = 'collector' THEN 'Collector'
    WHEN receiver_role.role_name IS NOT NULL THEN receiver_role.role_name
    ELSE NULL
  END AS received_by_role_label,
  ch.previous_balance,
  ch.payment_amount,
  ch.remaining_balance,
  ch.payment_status,
  CASE
    WHEN ch.remaining_balance > 0
      AND si.due_date IS NOT NULL
      AND si.due_date < CURRENT_DATE
    THEN 'Overdue'
    WHEN ch.remaining_balance <= 0 THEN 'Paid'
    WHEN ch.payment_status = 'Paid' AND ch.remaining_balance > 0 THEN 'Partial'
    WHEN cp.status = 'Cancelled' THEN 'Void'
    WHEN cp.status = 'Pending' THEN 'Pending'
    ELSE ch.payment_status
  END AS display_status,
  CASE
    WHEN ch.remaining_balance > 0
      AND si.due_date IS NOT NULL
      AND si.due_date < CURRENT_DATE
    THEN (CURRENT_DATE - si.due_date)::int
    ELSE NULL
  END AS days_overdue,
  ch.transaction_date,
  CASE WHEN cp.payment_proof_image IS NOT NULL AND BTRIM(cp.payment_proof_image) <> '' THEN TRUE ELSE FALSE END AS has_payment_proof
`;

export const PAYMENT_LEDGER_DETAIL_SELECT = `
  ${PAYMENT_LEDGER_SELECT},
  cp.payment_proof_image
`;

export const PAYMENT_LEDGER_FROM = `
  FROM credit_history ch
  JOIN customers c ON c.customer_id = ch.customer_id
  JOIN branches b ON b.id = c.branch_id
  LEFT JOIN sales_invoices si ON si.sales_invoices_id = ch.sales_id
  LEFT JOIN collection_payment cp ON cp.collectionpayment_id = ch.collection_id
  LEFT JOIN payment_methods pm ON pm.payment_method_id = cp.payment_method_id
  LEFT JOIN users collector ON collector.id = cp.collector_id
  LEFT JOIN roles receiver_role ON receiver_role.role_id = collector.role_id
`;

export const PAYMENT_LEDGER_VISIBLE_SQL = "(ch.sales_id IS NULL OR si.status = 'Confirmed')";

export const PAYMENT_LEDGER_SUMMARY_SQL = `
  COUNT(*)::int AS total,
  COALESCE(SUM(ch.payment_amount), 0)::float AS total_collected,
  COALESCE(SUM(CASE WHEN ch.remaining_balance > 0 THEN ch.remaining_balance ELSE 0 END), 0)::float AS total_outstanding,
  COUNT(*) FILTER (
    WHERE ch.remaining_balance > 0
      AND si.due_date IS NOT NULL
      AND si.due_date < CURRENT_DATE
  )::int AS overdue_count
`;

export function appendLedgerFilters(query, conditions, params, pIdx, { searchCustomer = true } = {}) {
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

  if (query.received_by_id) {
    conditions.push(`cp.collector_id = $${nextIdx++}`);
    params.push(Number(query.received_by_id));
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
    const customerSearch = searchCustomer
      ? `CONCAT_WS(' ', c.first_name, c.middle_name, c.last_name) ILIKE $${nextIdx}
          OR COALESCE(c.customer_code, '') ILIKE $${nextIdx}
          OR `
      : '';
    conditions.push(`(
          ${customerSearch}COALESCE(si.invoice_number, '') ILIKE $${nextIdx}
          OR COALESCE(cp.receipt_number, '') ILIKE $${nextIdx}
          OR COALESCE(cp.reference_number, '') ILIKE $${nextIdx}
          OR COALESCE(NULLIF(TRIM(collector.full_name), ''), collector.email, '') ILIKE $${nextIdx}
        )`);
    params.push(`%${q}%`);
    nextIdx += 1;
  }

  return nextIdx;
}

export function ledgerOrderBy(query) {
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

