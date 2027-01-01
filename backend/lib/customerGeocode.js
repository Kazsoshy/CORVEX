/**
 * Customer address geocoding via the existing Nominatim helper.
 * Fail closed: never invent coordinates or fall back to a barangay/city centroid
 * when a street address was registered.
 */

import { nominatimSearchRows } from './barangayGeocode.js';
import { hasUsableCustomerCoords } from './customerLocation.js';

const CITY_ALIASES = {
  davao: 'davao city',
  'city of davao': 'davao city',
  'davao city': 'davao city',
  'general santos': 'general santos',
  'general santos city': 'general santos',
  'city of general santos': 'general santos',
  gensan: 'general santos',
  mati: 'mati',
  'mati city': 'mati',
  'city of mati': 'mati',
};

export function normalizePlaceName(value) {
  const raw = String(value || '')
    .toLowerCase()
    .replace(/[.]/g, ' ')
    .replace(/[^a-z0-9\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!raw) return '';
  if (CITY_ALIASES[raw]) return CITY_ALIASES[raw];
  if (raw.startsWith('city of ')) {
    const rest = raw.slice(8).trim();
    return CITY_ALIASES[rest] || CITY_ALIASES[`${rest} city`] || rest;
  }
  return raw;
}

function streetTokens(street) {
  return normalizePlaceName(street)
    .replace(/^(no\s*)?\d+[a-z]?\s+/, '')
    .replace(/\b(st|street|ave|avenue|blvd|boulevard|rd|road|hwy|highway)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function haystackFor(row = {}) {
  const addr = row.address || {};
  return normalizePlaceName([
    row.display_name,
    addr.road,
    addr.pedestrian,
    addr.residential,
    addr.neighbourhood,
    addr.suburb,
    addr.quarter,
    addr.village,
    addr.hamlet,
    addr.city,
    addr.town,
    addr.municipality,
  ].filter(Boolean).join(' '));
}

function resultCity(row = {}) {
  const addr = row.address || {};
  return normalizePlaceName(addr.city || addr.town || addr.municipality || addr.city_district || '');
}

function resultBarangayCandidates(row = {}) {
  const addr = row.address || {};
  return [addr.suburb, addr.quarter, addr.village, addr.neighbourhood, addr.hamlet]
    .map(normalizePlaceName)
    .filter(Boolean);
}

export function cityMatches(registeredCity, row) {
  const want = normalizePlaceName(registeredCity);
  if (!want) return true;
  const got = resultCity(row);
  if (got && (got === want || got.includes(want) || want.includes(got))) return true;
  return haystackFor(row).includes(want);
}

export function barangayMatches(registeredBarangay, row) {
  const want = normalizePlaceName(registeredBarangay);
  if (!want) return true;
  const candidates = resultBarangayCandidates(row);
  if (!candidates.length) return true;
  return candidates.some((got) => got === want || got.includes(want) || want.includes(got))
    || haystackFor(row).includes(want);
}

export function streetMatches(registeredStreet, row) {
  const want = streetTokens(registeredStreet);
  if (!want) return true;
  const hay = haystackFor(row);
  if (hay.includes(want)) return true;
  const tokens = want.split(' ').filter((token) => token.length >= 3);
  if (!tokens.length) return hay.includes(normalizePlaceName(registeredStreet));
  return tokens.every((token) => hay.includes(token));
}

export function isStreetLevelResult(row = {}) {
  const type = String(row.type || '').toLowerCase();
  const cls = String(row.class || '').toLowerCase();
  const addr = row.address || {};
  if (addr.road || addr.house_number || addr.pedestrian) return true;
  if (['road', 'house', 'residential', 'building', 'yes'].includes(type)) return true;
  if (['highway', 'building', 'place', 'amenity', 'shop'].includes(cls) && (addr.road || type === 'neighbourhood')) {
    return Boolean(addr.road || addr.neighbourhood);
  }
  return false;
}

export function customerAddressParts(row = {}) {
  const address = String(row.address || '').trim();
  let street = String(row.address_street || '').trim();
  let barangay = String(row.address_barangay || '').trim();
  let city = String(row.address_city || '').trim();
  const province = String(row.address_province || '').trim();

  if ((!street || !barangay || !city) && address) {
    const bits = address.split(',').map((part) => part.trim()).filter(Boolean);
    if (!street && bits[0]) street = bits[0];
    if (!city && bits.length >= 2) city = bits[bits.length - 1];
    if (!barangay && bits.length >= 3) barangay = bits[bits.length - 2];
  }

  return {
    address,
    address_street: street,
    address_barangay: barangay,
    address_city: city,
    address_province: province,
  };
}

export function buildCustomerGeocodeQueries(parts = {}) {
  const street = String(parts.address_street || '').trim();
  const barangay = String(parts.address_barangay || '').trim();
  const city = String(parts.address_city || '').trim();
  const province = String(parts.address_province || '').trim();
  const composed = String(parts.address || '').trim();
  const queries = [];
  const push = (bits) => {
    const query = bits.filter(Boolean).join(', ');
    if (query && !queries.includes(query)) queries.push(query);
  };

  if (street) {
    push([street, barangay, city, province, 'Philippines']);
    push([street, barangay, city, 'Philippines']);
    push([street, city, 'Philippines']);
  } else if (composed) {
    push([composed, 'Philippines']);
    if (barangay && city) push([barangay, city, 'Philippines']);
  }
  return queries;
}

export function pickCustomerGeocodeMatch(parts, rows = []) {
  const street = String(parts.address_street || '').trim()
    || String(parts.address || '').split(',')[0].trim();
  const barangay = String(parts.address_barangay || '').trim();
  const city = String(parts.address_city || '').trim();
  const requireStreet = Boolean(street);

  for (const row of rows) {
    const latitude = Number(row.lat);
    const longitude = Number(row.lon);
    if (!hasUsableCustomerCoords({ latitude: row.lat, longitude: row.lon })) continue;
    if (!cityMatches(city, row)) continue;
    if (requireStreet && !streetMatches(street, row)) continue;
    if (requireStreet && !isStreetLevelResult(row) && ['boundary', 'place'].includes(String(row.class || '').toLowerCase())) continue;
    if (barangay && !barangayMatches(barangay, row)) continue;
    return {
      latitude,
      longitude,
      displayName: row.display_name || street || parts.address,
      matchLevel: requireStreet ? 'street' : 'address',
      source: 'nominatim',
    };
  }
  return null;
}

export async function geocodeCustomerAddress(parts = {}) {
  const queries = buildCustomerGeocodeQueries(parts);
  if (!queries.length) {
    return {
      ok: false,
      reason: 'incomplete_address',
      message: 'Registered address is incomplete, so it cannot be placed on the map.',
    };
  }

  const seen = new Set();
  const collected = [];
  for (const query of queries) {
    const rows = await nominatimSearchRows(query, { limit: 5, addressdetails: true });
    for (const row of rows) {
      const key = `${row.lat},${row.lon},${row.osm_id || row.place_id || ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      collected.push(row);
    }
    const match = pickCustomerGeocodeMatch(parts, collected);
    if (match) {
      return { ok: true, ...match };
    }
  }

  return {
    ok: false,
    reason: 'no_accurate_match',
    message: 'The registered address could not be matched to a street location. Correct the address or place a pin after confirming the site.',
  };
}

export function haversineKm(lat1, lon1, lat2, lon2) {
  const toRad = (deg) => (Number(deg) * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2
    + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export async function persistCustomerGeocode(pool, customerId, { clearOnFail = false } = {}) {
  const existing = await pool.query(
    `SELECT customer_id, address, address_street, address_barangay, address_city, address_province,
            latitude, longitude, location_verified
     FROM customers WHERE customer_id = $1`,
    [customerId]
  );
  const row = existing.rows[0];
  if (!row) {
    return { ok: false, reason: 'not_found', message: 'Customer not found.' };
  }

  const geocoded = await geocodeCustomerAddress(customerAddressParts(row));
  if (geocoded.ok) {
    const updated = await pool.query(
      `UPDATE customers
       SET latitude = $2,
           longitude = $3,
           location_verified = FALSE,
           location_verified_at = NULL,
           location_verified_by = NULL,
           updated_at = NOW()
       WHERE customer_id = $1
       RETURNING customer_id, address, latitude, longitude, location_verified`,
      [customerId, geocoded.latitude, geocoded.longitude]
    );
    return {
      ok: true,
      message: 'Map pin updated from the registered address. Confirm the pin before treating it as verified.',
      data: updated.rows[0],
      geocode: geocoded,
    };
  }

  if (clearOnFail) {
    const cleared = await pool.query(
      `UPDATE customers
       SET latitude = NULL,
           longitude = NULL,
           location_verified = FALSE,
           location_verified_at = NULL,
           location_verified_by = NULL,
           updated_at = NOW()
       WHERE customer_id = $1
       RETURNING customer_id, address, latitude, longitude, location_verified`,
      [customerId]
    );
    return {
      ok: false,
      reason: geocoded.reason,
      message: geocoded.message,
      data: cleared.rows[0],
    };
  }

  return {
    ...geocoded,
    message: hasUsableCustomerCoords(row)
      ? `${geocoded.message} The existing map pin was kept.`
      : geocoded.message,
    data: row,
  };
}

export function pinAgreesWithGeocode(customer, geocode, maxKm = 1.5) {
  if (!geocode?.ok || !hasUsableCustomerCoords(customer)) return false;
  const km = haversineKm(
    Number(customer.latitude),
    Number(customer.longitude),
    Number(geocode.latitude),
    Number(geocode.longitude)
  );
  return Number.isFinite(km) && km <= maxKm;
}
