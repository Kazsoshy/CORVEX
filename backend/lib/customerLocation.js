/** Server-side customer map-pin trust helpers (mirrors src/utils/customerLocation.js). */

export function hasUsableCustomerCoords(row = {}) {
  const lat = Number(row.latitude ?? row.cust_lat);
  const lng = Number(row.longitude ?? row.cust_lon);
  return Number.isFinite(lat) && Number.isFinite(lng) && !(lat === 0 && lng === 0);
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
