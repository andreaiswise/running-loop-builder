// Editing a loop: the loop is cut into legs between handles. Dragging a
// handle reroutes only the two legs that touch it, so the rest of the loop
// stays exactly as it was.
//
// A route here is { coords, waytypes, steps, crossings }:
//   coords     [[lon, lat], ...]
//   waytypes   [[fromIndex, toIndex, type], ...]   (OpenRouteService way types)
//   steps      [{ type, name, way_points: [from, to] }, ...]
//   crossings  [[lon, lat], ...] or null if they couldn't be checked

import { haversine } from './geo.js';
import { analyze } from './quality.js';

const nearestIndex = (coords, p, from = 0, to = coords.length - 1) => {
  let best = from, bestD = Infinity;
  for (let i = from; i <= to; i++) {
    const d = haversine(coords[i], p);
    if (d < bestD) { best = i; bestD = d; }
  }
  return best;
};

// Cut a route at the given coordinate indices (first must be 0, last the end).
export function cutAt(route, cuts) {
  const legs = [];
  for (let j = 0; j < cuts.length - 1; j++) {
    const a = cuts[j], b = cuts[j + 1];
    legs.push({
      coords: route.coords.slice(a, b + 1),
      waytypes: route.waytypes
        .filter(([f, t]) => t > a && f < b)
        .map(([f, t, type]) => [Math.max(f, a) - a, Math.min(t, b) - a, type]),
      steps: route.steps
        .filter((s, k) => {
          const f = s.way_points?.[0] ?? 0;
          return (f >= a && f < b) || (j === cuts.length - 2 && f === b && k === route.steps.length - 1);
        })
        .map((s) => ({ ...s, way_points: s.way_points ? s.way_points.map((w) => Math.min(Math.max(w, a), b) - a) : [0, 0] })),
      crossings: route.crossings === null
        ? null
        : (route.crossings || []).filter((c) => {
            const i = nearestIndex(route.coords, c);
            return i >= a && (i < b || (j === cuts.length - 2 && i === b));
          }),
    });
  }
  return legs;
}

// Handles about every 0.4 miles, between 6 and 14 of them.
export function splitIntoLegs(route) {
  const n = route.coords.length;
  const cum = [0];
  for (let i = 1; i < n; i++) cum.push(cum[i - 1] + haversine(route.coords[i - 1], route.coords[i]));
  const total = cum[n - 1];
  const count = Math.min(14, Math.max(6, Math.round(total / 1609.344 / 0.4)));
  const cuts = [0];
  for (let k = 1; k < count; k++) {
    const want = (total * k) / count;
    let i = cuts.at(-1) + 1;
    while (i < n - 1 && cum[i] < want) i++;
    if (i > cuts.at(-1) && i < n - 1) cuts.push(i);
  }
  cuts.push(n - 1);
  return cutAt(route, cuts);
}

// A route from the server for a few points, cut where it passes each point.
export function legsFromRoute(route) {
  return cutAt(route, route.wayPoints);
}

// Put legs back together into one route.
export function joinLegs(legs) {
  const route = { coords: [], waytypes: [], steps: [], crossings: [] };
  for (const leg of legs) {
    const offset = Math.max(0, route.coords.length - 1);
    route.coords.push(...(route.coords.length ? leg.coords.slice(1) : leg.coords));
    route.waytypes.push(...leg.waytypes.map(([f, t, type]) => [f + offset, t + offset, type]));
    route.steps.push(...leg.steps.map((s) => ({ ...s, way_points: s.way_points.map((w) => w + offset) })));
    if (leg.crossings === null || route.crossings === null) route.crossings = null;
    else route.crossings.push(...leg.crossings);
  }
  return route;
}

// Run the loop the other way, keeping road types and turns lined up.
export function flipRoute(route) {
  const last = route.coords.length - 1;
  return {
    coords: [...route.coords].reverse(),
    waytypes: route.waytypes.map(([f, t, type]) => [last - t, last - f, type]).reverse(),
    steps: route.steps.map((s) => ({ ...s, way_points: s.way_points ? s.way_points.map((w) => last - w).reverse() : s.way_points })).reverse(),
    crossings: route.crossings,
  };
}

// Same shape as the quality the server sends with a new loop.
export function summarize(route) {
  const q = analyze(route, null);
  return {
    turns: q.turns,
    crossings: route.crossings,
    questionable: q.questionable,
    questionableMiles: Number(q.questionableMiles.toFixed(2)),
    noSidewalk: q.noSidewalk,
    noSidewalkMiles: Number(q.noSidewalkMiles.toFixed(2)),
    stateRoadMiles: Number(q.stateRoadMiles.toFixed(2)),
    repeatedMiles: Number(q.repeatedMiles.toFixed(2)),
    miles: Number(q.miles.toFixed(2)),
  };
}
