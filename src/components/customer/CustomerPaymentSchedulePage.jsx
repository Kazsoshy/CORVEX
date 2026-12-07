import { useEffect, useMemo, useState } from 'react';
import { fetchCustomerPortalInvoices, fetchCustomerPortalMe } from '../../api/customerPortalService.js';
import { formatCurrency, formatDisplayDate } from '../../utils/formatters.js';
import {
  customerDeadlineDate,
  customerDaysOverdue,
  invoicePaymentProgress,
  overdueTone,
} from '../../utils/customerDetailModel.js';
import { paymentStanding } from '../../utils/customerStanding.js';
import { EmptyState } from '../shared/EmptyState';
import { LoadingState } from '../shared/LoadingState';
import { StatusBadge } from '../StatusBadge';
import { DetailRowsTable } from '../shared/DetailRowsTable';
import { RowActionMenu } from '../shared/RowActionMenu';
import { InvoiceTermsModal, isInstallmentSale } from '../shared/customerDetail/InvoiceTermsModal.jsx';
import { usePagination } from '../../hooks/usePagination';
import { Pagination } from '../shared/Pagination';

function installmentRowStatus(row) {
  const scheduled = Number(row.scheduled_amount ?? row.amount) || 0;
  const paid = Number(row.paid_amount) || 0;
  const raw = String(row.status || '').trim();
  if (raw) {
    const lower = raw.toLowerCase();
    if (lower === 'paid') return 'Paid';
    if (lower === 'partial' || lower === 'overdue') return raw;
  }
  if (paid <= 0) return 'Scheduled';
  if (paid + 0.009 >= scheduled) return 'Paid';
  return 'Partial';
}

function flattenSchedule(invoices) {
  const rows = [];
  for (const invoice of invoices || []) {
    if (!isInstallmentSale(invoice)) continue;
    const schedule = Array.isArray(invoice.installment_schedule) ? invoice.installment_schedule : [];
    const progress = invoicePaymentProgress(invoice);
    for (const installment of schedule) {
      const scheduled = Number(installment.scheduled_amount ?? installment.amount) || 0;
      const paid = Number(installment.paid_amount) || 0;
      const remaining = Math.max(0, Number(installment.remaining_amount ?? (scheduled - paid)));
      rows.push({
        key: `${invoice.sales_invoices_id}-${installment.installment_number}`,
        invoice,
        invoiceNumber: invoice.invoice_number,
        installmentNumber: installment.installment_number,
        dueDate: installment.due_date || installment.dueDate || null,
        monthlyAmount: scheduled || Number(invoice.monthly_amount) || 0,
        outstandingBalance: Number(invoice.balance) || 0,
        amountPaid: paid,
        remainingBalance: remaining,
        status: installmentRowStatus(installment),
        progressLabel: progress.label,
        earlySettled: Boolean(invoice.early_settled),
      });
    }
  }
  return rows.sort((a, b) => String(a.dueDate || '').localeCompare(String(b.dueDate || '')));
}

export function CustomerPaymentSchedulePage() {
  const [account, setAccount] = useState(null);
  const [invoices, setInvoices] = useState([]);
  const [loading, setLoading] = useState(true);
  const [selectedSale, setSelectedSale] = useState(null);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('All');

  useEffect(() => {
    async function load() {
      setLoading(true);
      const [meRes, invoiceRes] = await Promise.all([
        fetchCustomerPortalMe(),
        fetchCustomerPortalInvoices(),
      ]);
      if (meRes.success) setAccount(meRes.data);
      if (invoiceRes.success) setInvoices(invoiceRes.data || []);
      setLoading(false);
    }
    load();
  }, []);

  const scheduleRows = useMemo(() => flattenSchedule(invoices), [invoices]);
  const statusOptions = useMemo(() => {
    const set = new Set(scheduleRows.map((row) => row.status).filter(Boolean));
    return ['All', ...set];
  }, [scheduleRows]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return scheduleRows.filter((row) => {
      if (statusFilter !== 'All' && row.status !== statusFilter) return false;
      if (!q) return true;
      const hay = [
        row.invoiceNumber,
        row.status,
        row.installmentNumber,
        formatDisplayDate(row.dueDate),
      ].map((v) => String(v || '').toLowerCase()).join(' ');
      return hay.includes(q);
    });
  }, [scheduleRows, search, statusFilter]);

  const pagination = usePagination(filtered);
  const deadline = customerDeadlineDate(account);
  const standing = paymentStanding(account);
  const days = customerDaysOverdue(account);
  const tone = overdueTone(days);
  const monthlyAmount = Number(account?.monthly_amount || 0);
  const outstanding = Number(account?.outstanding_balance || 0);

  if (loading) return <LoadingState message="Loading payment schedule…" />;

  return (
    <div className="page customer-page">
      <section className="panel content-panel relative overflow-hidden">
        <div className="list-section-header">
          <p className="list-section-subtitle">
            Installment amounts and due dates from your sales agreement. Early settlement is arranged with your collector.
          </p>
        </div>
        <DetailRowsTable
          rows={[
            {
              label: 'Monthly payment',
              value: monthlyAmount > 0 ? <strong>{formatCurrency(monthlyAmount)}</strong> : '—',
            },
            {
              label: 'Next / current deadline',
              value: deadline ? <strong>{formatDisplayDate(deadline)}</strong> : '—',
            },
            {
              label: 'Outstanding balance',
              value: <strong>{formatCurrency(outstanding)}</strong>,
            },
            {
              label: 'Payment status',
              value: (
                <span style={{ display: 'inline-flex', gap: 8, alignItems: 'center' }}>
                  <StatusBadge status={account?.payment_status || standing} />
                  {days > 0 ? <span style={{ color: tone.color, fontWeight: 600 }}>{tone.label}</span> : null}
                </span>
              ),
            },
          ]}
        />
      </section>

      <section className="panel content-panel relative overflow-hidden">
        <div className="list-section-toolbar suppliers-toolbar">
          <div className="list-section-controls">
            <input
              className="filter-input search"
              type="search"
              placeholder="Search invoice or installment…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              aria-label="Search payment schedule"
            />
            <select
              className="filter-select"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              aria-label="Filter by installment status"
            >
              {statusOptions.map((status) => (
                <option key={status} value={status}>
                  {status === 'All' ? 'All statuses' : status}
                </option>
              ))}
            </select>
          </div>
        </div>

        {!filtered.length ? (
          <EmptyState
            title="No installment schedule"
            description="Installment schedules appear after credit sales are recorded by your sales agent."
          />
        ) : (
          <>
            <div className="corvex-table-wrapper">
              <table className="corvex-table">
                <thead>
                  <tr>
                    <th>Invoice</th>
                    <th>#</th>
                    <th>Due date</th>
                    <th>Monthly amount</th>
                    <th>Paid</th>
                    <th>Remaining</th>
                    <th>Invoice balance</th>
                    <th>Status</th>
                    <th className="table-actions" aria-label="Actions" />
                  </tr>
                </thead>
                <tbody>
                  {pagination.paginatedData.map((row) => (
                    <tr key={row.key}>
                      <td>
                        <strong>{row.invoiceNumber || '—'}</strong>
                        {row.earlySettled ? (
                          <div className="muted" style={{ fontSize: '0.75rem' }}>Early settled</div>
                        ) : null}
                      </td>
                      <td>{row.installmentNumber}</td>
                      <td>{row.dueDate ? formatDisplayDate(row.dueDate) : '—'}</td>
                      <td>{formatCurrency(row.monthlyAmount)}</td>
                      <td>{formatCurrency(row.amountPaid)}</td>
                      <td>{formatCurrency(row.remainingBalance)}</td>
                      <td>{formatCurrency(row.outstandingBalance)}</td>
                      <td><StatusBadge status={row.status} /></td>
                      <td className="table-actions" onClick={(e) => e.stopPropagation()}>
                        <RowActionMenu
                          label={`Actions for ${row.invoiceNumber || 'invoice'} installment ${row.installmentNumber}`}
                          items={[
                            {
                              key: 'view',
                              label: 'View terms',
                              onSelect: () => setSelectedSale(row.invoice),
                            },
                          ]}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pagination {...pagination} />
          </>
        )}
      </section>

      <InvoiceTermsModal
        open={Boolean(selectedSale)}
        sale={selectedSale}
        onClose={() => setSelectedSale(null)}
      />
    </div>
  );
}
