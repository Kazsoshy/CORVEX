import { useState } from 'react';
import LeafletMap from '../../common/LeafletMap';
import { EmptyState } from '../EmptyState';
import {
  customerDisplayName,
  hasValidCoords,
} from '../../../utils/customerDetailModel.js';
import {
  customerLocationStatusLabel,
  resolveCustomerLocationStatus,
} from '../../../utils/customerLocation.js';
import { verifyCustomerLocation } from '../../../api/salesService.js';
import { StatusBadge } from '../../StatusBadge';

function customerDisplayLabel(customer) {
  return customerDisplayName(customer);
}

export function LocationPanel({
  role,
  customer,
  onNavigate,
  fieldMapAction = null,
  onCustomerUpdated = null,
  showToast = null,
}) {
  const pinOk = hasValidCoords(customer);
  const canNavigate = pinOk || Boolean(String(customer?.address || '').trim());
  const locationStatus = resolveCustomerLocationStatus(customer);
  const canVerify = ['branch_manager', 'operating_manager', 'super_admin'].includes(
    String(role || '').trim()
  );
  const [busy, setBusy] = useState(false);

  const setVerified = async (verified) => {
    if (busy) return;
    const customerId = customer?.customer_id || customer?.id;
    if (!customerId) return;
    setBusy(true);
    const result = await verifyCustomerLocation(customerId, verified);
    setBusy(false);
    if (!result.success) {
      showToast?.(result.message || 'Could not update location verification.', 'error');
      return;
    }
    showToast?.(result.message || (verified ? 'Location verified.' : 'Location unmarked.'), 'success');
    onCustomerUpdated?.(result.data || {
      ...customer,
      location_verified: verified,
      location_verified_at: verified ? new Date().toISOString() : null,
    });
  };

  return (
    <section className="panel content-panel customer-detail-section">
      <div className="flex flex-wrap items-center justify-between gap-2" style={{ marginBottom: 12 }}>
        <h3 className="customer-detail-section__title" style={{ marginBottom: 0 }}>Location</h3>
        <div className="flex flex-wrap gap-2">
          {fieldMapAction}
          {onNavigate ? (
            <button
              className="button secondary"
              type="button"
              style={{ minHeight: 44 }}
              disabled={!canNavigate}
              title={canNavigate ? 'Open navigation' : 'No pin or address'}
              onClick={onNavigate}
            >
              Navigate
            </button>
          ) : null}
          {canVerify && pinOk ? (
            locationStatus === 'verified' ? (
              <button
                className="button secondary"
                type="button"
                style={{ minHeight: 44 }}
                disabled={busy}
                onClick={() => setVerified(false)}
              >
                {busy ? 'Saving…' : 'Mark unverified'}
              </button>
            ) : (
              <button
                className="button"
                type="button"
                style={{ minHeight: 44 }}
                disabled={busy}
                onClick={() => setVerified(true)}
              >
                {busy ? 'Saving…' : 'Verify pin'}
              </button>
            )
          ) : null}
        </div>
      </div>

      <p className="muted" style={{ marginTop: 0 }}>{customer.address || 'No address on file'}</p>
      <div style={{ marginBottom: 12 }}>
        <StatusBadge status={customerLocationStatusLabel(locationStatus)} />
      </div>

      {pinOk ? (
        <LeafletMap
          center={[Number(customer.latitude), Number(customer.longitude)]}
          zoom={15}
          height={260}
          markers={[{
            id: customer.customer_id || customer.id,
            position: [Number(customer.latitude), Number(customer.longitude)],
            popup: customer.address || customerDisplayLabel(customer),
            color: '#153450',
            unverified: locationStatus === 'unverified',
          }]}
        />
      ) : (
        <EmptyState
          title="No map pin"
          description="This customer does not have valid map coordinates yet."
        />
      )}
    </section>
  );
}
