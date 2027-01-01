/** Server-side customer map-pin trust helpers (mirrors src/utils/customerLocation.js). */

const isBlankCoord = (value) => value === undefined || value === null || String(value).trim() === '';

export function hasUsableCustomerCoords(row = {}) {
  const rawLat = row.latitude ?? row.cust_lat;
  const rawLng = row.longitude ?? row.cust_lon;
  if (isBlankCoord(rawLat) || isBlankCoord(rawLng)) return false;
  const lat = Number(rawLat);
  const lng = Number(rawLng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return false;
  return !(Math.abs(lat) < 0.01 && Math.abs(lng) < 0.01);
}

/** Returns an error message when a supplied coordinate pair is unusable. Both blank is allowed. */
export function customerCoordError(latitude, longitude) {
  if (isBlankCoord(latitude) && isBlankCoord(longitude)) return null;
  if (hasUsableCustomerCoords({ latitude, longitude })) return null;
  return 'Enter a valid map location with both latitude and longitude.';
}

export function isCustomerLocationVerified(row = {}) {
  return Boolean(row.location_verified ?? row.locationVerified ?? false);
}

/** @returns {'missing'|'unverified'|'verified'} */
export function resolveCustomerLocationStatus(row = {}) {
  if (!hasUsableCustomerCoords(row)) return 'missing';
  return isCustomerLocationVerified(row) ? 'verified' : 'unverified';
}

export function locationStatusSelectSql(alias = 'c') {
  return `COALESCE(${alias}.location_verified, FALSE) AS location_verified`;
}
