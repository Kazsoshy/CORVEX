/**
 * Route ordering utilities — Priority-Aware Route Optimization
 * combining SAW collection priority with road-network travel efficiency.
 */

import { haversineKm } from './sawCollection.js';
import { hasUsableCustomerCoords } from './customerLocation.js';

/** Nearest-neighbor visit order from depot (pure distance fallback). */
export function nearestNeighborOrder(depot, stops) {
  const remaining = stops.map((s, i) => ({ ...s, _idx: i }));
  const ordered = [];
  let current = depot;

  while (remaining.length) {
    let best = 0;
    let bestDist = Infinity;
    for (let i = 0; i < remaining.length; i += 1) {
      const d = haversineKm(current.lat, current.lon, remaining[i].lat, remaining[i].lon);
      if (d < bestDist) {
        bestDist = d;
        best = i;
      }
    }
    const next = remaining.splice(best, 1)[0];
    ordered.push(next);
    current = { lat: next.lat, lon: next.lon };
  }
  return ordered;
}

/** SAW rank order (1 = highest priority). */
export function sortStopsBySaw(stops) {
  return [...stops].sort(
    (a, b) => (Number(a.rank) || 999) - (Number(b.rank) || 999)
      || String(a.id ?? a.customer_id ?? '').localeCompare(String(b.id ?? b.customer_id ?? ''))
  );
}

/**
 * Extract normalized SAW priority weight in [0, 1] for each stop.
 * Uses original SAW score when present; otherwise derives from SAW rank.
 * Does NOT mutate or overwrite the stop's original `score` or `rank`.
 */
function computePriorityWeights(stops) {
  const n = stops.length;
  if (!n) return [];

  const rawScores = stops.map((s, idx) => {
    const sc = Number(s.score ?? s.saw_score ?? s.sawScore);
    if (Number.isFinite(sc) && sc > 0) return sc;
    const rk = Number(s.rank ?? s.sawRank);
    if (Number.isFinite(rk) && rk > 0) {
      return Math.max(0.05, (n - rk + 1) / n);
    }
    return Math.max(0.05, (n - idx) / n);
  });

  const maxScore = Math.max(...rawScores, 0.001);
  return rawScores.map((s) => Math.min(1, Math.max(0, s / maxScore)));
}

/**
 * Build fallback straight-line distance matrix (index 0 = depot, 1..N = stops).
 */
export function buildHaversineMatrix(depot, stops) {
  const nodes = [
    { lat: Number(depot.lat ?? depot.latitude), lon: Number(depot.lon ?? depot.longitude) },
    ...stops.map((s) => ({
      lat: Number(s.lat ?? s.latitude ?? s.cust_lat),
      lon: Number(s.lon ?? s.longitude ?? s.cust_lon),
    })),
  ];
  const size = nodes.length;
  const matrix = Array.from({ length: size }, () => Array(size).fill(0));
  for (let i = 0; i < size; i += 1) {
    for (let j = 0; j < size; j += 1) {
      if (i === j) continue;
      matrix[i][j] = haversineKm(nodes[i].lat, nodes[i].lon, nodes[j].lat, nodes[j].lon);
    }
  }
  return matrix;
}

/**
 * Priority-Aware Route Optimization:
 * Produces ONE recommended visiting sequence that balances road travel efficiency
 * (from OSRM road network when available) with SAW collection priority.
 *
 * Objective minimized over visiting permutation pi = (pi_1, ..., pi_N):
 *   J(pi) = sum_{k=1..N} cost(pi_{k-1}, pi_k)
 *         + priorityWeight * avgEdgeCost * sum_{k=1..N} (k - 1) * sawPriority(pi_k)
 *
 * Where:
 * - pi_0 = 0 (collector starting location / branch depot)
 * - cost(u, v) = road driving duration (minutes) or road distance (km) from OSRM Table API
 *   (falls back to haversine distance when road-network matrix is unavailable)
 * - sawPriority(pi_k) in [0, 1] is the normalized SAW score of stop pi_k
 * - (k - 1) penalizes delaying high-SAW-priority customers to later stop indices
 *
 * Original SAW `score` and `rank` are preserved untouched on every stop.
 *
 * @param {object} params
 * @param {{ lat: number, lon: number }} params.depot
 * @param {Array<object>} params.stops
 * @param {number[][]} [params.costMatrix] - (N+1)x(N+1) matrix where 0 is depot and 1..N are stops
 * @param {number[][]} [params.distanceMatrixKm] - (N+1)x(N+1) road distance matrix in km
 * @param {number[][]} [params.durationMatrixMin] - (N+1)x(N+1) road duration matrix in min
 * @param {number} [params.priorityLambda=0.65] - trade-off weight for SAW priority delay penalty
 */
export function optimizePriorityAwareRoute({
  depot,
  stops,
  costMatrix = null,
  distanceMatrixKm = null,
  durationMatrixMin = null,
  priorityLambda = 0.65,
}) {
  if (!Array.isArray(stops) || stops.length === 0) {
    return [];
  }

  // Separate stops with valid coordinates from stops missing coordinates
  const validStops = [];
  const withoutCoords = [];
  stops.forEach((stop) => {
    const coords = stopCoords(stop);
    if (coords) {
      validStops.push({ ...stop, _lat: coords.lat, _lon: coords.lon });
    } else {
      withoutCoords.push({ ...stop });
    }
  });

  if (validStops.length <= 1) {
    const fallback = validStops.length === 1
      ? buildHaversineMatrix(depot, validStops)
      : null;
    const distM = Array.isArray(distanceMatrixKm) && distanceMatrixKm.length === 2
      ? distanceMatrixKm
      : fallback;
    const durM = Array.isArray(durationMatrixMin) && durationMatrixMin.length === 2
      ? durationMatrixMin
      : (fallback
        ? fallback.map((row) => row.map((km) => (
          Number.isFinite(km) ? Math.round((km / 25) * 60 * 10) / 10 : null
        )))
        : null);
    const combined = [...validStops, ...sortStopsBySaw(withoutCoords)];
    return combined.map((stop, idx) => {
      const cleaned = { ...stop };
      delete cleaned._lat;
      delete cleaned._lon;
      const isFirstValid = idx === 0 && validStops.length === 1;
      const legDistKm = isFirstValid && Array.isArray(distM) && Number.isFinite(distM[0]?.[1])
        ? Math.round(distM[0][1] * 10) / 10
        : null;
      const legDurMin = isFirstValid && Array.isArray(durM) && Number.isFinite(durM[0]?.[1])
        ? Math.round(durM[0][1] * 10) / 10
        : null;
      return {
        ...cleaned,
        sawRank: stop.rank ?? stop.sawRank ?? null,
        sawScore: stop.score ?? stop.saw_score ?? stop.sawScore ?? null,
        routeIndex: idx + 1,
        route_sequence: idx + 1,
        legDistanceKm: legDistKm,
        legDurationMin: legDurMin,
      };
    });
  }

  const n = validStops.length;
  const fallbackMatrix = buildHaversineMatrix(depot, validStops);
  const matrix =
    Array.isArray(costMatrix) && costMatrix.length === n + 1
      ? costMatrix
      : fallbackMatrix;

  const priorities = computePriorityWeights(validStops);

  // Compute average finite edge cost to scale the priority delay penalty consistently
  let edgeSum = 0;
  let edgeCount = 0;
  for (let i = 0; i <= n; i += 1) {
    for (let j = 1; j <= n; j += 1) {
      if (i === j) continue;
      const v = Number(matrix[i]?.[j]);
      if (Number.isFinite(v) && v >= 0) {
        edgeSum += v;
        edgeCount += 1;
      }
    }
  }
  const avgEdgeCost = edgeCount > 0 ? edgeSum / edgeCount : 1;

  const safeEdgeCost = (u, v) => {
    const val = Number(matrix[u]?.[v]);
    if (Number.isFinite(val) && val >= 0) return val;
    return Number(fallbackMatrix[u]?.[v]) || avgEdgeCost;
  };

  // Phase 1: Priority-aware greedy construction from depot (node 0)
  // At each step, select unvisited stop j minimizing:
  //   0.55 * (edgeCost(current, j) / maxEdgeFromCurrent) + 0.45 * (1 - priority(j))
  const unvisited = new Set(Array.from({ length: n }, (_, i) => i + 1));
  const tour = [];
  let current = 0;

  while (unvisited.size > 0) {
    const candidates = [...unvisited];
    const maxFromCurrent = Math.max(
      ...candidates.map((c) => safeEdgeCost(current, c)),
      0.001
    );

    let bestNode = candidates[0];
    let bestStepCost = Infinity;

    for (const candidate of candidates) {
      const normTravel = safeEdgeCost(current, candidate) / maxFromCurrent;
      const priorityUrgencyPenalty = 1 - priorities[candidate - 1];
      const stepScore = 0.55 * normTravel + 0.45 * priorityUrgencyPenalty;
      if (stepScore < bestStepCost - 1e-9) {
        bestStepCost = stepScore;
        bestNode = candidate;
      } else if (Math.abs(stepScore - bestStepCost) <= 1e-9) {
        // Tie-break by higher SAW priority (lower rank number)
        const rankA = Number(validStops[candidate - 1].rank) || 999;
        const rankB = Number(validStops[bestNode - 1].rank) || 999;
        if (rankA < rankB) bestNode = candidate;
      }
    }

    tour.push(bestNode);
    unvisited.delete(bestNode);
    current = bestNode;
  }

  // Global tour objective J(pi) combining road travel cost + SAW priority delay penalty
  const tourObjective = (seq) => {
    let travelCost = 0;
    let priorityPenalty = 0;
    let prev = 0;
    for (let pos = 0; pos < seq.length; pos += 1) {
      const node = seq[pos];
      travelCost += safeEdgeCost(prev, node);
      priorityPenalty += pos * priorities[node - 1] * avgEdgeCost * priorityLambda;
      prev = node;
    }
    return travelCost + priorityPenalty;
  };

  // Also compare against pure SAW rank sequence as starting candidate if it has lower J(pi)
  const sawIndexed = Array.from({ length: n }, (_, i) => i + 1).sort((a, b) => {
    const rA = Number(validStops[a - 1].rank) || 999;
    const rB = Number(validStops[b - 1].rank) || 999;
    return rA - rB || a - b;
  });
  let bestTour = tourObjective(sawIndexed) <= tourObjective(tour) ? sawIndexed : tour;
  let bestCost = tourObjective(bestTour);

  // Phase 2: Priority-Constrained 2-opt & adjacent swap local search
  let improved = true;
  let iterations = 0;
  while (improved && iterations < 50) {
    improved = false;
    iterations += 1;

    // Try reversing any segment [i..k]
    for (let i = 0; i < n - 1; i += 1) {
      for (let k = i + 1; k < n; k += 1) {
        const candidate = [
          ...bestTour.slice(0, i),
          ...bestTour.slice(i, k + 1).reverse(),
          ...bestTour.slice(k + 1),
        ];
        const candidateCost = tourObjective(candidate);
        if (candidateCost < bestCost - 1e-6) {
          bestTour = candidate;
          bestCost = candidateCost;
          improved = true;
        }
      }
    }

    // Try relocating single stop i to position k (or-opt1)
    for (let i = 0; i < n; i += 1) {
      for (let k = 0; k < n; k += 1) {
        if (i === k) continue;
        const copy = [...bestTour];
        const [moved] = copy.splice(i, 1);
        copy.splice(k, 0, moved);
        const candidateCost = tourObjective(copy);
        if (candidateCost < bestCost - 1e-6) {
          bestTour = copy;
          bestCost = candidateCost;
          improved = true;
        }
      }
    }
  }

  let prevNode = 0;
  const orderedValid = bestTour.map((nodeIdx, idx) => {
    const stop = { ...validStops[nodeIdx - 1] };
    delete stop._lat;
    delete stop._lon;
    const legDistKm =
      Array.isArray(distanceMatrixKm) && Number.isFinite(distanceMatrixKm[prevNode]?.[nodeIdx])
        ? Math.round(distanceMatrixKm[prevNode][nodeIdx] * 10) / 10
        : null;
    const legDurMin =
      Array.isArray(durationMatrixMin) && Number.isFinite(durationMatrixMin[prevNode]?.[nodeIdx])
        ? Math.round(durationMatrixMin[prevNode][nodeIdx] * 10) / 10
        : null;
    prevNode = nodeIdx;

    return {
      ...stop,
      sawRank: stop.rank ?? stop.sawRank ?? null,
      sawScore: stop.score ?? stop.saw_score ?? stop.sawScore ?? null,
      routeIndex: idx + 1,
      route_sequence: idx + 1,
      legDistanceKm: legDistKm,
      legDurationMin: legDurMin,
    };
  });

  const tail = sortStopsBySaw(withoutCoords).map((stop, idx) => ({
    ...stop,
    sawRank: stop.rank ?? stop.sawRank ?? null,
    sawScore: stop.score ?? stop.saw_score ?? stop.sawScore ?? null,
    routeIndex: orderedValid.length + idx + 1,
    route_sequence: orderedValid.length + idx + 1,
    legDistanceKm: null,
    legDurationMin: null,
  }));

  return [...orderedValid, ...tail];
}

function stopZoneKey(stop) {
  const tid = stop.territory_id ?? stop.zone_id;
  if (tid != null && Number.isFinite(Number(tid))) return `z:${Number(tid)}`;
  const name = String(stop.territory_name || stop.zone_name || '').trim();
  if (name) return `n:${name.toLowerCase()}`;
  const barangay = String(stop.address_barangay || '').trim();
  if (barangay) return `b:${barangay.toLowerCase()}`;
  return 'z:none';
}

function stopCoords(stop) {
  const latitude = stop.lat ?? stop.latitude ?? stop.cust_lat;
  const longitude = stop.lon ?? stop.longitude ?? stop.cust_lon;
  if (!hasUsableCustomerCoords({ latitude, longitude })) return null;
  return { lat: Number(latitude), lon: Number(longitude) };
}

/**
 * Nearest-neighbor + 2-opt on a distance matrix subset (local indices 0..n-1).
 * entryCosts and exitCosts anchor the zone to the previous and next stops.
 */
function nearestNeighborThen2Opt(localMatrix, entryCosts = [], exitCosts = []) {
  const n = localMatrix.length;
  if (n <= 1) return Array.from({ length: n }, (_, i) => i);

  const unvisited = new Set(Array.from({ length: n }, (_, i) => i));
  const tour = [];
  // Start at the stop nearest the "previous" context — caller embeds depot in matrix as row 0 when needed.
  // Here matrix is stop-to-stop only; start at 0 then NN.
  let current = 0;
  tour.push(current);
  unvisited.delete(current);
  while (unvisited.size) {
    let best = null;
    let bestCost = Infinity;
    for (const j of unvisited) {
      const c = Number(localMatrix[current]?.[j]);
      const cost = Number.isFinite(c) ? c : Infinity;
      if (cost < bestCost) {
        bestCost = cost;
        best = j;
      }
    }
    if (best == null) {
      best = [...unvisited][0];
    }
    tour.push(best);
    unvisited.delete(best);
    current = best;
  }

  const tourLen = (seq) => {
    let sum = (entryCosts[seq[0]] || 0) + (exitCosts[seq[seq.length - 1]] || 0);
    for (let i = 0; i < seq.length - 1; i += 1) {
      const v = Number(localMatrix[seq[i]]?.[seq[i + 1]]);
      sum += Number.isFinite(v) ? v : 1e6;
    }
    return sum;
  };

  let bestTour = tour;
  let bestCost = tourLen(bestTour);
  let improved = true;
  let iterations = 0;
  while (improved && iterations < 40) {
    improved = false;
    iterations += 1;
    for (let i = 0; i < n - 1; i += 1) {
      for (let k = i + 1; k < n; k += 1) {
        const candidate = [
          ...bestTour.slice(0, i),
          ...bestTour.slice(i, k + 1).reverse(),
          ...bestTour.slice(k + 1),
        ];
        const candidateCost = tourLen(candidate);
        if (candidateCost < bestCost - 1e-6) {
          bestTour = candidate;
          bestCost = candidateCost;
          improved = true;
        }
      }
    }
  }
  return bestTour;
}

/**
 * Zone-aware route optimization:
 * 1) Group stops by territory/zone
 * 2) Order zones by proximity from depot (then chain nearest next zone)
 * 3) Within each zone: nearest-neighbor + 2-opt on road/haversine costs
 * SAW rank/score fields are preserved; visit order (routeIndex) is independent.
 */
export function optimizeZoneAwareRoute({
  depot,
  stops,
  costMatrix = null,
  distanceMatrixKm = null,
  durationMatrixMin = null,
}) {
  const withCoords = [];
  const withoutCoords = [];
  for (const stop of stops || []) {
    const coords = stopCoords(stop);
    if (!coords) {
      withoutCoords.push(stop);
      continue;
    }
    withCoords.push({ ...stop, _lat: coords.lat, _lon: coords.lon });
  }

  if (!withCoords.length) {
    return sortStopsBySaw(withoutCoords).map((stop, idx) => ({
      ...stop,
      sawRank: stop.rank ?? stop.sawRank ?? null,
      sawScore: stop.score ?? stop.saw_score ?? stop.sawScore ?? null,
      routeIndex: idx + 1,
      route_sequence: idx + 1,
      legDistanceKm: null,
      legDurationMin: null,
    }));
  }

  // Fallback: single zone or no territory labels → priority-aware global order.
  const zoneKeys = new Set(withCoords.map(stopZoneKey));
  if (zoneKeys.size <= 1) {
    return optimizePriorityAwareRoute({
      depot,
      stops,
      costMatrix,
      distanceMatrixKm,
      durationMatrixMin,
    });
  }

  const fallbackMatrix = buildHaversineMatrix(depot, withCoords);
  const travelMatrix =
    Array.isArray(costMatrix) && costMatrix.length === withCoords.length + 1
      ? costMatrix
      : fallbackMatrix;
  const distMatrix =
    Array.isArray(distanceMatrixKm) && distanceMatrixKm.length === withCoords.length + 1
      ? distanceMatrixKm
      : fallbackMatrix;
  const durMatrix =
    Array.isArray(durationMatrixMin) && durationMatrixMin.length === withCoords.length + 1
      ? durationMatrixMin
      : travelMatrix;

  const groups = new Map();
  withCoords.forEach((stop, idx) => {
    const key = stopZoneKey(stop);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ stop, globalIdx: idx });
  });

  const cost = (from, to) => {
    const v = Number(travelMatrix[from]?.[to]);
    if (travelMatrix[from]?.[to] != null && Number.isFinite(v) && v >= 0) return v;
    return Number(fallbackMatrix[from]?.[to]) || 1e6;
  };
  const zoneEntry = (fromNode, zone) => Math.min(...zone.members.map((m) => cost(fromNode, m.globalIdx + 1)));
  const zoneLink = (a, b) => Math.min(...a.members.map((m) => zoneEntry(m.globalIdx + 1, b)));

  const zoneMeta = [...groups.entries()]
    .map(([key, members]) => ({ key, members }))
    .sort((a, b) => a.key.localeCompare(b.key));

  const remainingZones = [...zoneMeta];
  let orderedZones = [];
  let lastZone = null;
  while (remainingZones.length) {
    let bestAt = 0;
    let bestDist = Infinity;
    remainingZones.forEach((zone, idx) => {
      const d = lastZone ? zoneLink(lastZone, zone) : zoneEntry(0, zone);
      if (d < bestDist) {
        bestDist = d;
        bestAt = idx;
      }
    });
    [lastZone] = remainingZones.splice(bestAt, 1);
    orderedZones.push(lastZone);
  }

  const linkCache = new Map();
  const link = (a, b) => {
    const key = `${a ? a.key : 'depot'}>${b.key}`;
    if (!linkCache.has(key)) linkCache.set(key, a ? zoneLink(a, b) : zoneEntry(0, b));
    return linkCache.get(key);
  };
  const zoneOrderCost = (seq) => seq.reduce((sum, zone, idx) => sum + link(idx ? seq[idx - 1] : null, zone), 0);
  let bestZoneCost = zoneOrderCost(orderedZones);
  for (let pass = 0, improved = true; improved && pass < 20; pass += 1) {
    improved = false;
    for (let a = 0; a < orderedZones.length - 1; a += 1) {
      for (let b = a + 1; b < orderedZones.length; b += 1) {
        const candidate = [...orderedZones.slice(0, a), ...orderedZones.slice(a, b + 1).reverse(), ...orderedZones.slice(b + 1)];
        const candidateCost = zoneOrderCost(candidate);
        if (candidateCost < bestZoneCost - 1e-6) {
          orderedZones = candidate;
          bestZoneCost = candidateCost;
          improved = true;
        }
      }
    }
  }

  const orderedGlobal = [];
  orderedZones.forEach((zone, zoneIdx) => {
    const members = [...zone.members];
    if (members.length === 1) {
      orderedGlobal.push(members[0].globalIdx);
      return;
    }
    const prevNode = orderedGlobal.length ? orderedGlobal[orderedGlobal.length - 1] + 1 : 0;
    const nextZone = orderedZones[zoneIdx + 1];
    members.sort((a, b) => cost(prevNode, a.globalIdx + 1) - cost(prevNode, b.globalIdx + 1)
      || a.globalIdx - b.globalIdx);
    const localMatrix = members.map((a) => members.map((b) => (
      a.globalIdx === b.globalIdx ? 0 : cost(a.globalIdx + 1, b.globalIdx + 1)
    )));
    const entryCosts = members.map((m) => cost(prevNode, m.globalIdx + 1));
    const exitCosts = nextZone ? members.map((m) => zoneEntry(m.globalIdx + 1, nextZone)) : [];
    const localTour = nearestNeighborThen2Opt(localMatrix, entryCosts, exitCosts);
    localTour.forEach((localIdx) => orderedGlobal.push(members[localIdx].globalIdx));
  });

  let prevNode = 0;
  const orderedValid = orderedGlobal.map((globalIdx, idx) => {
    const stop = { ...withCoords[globalIdx] };
    delete stop._lat;
    delete stop._lon;
    const nodeIdx = globalIdx + 1;
    const legDistKm =
      Number.isFinite(distMatrix[prevNode]?.[nodeIdx])
        ? Math.round(distMatrix[prevNode][nodeIdx] * 10) / 10
        : null;
    const legDurMin =
      Number.isFinite(durMatrix[prevNode]?.[nodeIdx])
        ? Math.round(durMatrix[prevNode][nodeIdx] * 10) / 10
        : null;
    prevNode = nodeIdx;
    return {
      ...stop,
      sawRank: stop.rank ?? stop.sawRank ?? null,
      sawScore: stop.score ?? stop.saw_score ?? stop.sawScore ?? null,
      routeIndex: idx + 1,
      route_sequence: idx + 1,
      legDistanceKm: legDistKm,
      legDurationMin: legDurMin,
    };
  });

  const tail = sortStopsBySaw(withoutCoords).map((stop, idx) => ({
    ...stop,
    sawRank: stop.rank ?? stop.sawRank ?? null,
    sawScore: stop.score ?? stop.saw_score ?? stop.sawScore ?? null,
    routeIndex: orderedValid.length + idx + 1,
    route_sequence: orderedValid.length + idx + 1,
    legDistanceKm: null,
    legDurationMin: null,
  }));

  return [...orderedValid, ...tail];
}
