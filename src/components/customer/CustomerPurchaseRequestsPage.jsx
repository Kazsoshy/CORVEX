import { useEffect, useMemo, useState } from 'react';
import {
  fetchCustomerPortalMe,
  fetchCustomerPortalProducts,
  fetchCustomerPurchaseRequests,
  fetchCustomerSalesAgents,
  submitCustomerPurchaseRequest,
} from '../../api/customerPortalService.js';
import { formatCurrency, formatDisplayDate, formatDisplayDateTime, formatPhone } from '../../utils/formatters.js';
import { EmptyState } from '../shared/EmptyState';
import { LoadingState } from '../shared/LoadingState';
import { StatusBadge } from '../StatusBadge';
import { DetailRowsTable } from '../shared/DetailRowsTable';
import { Modal } from '../shared/Modal';

const STATUS_HINT = {
  Pending: 'Received. Waiting for the sales agent to open it.',
  'In Review': 'The sales agent is reviewing this request.',
  Confirmed: 'Accepted by the sales agent.',
  Rejected: 'Declined by the sales agent.',
  Cancelled: 'Cancelled.',
};

function requestTypeLabel(type) {
  if (type === 'referral') return 'Referral';
  if (type === 'assistance') return 'Assistance';
  return 'Purchase';
}

function requestSummary(row) {
  if (row.request_type === 'referral') {
    return row.referred_full_name || 'Referred customer';
  }
  return row.display_notes || row.notes || (row.items?.length
    ? `${row.items.length} item${row.items.length === 1 ? '' : 's'}`
    : '-');
}

export function CustomerPurchaseRequestsPage({ showToast }) {
  const [requests, setRequests] = useState([]);
  const [agents, setAgents] = useState([]);
  const [products, setProducts] = useState([]);
  const [account, setAccount] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [mode, setMode] = useState(() => (
    new URLSearchParams(window.location.search).get('view') === 'help' ? 'assistance' : 'referral'
  ));
  const [selectedAgentId, setSelectedAgentId] = useState('');
  const [notes, setNotes] = useState('');
  const [productId, setProductId] = useState('');
  const [quantity, setQuantity] = useState('1');
  const [referredName, setReferredName] = useState('');
  const [referredPhone, setReferredPhone] = useState('');
  const [referredAddress, setReferredAddress] = useState('');
  const [selected, setSelected] = useState(null);

  const reload = async () => {
    setLoading(true);
    setLoadError('');
    const [reqRes, agentRes, productRes, meRes] = await Promise.all([
      fetchCustomerPurchaseRequests(),
      fetchCustomerSalesAgents(),
      fetchCustomerPortalProducts(),
      fetchCustomerPortalMe(),
    ]);
    if (!reqRes.success) {
      setLoadError(reqRes.message || 'Could not load referrals.');
      setRequests([]);
    } else {
      setRequests(reqRes.data || []);
    }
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
      ...(mode === 'referral'
        ? {
          referred_full_name: referredName.trim(),
          referred_phone: referredPhone.trim(),
          referred_address: referredAddress.trim(),
        }
        : {}),
    };
    const result = await submitCustomerPurchaseRequest(payload);
    setSubmitting(false);
    if (result.success) {
      showToast?.(result.message || 'Request submitted.', 'success');
      setNotes('');
      setProductId('');
      setQuantity('1');
      setReferredName('');
      setReferredPhone('');
      setReferredAddress('');
      await reload();
    } else {
      showToast?.(result.message || 'Could not submit request.', 'error');
    }
  };

  const isReferralView = mode === 'referral';
  const visibleRequests = requests.filter((row) => (row.request_type === 'referral') === isReferralView);
  const switchView = (next) => {
    setMode(next);
    setNotes('');
  };

  if (loading) return <LoadingState message="Loading referrals…" />;

  if (loadError) {
    return (
      <EmptyState
        title="Referrals unavailable"
        description={loadError}
        actionLabel="Try again"
        onAction={reload}
      />
    );
  }

  return (
    <div className="page customer-page">
      <div className="segmented-control" role="tablist" aria-label="Referral and requests">
        <button type="button" role="tab" aria-selected={isReferralView} className={isReferralView ? 'segment active' : 'segment'} onClick={() => switchView('referral')}>
          Referrals
        </button>
        <button type="button" role="tab" aria-selected={!isReferralView} className={!isReferralView ? 'segment active' : 'segment'} onClick={() => switchView('purchase')}>
          Purchase and help requests
        </button>
      </div>
      <section className="panel content-panel">
        <div className="list-section-header">
          <div>
            <h3>{isReferralView ? 'Refer a customer' : 'Request for your account'}</h3>
            <p className="list-section-subtitle">
              {isReferralView
                ? 'Refer a prospective customer to the sales agent you choose.'
                : 'Request a purchase or ask for help on your own account.'}
            </p>
          </div>
        </div>

        <form className="form-grid" onSubmit={submit}>
          {isReferralView ? null : (
            <label>
              Request type
              <select className="filter-select" value={mode} onChange={(e) => setMode(e.target.value)}>
                <option value="purchase">Purchase request</option>
                <option value="assistance">Ask for help</option>
              </select>
            </label>
          )}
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
          {mode === 'referral' ? (
            <>
              <label>
                Prospect name
                <input
                  className="filter-input"
                  value={referredName}
                  onChange={(e) => setReferredName(e.target.value)}
                  placeholder="First and last name"
                  autoComplete="name"
                  required
                />
              </label>
              <label>
                Contact number
                <input
                  className="filter-input"
                  value={referredPhone}
                  onChange={(e) => setReferredPhone(e.target.value)}
                  placeholder="09XXXXXXXXX"
                  inputMode="tel"
                  autoComplete="tel"
                  required
                />
              </label>
              <label style={{ gridColumn: '1 / -1' }}>
                Address
                <input
                  className="filter-input"
                  value={referredAddress}
                  onChange={(e) => setReferredAddress(e.target.value)}
                  placeholder="Street, barangay, city"
                  autoComplete="street-address"
                  required
                />
              </label>
            </>
          ) : null}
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
            {mode === 'referral'
              ? 'Note for the sales agent'
              : mode === 'assistance'
                ? 'What do you need help with?'
                : 'Notes for your sales agent'}
            <textarea
              className="filter-input"
              rows={4}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder={mode === 'referral'
                ? 'Optional. Example: they asked about a dining set this week.'
                : mode === 'assistance'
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
              {submitting
                ? 'Submitting…'
                : mode === 'referral'
                  ? 'Submit referral'
                  : 'Submit request'}
            </button>
          </div>
        </form>
      </section>

      <section className="panel content-panel">
        <div className="list-section-header">
          <h3>{isReferralView ? 'Referral status' : 'Request status'}</h3>
        </div>
        {!visibleRequests.length ? (
          <EmptyState
            title={isReferralView ? 'No referrals yet' : 'No requests yet'}
            description={isReferralView
              ? 'People you refer appear here with their referral status.'
              : 'Your purchase and help requests appear here with their review status.'}
          />
        ) : (
          <div className="corvex-table-wrapper">
            <table className="corvex-table">
              <thead>
                <tr>
                  <th>{isReferralView ? 'Referral date' : 'Submitted'}</th>
                  {isReferralView ? null : <th>Type</th>}
                  <th>Sales Agent</th>
                  <th>Status</th>
                  <th>{isReferralView ? 'Prospect' : 'Summary'}</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {visibleRequests.map((row) => (
                  <tr key={row.request_id}>
                    <td>{formatDisplayDateTime(row.created_at)}</td>
                    {isReferralView ? null : <td>{requestTypeLabel(row.request_type)}</td>}
                    <td>{row.sales_agent_name || '-'}</td>
                    <td><StatusBadge status={row.referral_status || row.status} /></td>
                    <td>
                      <span className="cp-clip" title={requestSummary(row)}>
                        {requestSummary(row)}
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

      <Modal
        open={Boolean(selected)}
        onClose={() => setSelected(null)}
        title={selected ? `${selected.request_type === 'referral' ? 'Referral' : 'Request'} #${selected.request_id}` : 'Request'}
      >
        {selected ? (
          <>
            <p className="muted" style={{ marginTop: 0 }}>
              {selected.referral_status || STATUS_HINT[selected.status] || 'Status on file with the sales agent.'}
            </p>
            <DetailRowsTable rows={[
              ...(selected.request_type === 'referral' ? [] : [{ label: 'Type', value: requestTypeLabel(selected.request_type) }]),
              { label: 'Sales agent', value: selected.sales_agent_name || '-' },
              ...(selected.request_type === 'referral'
                ? [
                  { label: 'Referred customer', value: selected.referred_full_name || '-' },
                  { label: 'Contact', value: formatPhone(selected.referred_phone) },
                  { label: 'Address', value: selected.referred_address || '-' },
                  { label: 'Visit date', value: selected.visit_scheduled_date ? formatDisplayDate(selected.visit_scheduled_date) : 'Not scheduled' },
                ]
                : []),
              { label: 'Submitted', value: formatDisplayDateTime(selected.created_at) },
              { label: 'Reviewed', value: selected.reviewed_at ? formatDisplayDateTime(selected.reviewed_at) : 'Not yet' },
              { label: 'Notes', value: selected.display_notes || selected.notes || '-' },
              { label: 'Agent reply', value: selected.agent_reply || '-' },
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
          </>
        ) : null}
      </Modal>
    </div>
  );
}
