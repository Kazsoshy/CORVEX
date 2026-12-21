/**
 * Customer map-pin trust for route maps and detail panels.
 * missing = no usable coords; unverified = pin present but not BM/OM confirmed;
 * verified = pin confirmed against registered address.
 */

export function hasUsableCustomerCoords(customer = {}) {
  const lat = Number(customer.latitude ?? customer.cust_lat);
  const lng = Number(customer.longitude ?? customer.cust_lon);
  return Number.isFinite(lat) && Number.isFinite(lng) && !(lat === 0 && lng === 0);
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
