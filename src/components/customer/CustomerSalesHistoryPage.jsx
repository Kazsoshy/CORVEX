import { useEffect, useMemo, useState } from 'react';
import { fetchCustomerPortalInvoices } from '../../api/customerPortalService.js';
import { formatCurrency, formatDisplayDate } from '../../utils/formatters.js';
import { invoicePaymentProgress } from '../../utils/customerDetailModel.js';
import { EmptyState } from '../shared/EmptyState';
import { LoadingState } from '../shared/LoadingState';
import { StatusBadge } from '../StatusBadge';
import { RowActionMenu } from '../shared/RowActionMenu';
import { InvoiceTermsModal } from '../shared/customerDetail/InvoiceTermsModal.jsx';
import { usePagination } from '../../hooks/usePagination';
import { Pagination } from '../shared/Pagination';

function flattenPurchases(invoices) {
  const rows = [];
  for (const invoice of invoices || []) {
    const items = Array.isArray(invoice.items) ? invoice.items : [];
    const progress = invoicePaymentProgress(invoice);
    if (!items.length) {
      rows.push({
        key: `${invoice.sales_invoices_id}-empty`,
        invoice,
        productName: '—',
        imageUrl: null,
        quantity: null,
        purchaseDate: invoice.invoices_date,
        unitPrice: null,
        lineTotal: Number(invoice.final_obligation ?? invoice.total_amount) || 0,
        invoiceNumber: invoice.invoice_number,
        progressLabel: progress.label,
      });
      continue;
    }
    for (const [index, item] of items.entries()) {
      rows.push({
        key: `${invoice.sales_invoices_id}-${item.product_id || index}`,
        invoice,
        productName: item.product_name || item.name || 'Product',
        imageUrl: item.image_url || null,
        quantity: Number(item.quantity) || 0,
        purchaseDate: invoice.invoices_date,
        unitPrice: Number(item.unit_price) || 0,
        lineTotal: Number(item.line_total)
          || ((Number(item.unit_price) || 0) * (Number(item.quantity) || 0)),
        invoiceNumber: invoice.invoice_number,
        progressLabel: progress.label,
      });
    }
  }
  return rows;
}

export function CustomerSalesHistoryPage() {
  const [invoices, setInvoices] = useState([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [sortBy, setSortBy] = useState('date-desc');
  const [selectedSale, setSelectedSale] = useState(null);

  useEffect(() => {
    async function load() {
      setLoading(true);
      const res = await fetchCustomerPortalInvoices();
      if (res.success) setInvoices(res.data || []);
      setLoading(false);
    }
    load();
  }, []);

  const purchaseRows = useMemo(() => flattenPurchases(invoices), [invoices]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    let rows = purchaseRows.filter((row) => {
      const date = String(row.purchaseDate || '').slice(0, 10);
      if (dateFrom && date && date < dateFrom) return false;
      if (dateTo && date && date > dateTo) return false;
      if (!q) return true;
      const hay = [
        row.productName,
        row.invoiceNumber,
        row.progressLabel,
        formatDisplayDate(row.purchaseDate),
      ].map((v) => String(v || '').toLowerCase()).join(' ');
      return hay.includes(q);
    });

    rows = [...rows].sort((a, b) => {
      if (sortBy === 'amount-desc') return (b.lineTotal || 0) - (a.lineTotal || 0);
      if (sortBy === 'amount-asc') return (a.lineTotal || 0) - (b.lineTotal || 0);
      if (sortBy === 'name-asc') {
        return String(a.productName || '').localeCompare(String(b.productName || ''));
      }
      const da = String(a.purchaseDate || '');
      const db = String(b.purchaseDate || '');
      return sortBy === 'date-asc' ? da.localeCompare(db) : db.localeCompare(da);
    });
    return rows;
  }, [purchaseRows, search, dateFrom, dateTo, sortBy]);

  const pagination = usePagination(filtered);

  if (loading) return <LoadingState message="Loading sales history…" />;

  return (
    <div className="page customer-page">
      <section className="panel content-panel relative overflow-hidden">
        <div className="list-section-header">
          <p className="list-section-subtitle">
            Purchases recorded on your account from confirmed sales transactions.
          </p>
        </div>

        <div className="list-section-toolbar suppliers-toolbar">
          <div className="list-section-controls">
            <input
              className="filter-input search"
              type="search"
              placeholder="Search product or invoice…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              aria-label="Search sales history"
            />
            <input
              className="filter-input"
              type="date"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              aria-label="From purchase date"
              title="From date"
            />
            <input
              className="filter-input"
              type="date"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              aria-label="To purchase date"
              title="To date"
            />
            <select
              className="filter-select"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value)}
              aria-label="Sort sales history"
            >
              <option value="date-desc">Newest first</option>
              <option value="date-asc">Oldest first</option>
              <option value="amount-desc">Amount high to low</option>
              <option value="amount-asc">Amount low to high</option>
              <option value="name-asc">Product A–Z</option>
            </select>
          </div>
        </div>

        {!filtered.length ? (
          <EmptyState
            title="No purchases yet"
            description="Sales recorded by your sales agent will appear here."
          />
        ) : (
          <>
            <div className="corvex-table-wrapper">
              <table className="corvex-table">
                <thead>
                  <tr>
                    <th>Product</th>
                    <th>Qty</th>
                    <th>Purchase date</th>
                    <th>Unit price</th>
                    <th>Total</th>
                    <th>Invoice</th>
                    <th>Status</th>
                    <th className="table-actions" aria-label="Actions" />
                  </tr>
                </thead>
                <tbody>
                  {pagination.paginatedData.map((row) => (
                    <tr key={row.key}>
                      <td>
                        <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                          {row.imageUrl ? (
                            <img
                              src={row.imageUrl}
                              alt=""
                              width={40}
                              height={40}
                              style={{
                                width: 40,
                                height: 40,
                                objectFit: 'cover',
                                borderRadius: 6,
                                border: '1px solid var(--border)',
                                background: 'var(--surface-2)',
                              }}
                            />
                          ) : (
                            <div
                              aria-hidden="true"
                              style={{
                                width: 40,
                                height: 40,
                                borderRadius: 6,
                                border: '1px solid var(--border)',
                                background: 'var(--surface-2)',
                              }}
                            />
                          )}
                          <strong>{row.productName}</strong>
                        </div>
                      </td>
                      <td>{row.quantity == null ? '—' : row.quantity}</td>
                      <td>{row.purchaseDate ? formatDisplayDate(row.purchaseDate) : '—'}</td>
                      <td>{row.unitPrice == null ? '—' : formatCurrency(row.unitPrice)}</td>
                      <td>{formatCurrency(row.lineTotal)}</td>
                      <td><span className="mono-cell">{row.invoiceNumber || '—'}</span></td>
                      <td><StatusBadge status={row.progressLabel} /></td>
                      <td className="table-actions" onClick={(e) => e.stopPropagation()}>
                        <RowActionMenu
                          label={`Actions for ${row.invoiceNumber || 'purchase'}`}
                          items={[
                            {
                              key: 'view',
                              label: 'View details',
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
