import { brand } from '../theme/palette.js';

/**
 * Normalize collector territory rows into map-ready area descriptors.
 * Distinct from customer stop pins: dashed stroke, light navy fill (brand).
 */
export function normalizeCollectionAreas(territories = []) {
  return (territories || [])
    .map((t) => {
      const lat = Number(t.latitude ?? t.lat);
      const lng = Number(t.longitude ?? t.lng ?? t.lon);
      const radius = Number(t.radius_meters ?? t.radius) || 800;
      const id = t.territory_id ?? t.id;
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || !id) return null;
      if (lat === 0 && lng === 0) return null;
      const name = String(t.territory_name || t.name || 'Collection area').trim();
      const barangay = String(t.barangay_name || '').trim();
      const label = barangay && barangay !== name ? `${name} (${barangay})` : name;
      return {
        territoryId: Number(id),
        name,
        barangay,
        label,
        latitude: lat,
        longitude: lng,
        radiusMeters: radius,
        status: t.status || 'Active',
      };
    })
    .filter(Boolean);
}

/**
 * @param {ReturnType<typeof normalizeCollectionAreas>} areas
 * @param {{ popupFor?: (area: object) => unknown }} [opts]
 */
export function buildCollectionAreaCircles(areas = [], opts = {}) {
  return (areas || []).map((area) => ({
    id: `area-${area.territoryId}`,
    center: [area.latitude, area.longitude],
    radius: area.radiusMeters,
    color: brand,
    fillColor: brand,
    fillOpacity: 0.08,
    opacity: 0.7,
    weight: 2,
    dashArray: '6 4',
    popup: opts.popupFor ? opts.popupFor(area) : undefined,
  }));
}

/** Bounds helpers so maps include zone circles when fitting. */
export function collectionAreaFitPoints(areas = []) {
  const points = [];
  for (const area of areas || []) {
    const lat = Number(area.latitude);
    const lng = Number(area.longitude);
    const radius = Number(area.radiusMeters) || 800;
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
    const delta = Math.max(0.004, radius / 111000);
    points.push([lat - delta, lng - delta], [lat + delta, lng + delta]);
  }
  return points;
}
