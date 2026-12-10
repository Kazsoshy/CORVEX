import { useEffect, useState } from 'react';
import { fetchInvoiceById, fetchInvoiceItems } from '../../api/salesService';
import { EmptyState } from '../shared/EmptyState';
import { LoadingState } from '../shared/LoadingState';
import { InvoiceDetails, mapInvoiceDetails } from './InvoiceDetails';

/**
 * Full-page invoice view at /sales/invoices/:invoiceNumber.
 * Same receipt UI as the history modal.
 */
export function InvoiceDetailsPage({
  invoiceId,
  navigate,
  showToast,
  historyBasePath = '/sales/history',
  onBack,
  onClose,
}) {
  const handleBack = () => {
    if (typeof onBack === 'function') onBack();
    else if (typeof onClose === 'function') onClose();
    else if (typeof navigate === 'function') navigate(historyBasePath);
  };
  const backLabel = typeof onClose === 'function' && typeof onBack !== 'function'
    ? 'Close'
    : 'Back to History';

  const [mapped, setMapped] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [activeTab, setActiveTab] = useState('receipt');
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let active = true;
    async function load() {
      if (!invoiceId) {
        setError('No invoice id provided.');
        setLoading(false);
        return;
      }
      setLoading(true);
      setError(null);
      const [headerRes, itemsRes] = await Promise.all([
        fetchInvoiceById(invoiceId),
        fetchInvoiceItems(invoiceId),
      ]);
      if (!active) return;
      if (!headerRes.success || !headerRes.data) {
        setMapped(null);
        setError(headerRes.message || 'Failed to load invoice.');
        showToast?.('Failed to load invoice details', 'error');
        setLoading(false);
        return;
      }
      const items = itemsRes.success ? (itemsRes.data || []) : [];
      setMapped(mapInvoiceDetails(headerRes.data, items));
      if (!itemsRes.success) {
        setError(itemsRes.message || 'Invoice loaded, but line items failed.');
      }
      setLoading(false);
    }
    load();
    return () => {
      active = false;
    };
  }, [invoiceId, showToast, reloadKey]);

  if (loading && !mapped) return <LoadingState message="Loading invoice details..." />;
  if (error && !mapped) {
    return (
      <EmptyState
        title="Unable to load invoice"
        description={error}
        actionLabel="Retry"
        onAction={() => setReloadKey((key) => key + 1)}
      />
    );
  }

  return (
    <div className="page inv-details-page">
      <section className="panel content-panel inv-details-page__shell">
        <div className="inv-details-page__toolbar">
          <div>
            <h3 className="inv-details-page__title">Invoice</h3>
            <p className="inv-details-page__number">{mapped?.number || invoiceId}</p>
          </div>
          <button className="button ghost" type="button" onClick={handleBack}>
            {backLabel}
          </button>
        </div>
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
        />
      </section>
    </div>
  );
}
