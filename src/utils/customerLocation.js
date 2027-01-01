/**
 * Customer map-pin trust for route maps and detail panels.
 * missing = no usable coords; unverified = pin present but not BM/OM confirmed;
 * verified = pin confirmed against registered address.
 */

export function hasUsableCustomerCoords(customer = {}) {
  const rawLat = customer.latitude ?? customer.cust_lat;
  const rawLng = customer.longitude ?? customer.cust_lon;
  if (rawLat == null || rawLng == null || String(rawLat).trim() === '' || String(rawLng).trim() === '') return false;
  const lat = Number(rawLat);
  const lng = Number(rawLng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return false;
  return !(Math.abs(lat) < 0.01 && Math.abs(lng) < 0.01);
}

export function isCustomerLocationVerified(customer = {}) {
  return Boolean(
    customer.location_verified
    ?? customer.locationVerified
    ?? false
  );
}

/** @returns {'missing'|'unverified'|'verified'} */
export function resolveCustomerLocationStatus(customer = {}) {
  if (!hasUsableCustomerCoords(customer)) return 'missing';
  return isCustomerLocationVerified(customer) ? 'verified' : 'unverified';
}

export function customerLocationStatusLabel(status) {
  if (status === 'verified') return 'Verified location';
  if (status === 'unverified') return 'Unverified pin';
  return 'No map pin';
}
