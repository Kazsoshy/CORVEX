import { useCallback, useEffect, useState } from 'react';
import { Modal } from '../shared/Modal';
import { EmptyState } from '../shared/EmptyState';
import { fetchInvoiceById, fetchInvoiceItems } from '../../api/salesService';
import { InvoiceDetails, InvoiceDetailTabs, mapInvoiceDetails } from './InvoiceDetails';

function InvoiceSkeleton() {
  return (
    <div className="inv-details-skeleton" aria-busy="true" aria-live="polite">
      <div className="inv-details-skeleton__tabs">
        <span /><span /><span />
      </div>
      <div className="inv-details-skeleton__paper">
        <span className="inv-details-skeleton__line inv-details-skeleton__line--lg" />
        <span className="inv-details-skeleton__line" />
        <span className="inv-details-skeleton__line inv-details-skeleton__line--sm" />
        <span className="inv-details-skeleton__block" />
        <span className="inv-details-skeleton__line" />
        <span className="inv-details-skeleton__line inv-details-skeleton__line--sm" />
      </div>
    </div>
  );
}

/**
 * Loads an invoice by number and shows the receipt-style InvoiceDetails inside Modal.
 */
export function InvoiceModal({
  invoiceNumber,
  initialRow = null,
  onClose,
  returnFocus = null,
}) {
  const [mapped, setMapped] = useState(() => (
    initialRow ? mapInvoiceDetails(initialRow, []) : null
  ));
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [activeTab, setActiveTab] = useState('receipt');
  const [reloadKey, setReloadKey] = useState(0);

  const load = useCallback(async () => {
    if (!invoiceNumber) {
      setError('No invoice number provided.');
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    const [headerRes, itemsRes] = await Promise.all([
      fetchInvoiceById(invoiceNumber),
      fetchInvoiceItems(invoiceNumber),
    ]);
    if (!headerRes.success || !headerRes.data) {
      setError(headerRes.message || 'Failed to load invoice.');
      setLoading(false);
      return;
    }
    const items = itemsRes.success ? (itemsRes.data || []) : [];
    setMapped(mapInvoiceDetails(headerRes.data, items));
    if (!itemsRes.success) {
      setError(itemsRes.message || 'Invoice loaded, but line items failed.');
    }
    setLoading(false);
  }, [invoiceNumber]);

  useEffect(() => {
    load();
  }, [load, reloadKey]);

  const open = Boolean(invoiceNumber);

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Invoice copy"
      returnFocus={returnFocus}
      className="cx-modal--invoice"
      stickyExtra={mapped ? (
        <InvoiceDetailTabs activeTab={activeTab} onTabChange={setActiveTab} />
      ) : null}
    >
      {loading && !mapped ? (
        <InvoiceSkeleton />
      ) : error && !mapped ? (
        <EmptyState
          title="Unable to load invoice"
          description={error}
          actionLabel="Retry"
          onAction={() => setReloadKey((key) => key + 1)}
        />
      ) : mapped ? (
        <>
          {loading ? <p className="inv-details__refresh muted">Updating…</p> : null}
          {error ? (
            <p className="inv-details__banner" role="status">
              {error}
              {' '}
              <button type="button" className="button ghost" onClick={() => setReloadKey((key) => key + 1)}>
                Retry
              </button>
            </p>
          ) : null}
          <InvoiceDetails
            invoice={mapped}
            activeTab={activeTab}
            onTabChange={setActiveTab}
            showTabs={false}
          />
        </>
      ) : null}
    </Modal>
  );
}

export default InvoiceModal;
