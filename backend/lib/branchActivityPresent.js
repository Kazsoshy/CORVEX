/**
 * BM Branch Activity presentation — readable sentences, categories, scrubbing.
 * Display-only; does not change what is written to audit_logs.
 */

const TECHNICAL_REF = /\b[a-z_]+:\d+\b/gi;
const JSONISH = /[{[][\s\S]*[}\]]/;
const IPISH = /\b(?:\d{1,3}\.){3}\d{1,3}\b|\b(?:[0-9a-f]{0,4}:){2,}[0-9a-f]{0,4}\b/gi;
const UAISH = /\b(?:mozilla\/|chrome\/|safari\/|applewebkit)\b/i;
const SQLISH = /\b(?:select|insert|update|delete|from|where)\b.+\b(?:from|into|set|values)\b/i;

/** PHP amount with thousands separators (e.g. PHP 28,500.00). */
export function formatPhpAmount(amount) {
  const value = Number(amount);
  if (!Number.isFinite(value)) return null;
  return `PHP ${value.toLocaleString('en-PH', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function normalizeBranchActivityCategory(module) {
  const m = String(module || '').toLowerCase();
  if (m.includes('collection') || m.includes('payment')) return 'Collections';
  if (m.includes('credit')) return 'Credit';
  if (m.includes('approval')) return 'Approvals';
  if (m.includes('invoice') || (m.includes('sales') && !m.includes('field'))) return 'Invoices';
  if (m.includes('inventory') || m.includes('product') || m.includes('restock') || m.includes('stock')) {
    return 'Inventory';
  }
  if (
    m.includes('field')
    || m.includes('operation')
    || m.includes('territor')
    || m.includes('branch manager')
    || m.includes('customer')
  ) {
    return 'Field Operations';
  }
  if (m.includes('user')) return 'Users';
  return 'Field Operations';
}

export function parseAffectedRecord(ref) {
  const text = String(ref || '').trim();
  const match = text.match(/^([a-z_]+):(\d+)(?::.*)?$/i);
  if (!match) return null;
  return { kind: match[1].toLowerCase(), id: Number(match[2]) };
}

export function scrubTechnicalText(value) {
  let text = String(value == null ? '' : value).trim();
  if (!text) return '';
  if (JSONISH.test(text) && (text.startsWith('{') || text.startsWith('['))) return '';
  if (UAISH.test(text)) return '';
  if (SQLISH.test(text)) return '';
  text = text.replace(TECHNICAL_REF, '').replace(IPISH, '');
  text = text.replace(/\s{2,}/g, ' ').replace(/\s+([.,;:])/g, '$1').trim();
  return text;
}

function extractReceipt(description) {
  const match = String(description || '').match(/\b(RCP[-A-Z0-9]+)\b/i);
  return match ? match[1] : null;
}

function extractPhpAmount(description) {
  const match = String(description || '').match(/PHP\s*([\d,]+(?:\.\d+)?)/i);
  if (!match) return null;
  return formatPhpAmount(String(match[1]).replace(/,/g, ''));
}

function customerLabel(row) {
  const name = String(row?.customer_name || '').trim();
  if (name && !/^customer\s*#?\d+$/i.test(name)) return name;
  return null;
}

function methodPhrase(method) {
  const raw = String(method || '').trim().toLowerCase();
  if (!raw) return 'collection';
  if (raw.includes('gcash') || raw.includes('g-cash')) return 'GCash collection';
  if (raw.includes('bank')) return 'bank collection';
  if (raw.includes('check') || raw.includes('cheque')) return 'cheque collection';
  if (raw.includes('spot')) return 'Spot Cash collection';
  if (raw.includes('cash')) return 'cash collection';
  return `${String(method).trim()} collection`;
}

/**
 * One plain sentence for the BM "What happened" column.
 */
export function buildBranchActivitySentence(row = {}) {
  const activity = String(row.activity || row.action || '').trim();
  const customer = customerLabel(row);
  const amount = row.amount != null ? formatPhpAmount(row.amount) : extractPhpAmount(row.description);
  const receipt = row.receipt_number || extractReceipt(row.description);
  const reportId = row.report_id != null ? String(row.report_id) : null;
  const notes = scrubTechnicalText(row.description || row.status_details || '');

  if (/collection recorded|early settlement/i.test(activity)) {
    const kind = /early settlement/i.test(activity)
      ? 'early settlement collection'
      : methodPhrase(row.payment_method);
    let sentence = `Recorded a ${kind}`;
    if (amount) sentence += ` of ${amount}`;
    if (customer) sentence += ` from ${customer}`;
    if (receipt) sentence += `, receipt ${receipt}`;
    return `${sentence}.`;
  }

  if (/collection confirmed|payment confirmed/i.test(activity)) {
    return [
      'Confirmed a collection',
      amount ? `of ${amount}` : null,
      customer ? `from ${customer}` : null,
      receipt ? `(${receipt})` : null,
    ].filter(Boolean).join(' ') + '.';
  }

  if (/collection rejected/i.test(activity)) {
    return [
      'Rejected a collection',
      amount ? `of ${amount}` : null,
      customer ? `from ${customer}` : null,
      receipt ? `(${receipt})` : null,
    ].filter(Boolean).join(' ') + '.';
  }

  if (/collection reversed/i.test(activity)) {
    return [
      'Reversed a collection',
      amount ? `of ${amount}` : null,
      customer ? `for ${customer}` : null,
      receipt ? `(${receipt})` : null,
    ].filter(Boolean).join(' ') + '.';
  }

  if (/approve invoice|invoice approved/i.test(activity)) {
    return customer
      ? `Approved an invoice for ${customer}.`
      : 'Approved an invoice.';
  }

  if (/reject invoice|invoice rejected/i.test(activity)) {
    return customer
      ? `Rejected an invoice for ${customer}.`
      : 'Rejected an invoice.';
  }

  if (/credit approved/i.test(activity)) {
    return customer
      ? `Approved a credit request for ${customer}.`
      : 'Approved a credit request.';
  }

  if (/credit rejected/i.test(activity)) {
    return customer
      ? `Rejected a credit request for ${customer}.`
      : 'Rejected a credit request.';
  }

  if (/revision/i.test(activity) && /credit/i.test(activity)) {
    return customer
      ? `Returned a credit request for ${customer} for revision.`
      : 'Returned a credit request for revision.';
  }

  if (/resolve alert|exception resolved/i.test(activity)) {
    return notes && notes.length < 120
      ? `Resolved an exception: ${notes.replace(/\.$/, '')}.`
      : 'Resolved an exception.';
  }

  if (/escalate alert|exception escalated/i.test(activity)) {
    return 'Escalated an exception to organization review.';
  }

  if (/report incident/i.test(activity)) {
    return customer
      ? `Reported a field incident for ${customer}.`
      : 'Reported a field incident.';
  }

  if (/follow-up acknowledgement|follow-up acknowledgment/i.test(activity)) {
    return customer
      ? `Acknowledged a collection follow-up for ${customer}${reportId ? ` (report ${reportId})` : ''}.`
      : `Acknowledged a collection follow-up${reportId ? ` (report ${reportId})` : ''}.`;
  }

  if (/follow-up|bm follow-up/i.test(activity)) {
    return customer
      ? `Recorded a follow-up decision for ${customer}${reportId ? ` (report ${reportId})` : ''}.`
      : `Recorded a follow-up decision${reportId ? ` (report ${reportId})` : ''}.`;
  }

  if (/unavailability/i.test(activity)) {
    return /confirm/i.test(activity)
      ? 'Confirmed a collector unavailability request.'
      : /reject/i.test(activity)
        ? 'Rejected a collector unavailability request.'
        : 'Submitted a collector unavailability request.';
  }

  if (/coverage/i.test(activity)) {
    return /cancel/i.test(activity)
      ? 'Cancelled collector coverage.'
      : 'Created collector coverage.';
  }

  if (/create customer/i.test(activity)) {
    return customer ? `Created customer ${customer}.` : 'Created a customer record.';
  }

  if (/update customer/i.test(activity)) {
    return customer ? `Updated customer ${customer}.` : 'Updated a customer record.';
  }

  if (/restock/i.test(activity)) {
    if (/approv/i.test(activity)) return 'Approved a restock request.';
    if (/reject/i.test(activity)) return 'Rejected a restock request.';
    if (/submit/i.test(activity)) return 'Submitted a restock request.';
    return 'Updated a restock request.';
  }

  if (/stock count/i.test(activity)) {
    if (/approv/i.test(activity)) return 'Approved a stock count.';
    if (/reject/i.test(activity)) return 'Rejected a stock count.';
    return 'Updated a stock count.';
  }

  if (/transfer/i.test(activity) && /inventory|stock|branch/i.test(String(row.module || '') + activity)) {
    return `${activity.replace(/\s+/g, ' ').trim()}.`;
  }

  // Generic fallback: readable activity + optional customer / receipt / amount.
  const label = activity
    ? activity.charAt(0).toUpperCase() + activity.slice(1)
    : 'Recorded a branch activity';
  const extras = [
    customer ? `for ${customer}` : null,
    amount || null,
    receipt ? `receipt ${receipt}` : null,
    reportId ? `report ${reportId}` : null,
  ].filter(Boolean);
  if (!extras.length) {
    const cleaned = scrubTechnicalText(notes);
    if (cleaned && cleaned.length <= 140 && !TECHNICAL_REF.test(cleaned)) {
      return /[.!?]$/.test(cleaned) ? cleaned : `${cleaned}.`;
    }
    return /[.!?]$/.test(label) ? label : `${label}.`;
  }
  return `${label} ${extras.join(', ')}.`.replace(/\s+\./, '.');
}

export function friendlyReference(row = {}) {
  if (row.receipt_number) return String(row.receipt_number);
  const fromDesc = extractReceipt(row.description);
  if (fromDesc) return fromDesc;
  if (row.report_id != null) return `Report ${row.report_id}`;
  return null;
}

export function presentBranchActivityRow(row = {}) {
  const what = buildBranchActivitySentence(row);
  const reference = friendlyReference(row);
  return {
    audit_id: row.audit_id ?? row.log_id,
    log_id: row.log_id ?? row.audit_id,
    created_at: row.created_at,
    user_id: row.user_id,
    user_name: row.user_name || 'Staff',
    role_name: row.role_name || null,
    category: normalizeBranchActivityCategory(row.module),
    module: row.module || null,
    activity: row.activity || row.action || null,
    activity_label: row.activity_label || null,
    what_happened: what,
    friendly_reference: reference,
    customer_id: row.customer_id != null ? Number(row.customer_id) : null,
    customer_name: customerLabel(row),
    receipt_number: row.receipt_number || extractReceipt(row.description) || null,
    report_id: row.report_id != null ? Number(row.report_id) : null,
    amount: row.amount != null && Number.isFinite(Number(row.amount)) ? Number(row.amount) : null,
    payment_method: row.payment_method || null,
    notes: scrubTechnicalText(row.description || row.status_details || '') || null,
    status: row.status || null,
    branch_id: row.branch_id ?? null,
    branch_name: row.branch_name || null,
    // Kept for deep-link helpers only — BM UI must not render this raw.
    affected_record: row.affected_record || null,
  };
}

/**
 * Batch-enrich audit rows with customer / receipt / amount from related tables.
 */
export async function enrichBranchActivityRows(pool, rows) {
  if (!Array.isArray(rows) || !rows.length) return [];

  const paymentIds = new Set();
  const customerIds = new Set();
  const farIds = new Set();
  const invoiceIds = new Set();
  const creditIds = new Set();

  for (const row of rows) {
    const parsed = parseAffectedRecord(row.affected_record);
    if (!parsed) continue;
    if (parsed.kind === 'collection_payment' || parsed.kind === 'payment') paymentIds.add(parsed.id);
    else if (parsed.kind === 'customer') customerIds.add(parsed.id);
    else if (parsed.kind === 'field_report' || parsed.kind === 'field_activity_reports') farIds.add(parsed.id);
    else if (parsed.kind === 'invoice' || parsed.kind === 'sales_invoices') invoiceIds.add(parsed.id);
    else if (parsed.kind === 'credit_investigation') creditIds.add(parsed.id);
  }

  const paymentsById = new Map();
  const customersById = new Map();
  const farsById = new Map();
  const invoicesById = new Map();
  const creditsById = new Map();

  if (paymentIds.size) {
    const result = await pool.query(
      `SELECT cp.collectionpayment_id,
              cp.receipt_number,
              cp.amount,
              pm.method_name AS payment_method,
              cp.customer_id,
              TRIM(CONCAT_WS(' ', c.first_name, c.middle_name, c.last_name)) AS customer_name
       FROM collection_payment cp
       LEFT JOIN customers c ON c.customer_id = cp.customer_id
       LEFT JOIN payment_methods pm ON pm.payment_method_id = cp.payment_method_id
       WHERE cp.collectionpayment_id = ANY($1::int[])`,
      [[...paymentIds]]
    );
    for (const row of result.rows) {
      paymentsById.set(Number(row.collectionpayment_id), row);
      if (row.customer_id) customersById.set(Number(row.customer_id), {
        customer_id: row.customer_id,
        customer_name: row.customer_name,
      });
    }
  }

  if (farIds.size) {
    const result = await pool.query(
      `SELECT far.report_id,
              far.customer_id,
              far.activity_type,
              TRIM(CONCAT_WS(' ', c.first_name, c.middle_name, c.last_name)) AS customer_name
       FROM field_activity_reports far
       LEFT JOIN customers c ON c.customer_id = far.customer_id
       WHERE far.report_id = ANY($1::int[])`,
      [[...farIds]]
    );
    for (const row of result.rows) {
      farsById.set(Number(row.report_id), row);
    }
  }

  if (customerIds.size) {
    const result = await pool.query(
      `SELECT customer_id,
              TRIM(CONCAT_WS(' ', first_name, middle_name, last_name)) AS customer_name
       FROM customers
       WHERE customer_id = ANY($1::int[])`,
      [[...customerIds]]
    );
    for (const row of result.rows) {
      customersById.set(Number(row.customer_id), row);
    }
  }

  if (invoiceIds.size) {
    const result = await pool.query(
      `SELECT si.sales_invoices_id,
              si.customer_id,
              TRIM(CONCAT_WS(' ', c.first_name, c.middle_name, c.last_name)) AS customer_name
       FROM sales_invoices si
       LEFT JOIN customers c ON c.customer_id = si.customer_id
       WHERE si.sales_invoices_id = ANY($1::int[])`,
      [[...invoiceIds]]
    );
    for (const row of result.rows) {
      invoicesById.set(Number(row.sales_invoices_id), row);
    }
  }

  if (creditIds.size) {
    const result = await pool.query(
      `SELECT ci.ci_id,
              ci.customer_id,
              TRIM(CONCAT_WS(' ', c.first_name, c.middle_name, c.last_name)) AS customer_name
       FROM credit_investigations ci
       LEFT JOIN customers c ON c.customer_id = ci.customer_id
       WHERE ci.ci_id = ANY($1::int[])`,
      [[...creditIds]]
    );
    for (const row of result.rows) {
      creditsById.set(Number(row.ci_id), row);
    }
  }

  return rows.map((row) => {
    const parsed = parseAffectedRecord(row.affected_record);
    const next = { ...row };
    if (!parsed) return next;

    if (parsed.kind === 'collection_payment' || parsed.kind === 'payment') {
      const pay = paymentsById.get(parsed.id);
      if (pay) {
        next.receipt_number = pay.receipt_number;
        next.amount = pay.amount != null ? Number(pay.amount) : null;
        next.payment_method = pay.payment_method;
        next.customer_id = pay.customer_id;
        next.customer_name = pay.customer_name;
      }
    } else if (parsed.kind === 'field_report' || parsed.kind === 'field_activity_reports') {
      const far = farsById.get(parsed.id);
      if (far) {
        next.report_id = far.report_id;
        next.customer_id = far.customer_id;
        next.customer_name = far.customer_name;
      }
    } else if (parsed.kind === 'customer') {
      const cust = customersById.get(parsed.id);
      if (cust) {
        next.customer_id = cust.customer_id;
        next.customer_name = cust.customer_name;
      }
    } else if (parsed.kind === 'invoice' || parsed.kind === 'sales_invoices') {
      const inv = invoicesById.get(parsed.id);
      if (inv) {
        next.customer_id = inv.customer_id;
        next.customer_name = inv.customer_name;
      }
    } else if (parsed.kind === 'credit_investigation') {
      const ci = creditsById.get(parsed.id);
      if (ci) {
        next.customer_id = ci.customer_id;
        next.customer_name = ci.customer_name;
      }
    }
    return next;
  });
}
