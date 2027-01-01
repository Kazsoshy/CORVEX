import { useEffect, useState } from 'react';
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
import {
  geocodeCustomerLocation,
  updateCustomer,
  verifyCustomerLocation,
} from '../../../api/salesService.js';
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
  onEditAddress = null,
}) {
  const pinOk = hasValidCoords(customer);
  const canNavigate = pinOk || Boolean(String(customer?.address || '').trim());
  const locationStatus = resolveCustomerLocationStatus(customer);
  const roleKey = String(role || '').trim();
  const canVerify = ['branch_manager', 'operating_manager', 'super_admin'].includes(roleKey);
  const canGeocode = ['branch_manager', 'operating_manager', 'super_admin', 'sales_staff'].includes(roleKey);
  const canCorrectAddress = canVerify;
  const [busy, setBusy] = useState(false);
  const [streetDraft, setStreetDraft] = useState(customer?.address_street || '');
  const [barangayDraft, setBarangayDraft] = useState(customer?.address_barangay || '');
  const [cityDraft, setCityDraft] = useState(customer?.address_city || '');

  useEffect(() => {
    setStreetDraft(customer?.address_street || '');
    setBarangayDraft(customer?.address_barangay || '');
    setCityDraft(customer?.address_city || '');
  }, [customer?.customer_id, customer?.id, customer?.address_street, customer?.address_barangay, customer?.address_city]);

  const applyCustomerPatch = (patch) => {
    onCustomerUpdated?.(patch);
  };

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
    applyCustomerPatch(result.data || {
      ...customer,
      location_verified: verified,
      location_verified_at: verified ? new Date().toISOString() : null,
    });
  };

  const locateFromAddress = async () => {
    if (busy) return;
    const customerId = customer?.customer_id || customer?.id;
    if (!customerId) return;
    setBusy(true);
    const result = await geocodeCustomerLocation(customerId);
    setBusy(false);
    if (!result.success) {
      showToast?.(result.message || 'The registered address could not be placed on the map.', 'error');
      applyCustomerPatch(result.data || {
        ...customer,
        latitude: null,
        longitude: null,
        location_verified: false,
      });
      return;
    }
    showToast?.(result.message || 'Map pin updated from the registered address.', 'success');
    applyCustomerPatch(result.data);
  };

  const saveAddressAndLocate = async () => {
    if (busy || !canCorrectAddress) return;
    const customerId = customer?.customer_id || customer?.id;
    if (!customerId) return;
    setBusy(true);
    const saved = await updateCustomer(customerId, {
      address_street: streetDraft,
      address_barangay: barangayDraft,
      address_city: cityDraft,
    });
    setBusy(false);
    if (!saved.success) {
      showToast?.(saved.message || 'Could not update the address.', 'error');
      return;
    }
    if (saved.geocodeWarning) {
      showToast?.(saved.geocodeWarning, 'error');
    } else {
      showToast?.(saved.message || 'Address updated.', 'success');
    }
    applyCustomerPatch(saved.data || {});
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
          {canGeocode ? (
            <button
              className="button secondary"
              type="button"
              style={{ minHeight: 44 }}
              disabled={busy}
              onClick={locateFromAddress}
            >
              {busy ? 'Locating…' : 'Locate from address'}
            </button>
          ) : null}
          {onEditAddress ? (
            <button
              className="button secondary"
              type="button"
              style={{ minHeight: 44 }}
              onClick={onEditAddress}
            >
              Correct address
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

      {!pinOk ? (
        <p className="form-error" role="alert" style={{ marginTop: 0 }}>
          This customer is not on the route map because the registered address has no confirmed coordinates.
          Locate from the address, or correct the address if the street cannot be found.
        </p>
      ) : locationStatus === 'unverified' ? (
        <p className="muted" style={{ marginTop: 0 }}>
          Pin is stored but not confirmed against the registered address.
        </p>
      ) : null}

      {canCorrectAddress ? (
        <div className="grid gap-2" style={{ marginBottom: 12 }}>
          <label className="muted" htmlFor="customer-location-street">House / street / landmark</label>
          <input
            id="customer-location-street"
            className="input"
            value={streetDraft}
            onChange={(e) => setStreetDraft(e.target.value)}
          />
          <label className="muted" htmlFor="customer-location-barangay">Barangay</label>
          <input
            id="customer-location-barangay"
            className="input"
            value={barangayDraft}
            onChange={(e) => setBarangayDraft(e.target.value)}
          />
          <label className="muted" htmlFor="customer-location-city">City / municipality</label>
          <input
            id="customer-location-city"
            className="input"
            value={cityDraft}
            onChange={(e) => setCityDraft(e.target.value)}
          />
          <button
            className="button secondary"
            type="button"
            style={{ minHeight: 44, justifySelf: 'start' }}
            disabled={busy}
            onClick={saveAddressAndLocate}
          >
            Save address and locate
          </button>
        </div>
      ) : null}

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
          description="This customer does not have coordinates that match a locatable registered address."
        />
      )}
    </section>
  );
}
