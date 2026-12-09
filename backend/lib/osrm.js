/**
 * OSRM (Open Source Routing Machine) — road geometry and driving distance.
 * Default: public demo server; override with OSRM_BASE_URL in .env for self-hosted OSRM.
 */

const DEFAULT_BASE = 'https://router.project-osrm.org';

function baseUrl() {
  const raw = (process.env.OSRM_BASE_URL || DEFAULT_BASE).replace(/\/$/, '');
  return raw;
}

function coordPair(lon, lat) {
  return `${Number(lon).toFixed(6)},${Number(lat).toFixed(6)}`;
}

/** @param {Array<[number, number]>} waypointsLonLat */
function coordinatesPath(waypointsLonLat) {
  return waypointsLonLat.map(([lon, lat]) => coordPair(lon, lat)).join(';');
}

function geoJsonToLeafletPositions(geometry) {
  if (!geometry?.coordinates?.length) return [];
  return geometry.coordinates.map(([lng, lat]) => [lat, lng]);
}

function round1(n) {
  return Math.round(Number(n) * 10) / 10;
}

/**
 * Driving route through waypoints in fixed order (SAW visit sequence).
 * @returns {Promise<{ positions, distanceKm, durationMin } | null>}
 */
export async function osrmDrivingRoute(waypointsLonLat) {
  if (!waypointsLonLat || waypointsLonLat.length < 2) {
    return { positions: [], distanceKm: 0, durationMin: 0 };
  }

  const url =
    `${baseUrl()}/route/v1/driving/${coordinatesPath(waypointsLonLat)}` +
    '?overview=full&geometries=geojson&steps=false';

  const res = await fetch(url, { headers: { Accept: 'application/json' } });
  if (!res.ok) {
    throw new Error(`OSRM route HTTP ${res.status}`);
  }
  const json = await res.json();
  if (json.code !== 'Ok' || !json.routes?.[0]) {
    throw new Error(json.message || 'OSRM route failed');
  }

  const route = json.routes[0];
  return {
    positions: geoJsonToLeafletPositions(route.geometry),
    distanceKm: round1(route.distance / 1000),
    durationMin: round1(route.duration / 60),
  };
}

function withTimeout(promise, ms, label) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(label || 'OSRM timeout')), ms)),
  ]);
}

/**
 * Road geometry through fixed waypoints. Retries the full route, then stitches
 * pairwise OSRM legs so public-demo rate limits still yield a road-following path.
 * Never invents straight-line connectors.
 */
export async function osrmDrivingRouteReliable(waypointsLonLat, { timeoutMs = 10000 } = {}) {
  if (!waypointsLonLat || waypointsLonLat.length < 2) {
    return { positions: [], distanceKm: 0, durationMin: 0, provider: 'none' };
  }

  try {
    const route = await withTimeout(osrmDrivingRoute(waypointsLonLat), timeoutMs, 'OSRM route timeout');
    if (route?.positions?.length >= 2) {
      return { ...route, provider: 'osrm' };
    }
  } catch {
    /* retry once, then pairwise */
  }

  try {
    await new Promise((resolve) => setTimeout(resolve, 250));
    const route = await withTimeout(osrmDrivingRoute(waypointsLonLat), timeoutMs, 'OSRM route retry timeout');
    if (route?.positions?.length >= 2) {
      return { ...route, provider: 'osrm' };
    }
  } catch {
    /* pairwise legs */
  }

  const positions = [];
  let distKm = 0;
  let durMin = 0;
  for (let i = 0; i < waypointsLonLat.length - 1; i += 1) {
    const leg = await withTimeout(
      osrmDrivingRoute([waypointsLonLat[i], waypointsLonLat[i + 1]]),
      Math.min(timeoutMs, 8000),
      `OSRM leg ${i} timeout`
    );
    if (!leg?.positions?.length) {
      throw new Error(`Empty OSRM geometry for leg ${i}`);
    }
    if (positions.length) positions.pop();
    positions.push(...leg.positions);
    distKm += Number(leg.distanceKm) || 0;
    durMin += Number(leg.durationMin) || 0;
  }

  return {
    positions,
    distanceKm: round1(distKm),
    durationMin: round1(durMin),
    provider: 'osrm-legs',
  };
}

/**
 * OSRM Trip — reorders intermediate stops to reduce driving time (travel objective).
 * First waypoint should be depot (branch); does not return to depot unless roundtrip.
 * @returns {Promise<{ visitOrder: number[], positions, distanceKm, durationMin } | null>}
 *   visitOrder — indices into input waypointsLonLat (excluding depot-only semantics)
 */
export async function osrmDrivingTrip(waypointsLonLat, { roundtrip = false, destination = 'any' } = {}) {
  if (!waypointsLonLat || waypointsLonLat.length < 2) {
    return { visitOrder: [0], waypoints: [], positions: [], distanceKm: 0, durationMin: 0 };
  }

  const url =
    `${baseUrl()}/trip/v1/driving/${coordinatesPath(waypointsLonLat)}` +
    `?source=first&destination=${destination}&roundtrip=${roundtrip ? 'true' : 'false'}` +
    '&overview=full&geometries=geojson';

  const res = await fetch(url, { headers: { Accept: 'application/json' } });
  if (!res.ok) {
    throw new Error(`OSRM trip HTTP ${res.status}`);
  }
  const json = await res.json();
  if (json.code !== 'Ok' || !json.trips?.[0]) {
    throw new Error(json.message || 'OSRM trip failed');
  }

  const trip = json.trips[0];

  return {
    waypoints: json.waypoints || [],
    positions: geoJsonToLeafletPositions(trip.geometry),
    distanceKm: round1(trip.distance / 1000),
    durationMin: round1(trip.duration / 60),
  };
}

/**
 * OSRM Table — pairwise road distance (km) and driving duration (min) matrix
 * across [depot, ...stops] on OpenStreetMap road network.
 * @param {Array<[number, number]>} waypointsLonLat
 * @returns {Promise<{ distancesKm: number[][], durationsMin: number[][] }>}
 */
export async function osrmDrivingTable(waypointsLonLat) {
  if (!waypointsLonLat || waypointsLonLat.length < 2) {
    return { distancesKm: [[0]], durationsMin: [[0]] };
  }

  const url =
    `${baseUrl()}/table/v1/driving/${coordinatesPath(waypointsLonLat)}` +
    '?annotations=distance,duration';

  const res = await fetch(url, { headers: { Accept: 'application/json' } });
  if (!res.ok) {
    throw new Error(`OSRM table HTTP ${res.status}`);
  }
  const json = await res.json();
  if (json.code !== 'Ok' || !Array.isArray(json.durations)) {
    throw new Error(json.message || 'OSRM table failed');
  }

  const durationsMin = json.durations.map((row) =>
    row.map((cell) => (cell == null ? Infinity : Number(cell) / 60))
  );
  const distancesKm = Array.isArray(json.distances)
    ? json.distances.map((row) =>
        row.map((cell) => (cell == null ? Infinity : Number(cell) / 1000))
      )
    : durationsMin.map((row) => row.map((v) => v));

  return { distancesKm, durationsMin };
}

/**
 * Safely checks OSRM routing service configuration and availability.
 * Never returns raw URLs with embedded credentials or query tokens.
 */
export async function checkOsrmIntegration({ timeoutMs = 3500 } = {}) {
  const isCustom = Boolean(process.env.OSRM_BASE_URL && String(process.env.OSRM_BASE_URL).trim());
  const mode = isCustom ? 'Custom endpoint' : 'Default public OSRM';
  const probeUrl = `${baseUrl()}/route/v1/driving/125.6128,7.0731;125.6135,7.0738?overview=false`;
  const startedAt = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(probeUrl, {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    const latencyMs = Date.now() - startedAt;
    if (!res.ok) {
      return {
        configured: true,
        operational: false,
        status: 'Unreachable',
        latencyMs,
        detail: `${mode} responded with HTTP ${res.status}.`,
      };
    }
    const json = await res.json();
    if (json?.code === 'Ok') {
      return {
        configured: true,
        operational: true,
        status: 'Operational',
        latencyMs,
        detail: `${mode} responded normally.`,
      };
    }
    return {
      configured: true,
      operational: false,
      status: 'Degraded',
      latencyMs,
      detail: `${mode} returned an unexpected routing response.`,
    };
  } catch {
    return {
      configured: true,
      operational: false,
      status: 'Unreachable',
      latencyMs: Date.now() - startedAt,
      detail: `${mode} could not be reached within ${timeoutMs} ms.`,
    };
  } finally {
    clearTimeout(timer);
  }
}

