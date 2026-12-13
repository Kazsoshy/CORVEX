import { useEffect, useMemo, useState } from 'react';
import {
  fetchCustomerPortalMe,
  fetchCustomerPortalProducts,
  fetchCustomerPurchaseRequests,
  fetchCustomerSalesAgents,
  submitCustomerPurchaseRequest,
} from '../../api/customerPortalService.js';
import { formatCurrency, formatDisplayDateTime } from '../../utils/formatters.js';
import { EmptyState } from '../shared/EmptyState';
import { LoadingState } from '../shared/LoadingState';
import { StatusBadge } from '../StatusBadge';
import { DetailRowsTable } from '../shared/DetailRowsTable';

const STATUS_HINT = {
  Pending: 'Received — waiting for your sales agent to open it.',
  'In Review': 'Your sales agent is reviewing this request.',
  Confirmed: 'Assigned / accepted by your sales agent.',
  Rejected: 'Declined by your sales agent.',
  Cancelled: 'Cancelled.',
};

export function CustomerPurchaseRequestsPage({ showToast }) {
  const [requests, setRequests] = useState([]);
  const [agents, setAgents] = useState([]);
  const [products, setProducts] = useState([]);
  const [account, setAccount] = useState(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [mode, setMode] = useState('assistance');
  const [selectedAgentId, setSelectedAgentId] = useState('');
  const [notes, setNotes] = useState('');
  const [productId, setProductId] = useState('');
  const [quantity, setQuantity] = useState('1');
  const [selected, setSelected] = useState(null);

  const reload = async () => {
    setLoading(true);
    const [reqRes, agentRes, productRes, meRes] = await Promise.all([
      fetchCustomerPurchaseRequests(),
      fetchCustomerSalesAgents(),
      fetchCustomerPortalProducts(),
      fetchCustomerPortalMe(),
    ]);
    setRequests(reqRes.success ? (reqRes.data || []) : []);
    const agentRows = agentRes.success ? (agentRes.data || []) : [];
    setAgents(agentRows);
    setProducts(productRes.success ? (productRes.data || []) : []);
    if (meRes.success) setAccount(meRes.data);
    const assigned = agentRes.assigned_sales_agent_id
      || meRes.data?.assigned_sales_agent_id
      || agentRows.find((row) => row.is_assigned)?.sales_agent_id
      || agentRows[0]?.sales_agent_id
      || '';
    setSelectedAgentId(assigned ? String(assigned) : '');
    setLoading(false);
  };

  useEffect(() => {
    reload();
  }, []);

  const assignedLabel = useMemo(() => {
    if (account?.assigned_sales_agent_name) return account.assigned_sales_agent_name;
    const match = agents.find((row) => Number(row.sales_agent_id) === Number(selectedAgentId));
    return match?.sales_agent_name || 'No sales agent assigned yet';
  }, [account, agents, selectedAgentId]);

  const submit = async (event) => {
    event.preventDefault();
    setSubmitting(true);
    const payload = {
      request_type: mode,
      sales_agent_id: selectedAgentId ? Number(selectedAgentId) : undefined,
      notes: notes.trim(),
      items: mode === 'purchase' && productId
        ? [{ product_id: Number(productId), quantity: Number(quantity) || 1 }]
        : [],
    };
    const result = await submitCustomerPurchaseRequest(payload);
    setSubmitting(false);
    if (result.success) {
      showToast?.(result.message || 'Request submitted.', 'success');
      setNotes('');
      setProductId('');
      setQuantity('1');
      await reload();
    } else {
      showToast?.(result.message || 'Could not submit request.', 'error');
    }
  };

  if (loading) return <LoadingState message="Loading referrals…" />;

  return (
    <div className="page customer-page">
      <section className="panel content-panel">
        <div className="list-section-header">
          <div>
            <h3>Request Sales Agent Help</h3>
            <p className="list-section-subtitle">
              Refer a need to your sales agent or ask for assistance. Status updates appear below after they receive it.
            </p>
          </div>
        </div>

        <form className="form-grid" onSubmit={submit}>
          <label>
            Request type
            <select className="filter-select" value={mode} onChange={(e) => setMode(e.target.value)}>
              <option value="assistance">Assistance / referral</option>
              <option value="purchase">Purchase request</option>
            </select>
          </label>
          <label>
            Sales agent
            <select
              className="filter-select"
              value={selectedAgentId}
              onChange={(e) => setSelectedAgentId(e.target.value)}
              required
            >
              {!agents.length ? <option value="">No agents available</option> : null}
              {agents.map((agent) => (
                <option key={agent.sales_agent_id} value={agent.sales_agent_id}>
                  {agent.sales_agent_name}
                  {agent.is_assigned ? ' (Assigned)' : ''}
                </option>
              ))}
            </select>
          </label>
          {mode === 'purchase' ? (
            <>
              <label>
                Product
                <select
                  className="filter-select"
                  value={productId}
                  onChange={(e) => setProductId(e.target.value)}
                  required
                >
                  <option value="">Select a product</option>
                  {products.map((product) => (
                    <option key={product.product_id} value={product.product_id}>
                      {product.product_name} · {formatCurrency(product.unit_price)}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Quantity
                <input
                  className="filter-input"
                  type="number"
                  min="1"
                  step="1"
                  value={quantity}
                  onChange={(e) => setQuantity(e.target.value)}
                  required
                />
              </label>
            </>
          ) : null}
          <label style={{ gridColumn: '1 / -1' }}>
            {mode === 'assistance' ? 'What do you need help with?' : 'Notes for your sales agent'}
            <textarea
              className="filter-input"
              rows={4}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder={mode === 'assistance'
                ? 'Example: Please visit me about renewal terms this week.'
                : 'Optional notes about timing or delivery.'}
              required={mode === 'assistance'}
            />
          </label>
          <div className="flex justify-between items-center gap-3 flex-wrap" style={{ gridColumn: '1 / -1' }}>
            <p className="muted" style={{ margin: 0 }}>
              Default agent: <strong>{assignedLabel}</strong>
            </p>
            <button className="button" type="submit" disabled={submitting || !agents.length}>
              {submitting ? 'Submitting…' : 'Submit request'}
            </button>
          </div>
        </form>
      </section>

      <section className="panel content-panel">
        <div className="list-section-header">
          <h3>Referral status</h3>
        </div>
        {!requests.length ? (
          <EmptyState
            title="No referrals yet"
            description="Submitted assistance and purchase requests will show here with their review status."
          />
        ) : (
          <div className="corvex-table-wrapper">
            <table className="corvex-table">
              <thead>
                <tr>
                  <th>Submitted</th>
                  <th>Type</th>
                  <th>Sales Agent</th>
                  <th>Status</th>
                  <th>Summary</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {requests.map((row) => (
                  <tr key={row.request_id}>
                    <td>{formatDisplayDateTime(row.created_at)}</td>
                    <td>{row.request_type === 'assistance' ? 'Assistance' : 'Purchase'}</td>
                    <td>{row.sales_agent_name || '—'}</td>
                    <td><StatusBadge status={row.status} /></td>
                    <td>
                      <span className="cp-clip" title={row.display_notes || row.notes || ''}>
                        {row.display_notes || row.notes || (row.items?.length
                          ? `${row.items.length} item${row.items.length === 1 ? '' : 's'}`
                          : '—')}
                      </span>
                    </td>
                    <td className="table-actions">
                      <button className="button secondary" type="button" onClick={() => setSelected(row)}>
                        Details
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {selected ? (
        <div
          className="modal-overlay"
          role="dialog"
          aria-modal="true"
          aria-labelledby="customer-referral-detail-title"
          onClick={() => setSelected(null)}
        >
          <div className="modal-content" style={{ maxWidth: 560 }} onClick={(e) => e.stopPropagation()}>
            <div className="flex justify-between items-start gap-3 mb-4">
              <div>
                <h3 id="customer-referral-detail-title" style={{ margin: 0 }}>
                  Request #{selected.request_id}
                </h3>
                <p className="muted" style={{ margin: '4px 0 0' }}>
                  {STATUS_HINT[selected.status] || 'Status on file with your sales agent.'}
                </p>
              </div>
              <StatusBadge status={selected.status} />
            </div>
            <DetailRowsTable rows={[
              { label: 'Type', value: selected.request_type === 'assistance' ? 'Assistance / referral' : 'Purchase request' },
              { label: 'Sales agent', value: selected.sales_agent_name || '—' },
              { label: 'Submitted', value: formatDisplayDateTime(selected.created_at) },
              { label: 'Reviewed', value: selected.reviewed_at ? formatDisplayDateTime(selected.reviewed_at) : 'Not yet' },
              { label: 'Notes', value: selected.display_notes || selected.notes || '—' },
              { label: 'Agent reply', value: selected.agent_reply || '—' },
              ...(selected.items?.length
                ? [{
                  label: 'Items',
                  value: selected.items.map((item) => `${item.product_name} × ${item.quantity}`).join(', '),
                }]
                : []),
            ]} />
            <div className="modal-actions">
              <button className="button" type="button" onClick={() => setSelected(null)}>Close</button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
