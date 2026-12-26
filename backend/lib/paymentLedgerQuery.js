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
