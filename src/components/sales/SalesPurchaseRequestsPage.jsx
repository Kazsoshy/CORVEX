import { useEffect, useMemo, useState } from 'react';
import {
  fetchSalesPurchaseRequestById,
  fetchSalesPurchaseRequests,
  linkSalesReferralProspect,
  scheduleSalesReferralVisit,
  updateSalesPurchaseRequestStatus,
} from '../../api/salesService';
import { manilaToday } from '../../utils/calculateSale.js';
import { formatCurrency, formatDisplayDate, formatDisplayDateTime, formatPhone } from '../../utils/formatters.js';
import { EmptyState } from '../shared/EmptyState';
import { LoadingState } from '../shared/LoadingState';
import { StatusBadge } from '../StatusBadge';
import { DetailRowsTable } from '../shared/DetailRowsTable';
import { Modal } from '../shared/Modal';
import LeafletMap from '../common/LeafletMap';
import { FindExistingCustomerModal } from './FindExistingCustomerModal';

const NEXT_ACTIONS = {
  Pending: ['In Review', 'Rejected', 'Cancelled'],
  'In Review': ['Confirmed', 'Rejected', 'Cancelled'],
  Confirmed: ['Cancelled'],
  Rejected: ['In Review'],
  Cancelled: [],
};

const REFERRAL_ACTIONS = {
  Pending: ['In Review', 'Rejected', 'Cancelled'],
  'In Review': ['Rejected', 'Cancelled'],
  Confirmed: [],
  Rejected: ['In Review'],
  Cancelled: [],
};

function prospectQuery(row) {
  const parts = String(row.referred_full_name || '').trim().split(/\s+/).filter(Boolean);
  return {
    first_name: parts[0] || '',
    last_name: parts.slice(1).join(' '),
    phone: String(row.referred_phone || '').replace(/\D/g, '').slice(0, 11),
  };
}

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
  const [view, setView] = useState('referral');
  const [registering, setRegistering] = useState(null);
  const isReferralView = view === 'referral';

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
    const scoped = rows.filter((row) => (row.request_type === 'referral') === isReferralView);
    if (statusFilter === 'All') return scoped;
    if (statusFilter === 'Open') {
      return scoped.filter((row) => row.status === 'Pending' || row.status === 'In Review');
    }
    return scoped.filter((row) => row.status === statusFilter);
  }, [rows, statusFilter, isReferralView]);

  const linkExisting = async (customerId) => {
    const result = await linkSalesReferralProspect(registering.request_id, customerId);
    setRegistering(null);
    showToast?.(result.message, result.success ? 'success' : 'error');
    if (result.success) await reload();
  };

  const mapMarkers = useMemo(() => filtered
    .filter((row) => row.latitude != null && row.longitude != null && Number.isFinite(Number(row.latitude)) && Number.isFinite(Number(row.longitude))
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
            <h3>{isReferralView ? 'Customer Referrals' : 'Purchase and help requests'}</h3>
            <p className="muted" style={{ marginTop: 4 }}>
              {isReferralView
                ? 'Prospects that customers referred to you. Register the prospect, then schedule a visit.'
                : 'Purchase and help requests from your assigned accounts.'}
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
            <option value="Confirmed">{isReferralView ? 'Visited' : 'Confirmed'}</option>
            <option value="Rejected">Rejected</option>
            <option value="Cancelled">Cancelled</option>
          </select>
        </div>

        <div className="segmented-control" role="tablist" aria-label="Referral and requests" style={{ marginBottom: 12 }}>
          <button type="button" role="tab" aria-selected={isReferralView} className={isReferralView ? 'segment active' : 'segment'} onClick={() => setView('referral')}>
            Referrals
          </button>
          <button type="button" role="tab" aria-selected={!isReferralView} className={!isReferralView ? 'segment active' : 'segment'} onClick={() => setView('requests')}>
            Purchase and help requests
          </button>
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
            title={isReferralView ? 'No referrals in this filter' : 'No requests in this filter'}
            description={isReferralView
              ? 'When a customer refers a new person to you, the prospect appears here.'
              : 'When a customer requests help or products, the request appears here.'}
          />
        ) : (
          <div className="corvex-table-wrapper">
            <table className="corvex-table">
              <thead>
                <tr>
                  <th>{isReferralView ? 'Prospect' : 'Customer'}</th>
                  <th>{isReferralView ? 'Referred by' : 'Type'}</th>
                  <th>Contact</th>
                  <th>{isReferralView ? 'Referral date' : 'Submitted'}</th>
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
                    <td>{isReferralView ? (row.referred_by_name || row.customer_name || '-') : requestTypeLabel(row.request_type)}</td>
                    <td>
                      <div>{formatPhone(row.visit_phone)}</div>
                      <div className="muted">{row.visit_address || '-'}</div>
                    </td>
                    <td>{formatDisplayDateTime(row.created_at)}</td>
                    <td><StatusBadge status={row.referral_status || row.status} /></td>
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
        title={selected ? `${selected.request_type === 'referral' ? 'Referral' : 'Request'} #${selected.request_id}` : 'Referral'}
      >
        {selected ? (
          <>
            <p className="muted" style={{ marginTop: 0 }}>
              {selected.request_type === 'referral'
                ? `Visit ${selected.visit_name || selected.referred_full_name || 'the referred customer'}. Referred by ${selected.customer_name || 'a customer'}.`
                : selected.customer_name}
            </p>
            <DetailRowsTable rows={[
              ...(selected.request_type === 'referral' ? [] : [{ label: 'Type', value: requestTypeLabel(selected.request_type) }]),
              ...(selected.request_type === 'referral'
                ? [
                  { label: 'Person to visit', value: selected.referred_full_name || selected.visit_name || '-' },
                  { label: 'Contact', value: formatPhone(selected.referred_phone || selected.visit_phone) },
                  { label: 'Address', value: selected.referred_address || selected.visit_address || '-' },
                  { label: 'Referred by', value: selected.customer_name || '-' },
                  { label: 'Sales agent', value: selected.sales_agent_name || '-' },
                  { label: 'Referral date', value: formatDisplayDateTime(selected.created_at) },
                  { label: 'Status', value: selected.referral_status || selected.status },
                  { label: 'Registered prospect', value: selected.referred_customer_code || (selected.referred_customer_id ? 'Registered' : 'Not registered') },
                  ...(selected.visit_id
                    ? [
                      { label: 'Field visit', value: `#${selected.visit_id} on ${formatDisplayDate(selected.visit_scheduled_date)} (${selected.visit_status})` },
                      { label: 'Visit outcome', value: selected.visit_outcome || 'Not recorded' },
                    ]
                    : []),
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
            {selected.request_type === 'referral' && !selected.referred_customer_id ? (
              <div style={{ marginTop: 12 }}>
                <button
                  className="button secondary"
                  type="button"
                  disabled={!['Pending', 'In Review'].includes(selected.status)}
                  onClick={() => {
                    setRegistering(selected);
                    setSelected(null);
                  }}
                >
                  Register prospect
                </button>
              </div>
            ) : (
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
                disabled={scheduling || !visitDate || ['Rejected', 'Cancelled'].includes(selected.status)
                  || (selected.request_type === 'referral' && selected.status === 'Confirmed')}
                onClick={scheduleVisit}
              >
                {scheduling ? 'Scheduling…' : 'Schedule visit'}
              </button>
            </div>
            )}
            <div className="modal-actions flex flex-wrap gap-2">
              {((selected.request_type === 'referral' ? REFERRAL_ACTIONS : NEXT_ACTIONS)[selected.status] || []).map((status) => (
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

      {registering ? (
        <FindExistingCustomerModal
          open
          onClose={() => setRegistering(null)}
          navigate={navigate}
          showToast={showToast}
          initialQuery={prospectQuery(registering)}
          onExistingCustomer={linkExisting}
          registerPath={`/sales/customers/new?${new URLSearchParams({
            referralId: String(registering.request_id),
            street: registering.referred_address || '',
            returnTo: '/sales/purchase-requests',
          })}`}
        />
      ) : null}
    </div>
  );
}
