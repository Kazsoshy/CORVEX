import { useEffect, useMemo, useState } from 'react';
import {
  fetchSalesPurchaseRequestById,
  fetchSalesPurchaseRequests,
  scheduleSalesReferralVisit,
  updateSalesPurchaseRequestStatus,
} from '../../api/salesService';
import { manilaToday } from '../../utils/calculateSale.js';
import { formatCurrency, formatDisplayDateTime, formatPhone } from '../../utils/formatters.js';
import { EmptyState } from '../shared/EmptyState';
import { LoadingState } from '../shared/LoadingState';
import { StatusBadge } from '../StatusBadge';
import { DetailRowsTable } from '../shared/DetailRowsTable';
import { Modal } from '../shared/Modal';
import LeafletMap from '../common/LeafletMap';

const NEXT_ACTIONS = {
  Pending: ['In Review', 'Rejected', 'Cancelled'],
  'In Review': ['Confirmed', 'Rejected', 'Cancelled'],
  Confirmed: ['Cancelled'],
  Rejected: ['In Review'],
  Cancelled: [],
};

function requestTypeLabel(type) {
  if (type === 'referral') return 'Referral';
  if (type === 'assistance') return 'Assistance';
  return 'Purchase';
}

export function SalesPurchaseRequestsPage({ navigate, showToast }) {
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [statusFilter, setStatusFilter] = useState('Open');
  const [selected, setSelected] = useState(null);
  const [reply, setReply] = useState('');
  const [updating, setUpdating] = useState(false);
  const [visitDate, setVisitDate] = useState(manilaToday());
  const [scheduling, setScheduling] = useState(false);

  const reload = async () => {
    setLoading(true);
    setLoadError('');
    const result = await fetchSalesPurchaseRequests();
    if (!result.success) {
      setLoadError(result.message || 'Could not load customer referrals.');
      setRows([]);
    } else {
      setRows(result.data || []);
    }
    setLoading(false);
  };

  useEffect(() => {
    reload();
  }, []);

  const filtered = useMemo(() => {
    if (statusFilter === 'All') return rows;
    if (statusFilter === 'Open') {
      return rows.filter((row) => row.status === 'Pending' || row.status === 'In Review');
    }
    return rows.filter((row) => row.status === statusFilter);
  }, [rows, statusFilter]);

  const mapMarkers = useMemo(() => filtered
    .filter((row) => Number.isFinite(Number(row.latitude)) && Number.isFinite(Number(row.longitude))
      && !(Number(row.latitude) === 0 && Number(row.longitude) === 0))
    .map((row) => ({
      id: `pr-${row.request_id}`,
      position: [Number(row.latitude), Number(row.longitude)],
      label: String(row.visit_name || row.customer_name || 'C').slice(0, 1).toUpperCase(),
      color: row.status === 'Confirmed' ? '#153450' : '#b45309',
      popup: (
        <div>
          <strong>{row.visit_name || row.customer_name}</strong>
          <div>{requestTypeLabel(row.request_type)} · {row.status}</div>
        </div>
      ),
    })), [filtered]);

  const openDetail = async (requestId) => {
    const result = await fetchSalesPurchaseRequestById(requestId);
    if (result.success && result.data) {
      setSelected(result.data);
      setReply(result.data.agent_reply || '');
      setVisitDate(manilaToday());
    } else {
      showToast?.(result.message || 'Could not open request.', 'error');
    }
  };

  const moveStatus = async (nextStatus) => {
    if (!selected) return;
    setUpdating(true);
    const result = await updateSalesPurchaseRequestStatus(selected.request_id, nextStatus, {
      reply: reply.trim() || undefined,
    });
    setUpdating(false);
    if (result.success) {
      showToast?.(result.message || `Marked ${nextStatus}.`, 'success');
      const refreshed = await fetchSalesPurchaseRequestById(selected.request_id);
      setSelected(refreshed.success && refreshed.data
        ? refreshed.data
        : { ...selected, status: nextStatus, agent_reply: reply });
      await reload();
    } else {
      showToast?.(result.message || 'Could not update status.', 'error');
    }
  };

  const scheduleVisit = async () => {
    if (!selected?.request_id || !visitDate) return;
    setScheduling(true);
    const result = await scheduleSalesReferralVisit(selected.request_id, visitDate);
    setScheduling(false);
    if (result.success) {
      showToast?.(result.message || `Visit scheduled on ${visitDate}.`, 'success');
      setSelected(null);
      navigate('/sales/route-tracking');
    } else {
      showToast?.(result.message || 'Could not schedule visit.', 'error');
    }
  };

  if (loading) return <LoadingState message="Loading customer referrals…" />;

  if (loadError) {
    return (
      <EmptyState
        title="Customer referrals unavailable"
        description={loadError}
        actionLabel="Try again"
        onAction={reload}
      />
    );
  }

  return (
    <div className="page">
      <section className="panel content-panel">
        <div className="list-section-header">
          <div>
            <h3>Customer Referrals</h3>
            <p className="muted" style={{ marginTop: 4 }}>
              Referred customers and prospects to visit, plus purchase and help requests from assigned accounts.
            </p>
          </div>
          <select
            className="filter-select"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            aria-label="Filter by status"
          >
            <option value="Open">Open</option>
            <option value="All">All statuses</option>
            <option value="Pending">Pending</option>
            <option value="In Review">In Review</option>
            <option value="Confirmed">Confirmed</option>
            <option value="Rejected">Rejected</option>
            <option value="Cancelled">Cancelled</option>
          </select>
        </div>

        {mapMarkers.length ? (
          <div style={{ marginBottom: 16 }}>
            <LeafletMap
              center={mapMarkers[0].position}
              zoom={12}
              height={280}
              markers={mapMarkers}
              fitBounds={mapMarkers.map((m) => m.position)}
            />
          </div>
        ) : null}

        {!filtered.length ? (
          <EmptyState
            title="No referrals in this filter"
            description="When a customer refers a new person, or requests help or products, the visit target appears here."
          />
        ) : (
          <div className="corvex-table-wrapper">
            <table className="corvex-table">
              <thead>
                <tr>
                  <th>Person to visit</th>
                  <th>Referred by</th>
                  <th>Contact</th>
                  <th>Type</th>
                  <th>Submitted</th>
                  <th>Status</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((row) => (
                  <tr key={row.request_id}>
                    <td>
                      <strong>{row.visit_name || row.customer_name || '-'}</strong>
                      <div className="muted">
                        {row.request_type === 'referral'
                          ? (row.referred_customer_code || 'New prospect')
                          : (row.customer_code || '')}
                      </div>
                    </td>
                    <td>{row.request_type === 'referral' ? (row.referred_by_name || row.customer_name || '-') : '-'}</td>
                    <td>
                      <div>{formatPhone(row.visit_phone || row.contact_phone)}</div>
                      <div className="muted">{row.visit_address || row.address || '-'}</div>
                    </td>
                    <td>{requestTypeLabel(row.request_type)}</td>
                    <td>{formatDisplayDateTime(row.created_at)}</td>
                    <td><StatusBadge status={row.status} /></td>
                    <td className="table-actions">
                      <button className="button secondary" type="button" onClick={() => openDetail(row.request_id)}>
                        Review
                      </button>
                      {row.visit_customer_id ? (
                        <button
                          className="button ghost"
                          type="button"
                          onClick={() => navigate(`/sales/customers/${row.visit_customer_id}?from=customers`)}
                        >
                          Customer
                        </button>
                      ) : null}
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
        title={selected ? `Referral #${selected.request_id}` : 'Referral'}
      >
        {selected ? (
          <>
            <p className="muted" style={{ marginTop: 0 }}>
              {selected.request_type === 'referral'
                ? `Visit ${selected.visit_name || selected.referred_full_name || 'the referred customer'}. Referred by ${selected.customer_name || 'a customer'}.`
                : selected.customer_name}
            </p>
            <DetailRowsTable rows={[
              { label: 'Type', value: requestTypeLabel(selected.request_type) },
              ...(selected.request_type === 'referral'
                ? [
                  { label: 'Person to visit', value: selected.referred_full_name || selected.visit_name || '-' },
                  { label: 'Contact', value: formatPhone(selected.referred_phone || selected.visit_phone) },
                  { label: 'Address', value: selected.referred_address || selected.visit_address || '-' },
                  { label: 'Referred by', value: selected.customer_name || '-' },
                  { label: 'Linked customer', value: selected.referred_customer_code || 'Created when you confirm or schedule the visit' },
                ]
                : [
                  { label: 'Customer code', value: selected.customer_code || '-' },
                  { label: 'Contact', value: formatPhone(selected.contact_phone) },
                ]),
              { label: 'Notes', value: String(selected.display_notes || selected.notes || '').replace(/^\[Assistance\]\s*/i, '') || '-' },
              ...(selected.request_type === 'purchase'
                ? [{ label: 'Estimated total', value: formatCurrency(selected.estimated_total || 0) }]
                : []),
              ...(selected.items?.length
                ? [{
                  label: 'Items',
                  value: selected.items.map((item) => `${item.product_name} × ${item.quantity}`).join(', '),
                }]
                : []),
            ]} />
            <label style={{ display: 'block', marginTop: 12 }}>
              Reply to customer
              <textarea
                className="filter-input"
                rows={3}
                value={reply}
                onChange={(e) => setReply(e.target.value)}
                placeholder="Optional note the referring customer can see."
              />
            </label>
            <div className="flex flex-wrap items-end gap-2" style={{ marginTop: 12 }}>
              <label>
                Visit date
                <input
                  className="filter-input"
                  type="date"
                  value={visitDate}
                  min={manilaToday()}
                  onChange={(e) => setVisitDate(e.target.value)}
                />
              </label>
              <button
                className="button secondary"
                type="button"
                disabled={scheduling || !visitDate || ['Rejected', 'Cancelled'].includes(selected.status)}
                onClick={scheduleVisit}
              >
                {scheduling ? 'Scheduling…' : 'Schedule visit'}
              </button>
            </div>
            <div className="modal-actions flex flex-wrap gap-2">
              {(NEXT_ACTIONS[selected.status] || []).map((status) => (
                <button
                  key={status}
                  className="button secondary"
                  type="button"
                  disabled={updating}
                  onClick={() => moveStatus(status)}
                >
                  Mark {status}
                </button>
              ))}
              <button className="button" type="button" onClick={() => setSelected(null)}>Close</button>
            </div>
          </>
        ) : null}
      </Modal>
    </div>
  );
}
