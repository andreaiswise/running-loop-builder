// Spurs: places where a route runs down a street, turns around and comes
// straight back the same way. They happen when a loop has to touch a point
// partway down a side street. Cutting the spur out leaves a connected loop,
// since the route is back where it turned off.
//
// The stretch leaving from and returning to the start is never trimmed: if
// you start on a dead-end street, you have to run out and back along it.

import { haversine } from './geo.js';

const same = (a, b) => Math.abs(a[0] - b[0]) < 1e-7 && Math.abs(a[1] - b[1]) < 1e-7;

// Near-matches: down one side of a street and back up the other.
const SIDE_BY_SIDE = 30; // meters apart, at most
const MIN_SPUR = 40;     // meters long, at least, before it's worth cutting

const bearing = (a, b) => Math.atan2((b[0] - a[0]) * Math.cos((a[1] * Math.PI) / 180), b[1] - a[1]);
function turnsAround(a, b, c) {
  let d = Math.abs(bearing(a, b) - bearing(b, c));
  if (d > Math.PI) d = 2 * Math.PI - d;
  return d > (120 * Math.PI) / 180;
}

// The point `meters` along the route from its start, given cumulative distances.
function pointAt(pts, cum, meters) {
  let i = 1;
  while (i < pts.length - 1 && cum[i] < meters) i++;
  const span = cum[i] - cum[i - 1] || 1;
  const t = Math.min(1, Math.max(0, (meters - cum[i - 1]) / span));
  return [pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * t, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * t];
}

// route: { coords, waytypes, steps, ... } (see legs.js). Returns a new route
// with spurs removed, road types and turns lined up with the new points,
// and `trimmed` set to how many points were cut.
export function trimSpurs(route) {
  // Original index of every point still in the route.
  let kept = [];
  for (let i = 0; i < route.coords.length; i++) {
    if (!kept.length || !same(route.coords[kept.at(-1)], route.coords[i])) kept.push(i);
  }
  const at = (j) => route.coords[kept[j]];

  // Cutting one spur can expose another, so repeat both checks until
  // neither finds anything.
  let anyCut = true;
  while (anyCut) {
  anyCut = false;
  let changed = true;
  while (changed) {
    changed = false;
    for (let i = 1; i < kept.length - 1; i++) {
      if (!same(at(i - 1), at(i + 1))) continue;
      // A turnaround at i. Widen while the way out and the way back match,
      // stopping short of the start and finish.
      let k = 1;
      while (i - k - 1 > 0 && i + k + 1 < kept.length - 1 && same(at(i - k - 1), at(i + k + 1))) k++;
      kept = [...kept.slice(0, i - k + 1), ...kept.slice(i + k + 1)];
      changed = anyCut = true;
      break;
    }
  }

  // Second pass: turnarounds where the way back runs alongside the way out.
  changed = true;
  while (changed) {
    changed = false;
    const pts = kept.map((o) => route.coords[o]);
    const cum = [0];
    for (let j = 1; j < pts.length; j++) cum.push(cum[j - 1] + haversine(pts[j - 1], pts[j]));
    const end = cum.at(-1);
    for (let i = 1; i < pts.length - 1; i++) {
      // Direction over 30 m either side, so a U-turn that crosses the
      // street in two steps still counts as turning around.
      if (cum[i] < 30 || cum[i] > end - 30) continue;
      if (!turnsAround(pointAt(pts, cum, cum[i] - 30), pts[i], pointAt(pts, cum, cum[i] + 30))) continue;
      let d = 0;
      while (
        cum[i] - (d + 10) > 0 && cum[i] + (d + 10) < end &&
        haversine(pointAt(pts, cum, cum[i] - (d + 10)), pointAt(pts, cum, cum[i] + (d + 10))) <= SIDE_BY_SIDE
      ) d += 10;
      if (d < MIN_SPUR) continue;
      // Cut from the last point before the way out to the first after the way back.
      let a = i; while (a > 0 && cum[a] > cum[i] - d) a--;
      let b = i; while (b < pts.length - 1 && cum[b] < cum[i] + d) b++;
      if (a <= 0 || b >= pts.length - 1) continue; // never eat into the start or finish
      kept = [...kept.slice(0, a + 1), ...kept.slice(b)];
      changed = anyCut = true;
      break;
    }
  }
  }

  const trimmed = route.coords.length - kept.length;
  if (!trimmed) return { ...route, trimmed: 0 };

  // New index for an original index: the last kept point at or before it.
  const newIndex = (o) => {
    let lo = 0, hi = kept.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (kept[mid] <= o) lo = mid; else hi = mid - 1;
    }
    return lo;
  };
  const typeAt = (o) => route.waytypes.find(([f, t]) => o >= f && o < t)?.[2];

  // Road type of each remaining stretch, merged back into ranges. Stretch
  // j to j+1 is the original stretch that arrives at kept point j+1.
  const waytypes = [];
  for (let j = 0; j < kept.length - 1; j++) {
    const t = typeAt(kept[j + 1] - 1);
    if (t === undefined) continue;
    const last = waytypes.at(-1);
    if (last && last[2] === t && last[1] === j) last[1] = j + 1;
    else waytypes.push([j, j + 1, t]);
  }

  // Keep turn instructions whose first stretch survived (so the side street
  // of a cut spur drops out), plus the final "arrive".
  const last = route.coords.length - 1;
  const survives = (o) => o >= last || kept[newIndex(o) + 1] === o + 1;
  const steps = route.steps
    .filter((s) => !s.way_points || survives(s.way_points[0]))
    .map((s) => (s.way_points ? { ...s, way_points: s.way_points.map(newIndex) } : s));

  return { ...route, coords: kept.map((o) => route.coords[o]), waytypes, steps, trimmed };
}
