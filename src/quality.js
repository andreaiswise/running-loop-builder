// Judges how runnable a loop is: does it stay on public roads and
// sidewalks, how many major roads does it cross, and how many turns does
// it take.

import { haversine, METERS_PER_MILE } from '../public/lib/geo.js';

// OpenRouteService way types.
// https://giscience.github.io/openrouteservice/api-reference/endpoints/directions/extra-info/waytype
export const WAYTYPE = {
  UNKNOWN: 0, STATE_ROAD: 1, ROAD: 2, STREET: 3, PATH: 4, TRACK: 5,
  CYCLEWAY: 6, FOOTWAY: 7, STEPS: 8, FERRY: 9, CONSTRUCTION: 10,
};

// Ways that are often private, unpaved or not really there: farm and field
// tracks, unclassified paths, steps, construction, and anything unknown.
const QUESTIONABLE = new Set([WAYTYPE.UNKNOWN, WAYTYPE.PATH, WAYTYPE.TRACK, WAYTYPE.STEPS, WAYTYPE.CONSTRUCTION]);

// Turn instruction types that count as a real turn (not slight bends).
// https://giscience.github.io/openrouteservice/api-reference/endpoints/directions/instruction-types
const TURNS = new Set([0, 1, 2, 3, 7, 9, 12, 13]); // left, right, sharp, roundabout, U-turn, keep left/right

function metersBetween(coords, from, to) {
  let m = 0;
  for (let i = from + 1; i <= to && i < coords.length; i++) m += haversine(coords[i - 1], coords[i]);
  return m;
}

// ---------- crossings ----------

// Proper crossing of two segments (touching at an end doesn't count, so a
// loop that runs along a road isn't counted as crossing it).
function segmentsCross([ax, ay], [bx, by], [cx, cy], [dx, dy]) {
  const d1 = (dx - cx) * (ay - cy) - (dy - cy) * (ax - cx);
  const d2 = (dx - cx) * (by - cy) - (dy - cy) * (bx - cx);
  const d3 = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  const d4 = (bx - ax) * (dy - ay) - (by - ay) * (dx - ax);
  return d1 * d2 < 0 && d3 * d4 < 0;
}

const CELL = 0.002; // about 200 m

// Every grid cell a segment's bounding box touches.
function cellsFor(a, b) {
  const keys = [];
  for (let x = Math.floor(Math.min(a[0], b[0]) / CELL); x <= Math.floor(Math.max(a[0], b[0]) / CELL); x++) {
    for (let y = Math.floor(Math.min(a[1], b[1]) / CELL); y <= Math.floor(Math.max(a[1], b[1]) / CELL); y++) {
      keys.push(`${x},${y}`);
    }
  }
  return keys;
}

// Where the loop crosses any of the given roads (each a list of [lon, lat]).
// Crossings within 40 m of each other count once, so a divided highway's
// two carriageways are one crossing.
export function findCrossings(coords, roads) {
  if (!roads?.length) return [];
  const grid = new Map();
  for (const road of roads) {
    for (let i = 1; i < road.length; i++) {
      const a = road[i - 1], b = road[i];
      for (const k of cellsFor(a, b)) {
        if (!grid.has(k)) grid.set(k, []);
        grid.get(k).push([a, b]);
      }
    }
  }

  const hits = [];
  for (let i = 1; i < coords.length; i++) {
    const p = coords[i - 1], q = coords[i];
    for (const k of cellsFor(p, q)) {
      for (const [a, b] of grid.get(k) || []) {
        if (segmentsCross(p, q, a, b)) {
          const mid = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
          if (!hits.some((h) => haversine(h, mid) < 40)) hits.push(mid);
        }
      }
    }
  }
  return hits;
}

// ---------- the whole loop ----------

// waytypes: [[fromIndex, toIndex, type], ...] from OpenRouteService
// steps:    turn instructions, each with a numeric type
export function analyze({ coords, waytypes = [], steps = [] }, majorRoads) {
  const questionable = [];
  let questionableMeters = 0;
  let stateRoadMeters = 0;
  for (const [from, to, type] of waytypes) {
    const m = metersBetween(coords, from, to);
    if (QUESTIONABLE.has(type)) {
      questionable.push([from, to]);
      questionableMeters += m;
    }
    if (type === WAYTYPE.STATE_ROAD) stateRoadMeters += m;
  }
  return {
    turns: steps.filter((s) => TURNS.has(s.type)).length,
    questionable,                       // index ranges to mark on the map
    questionableMiles: questionableMeters / METERS_PER_MILE,
    stateRoadMiles: stateRoadMeters / METERS_PER_MILE,
    crossings: majorRoads ? findCrossings(coords, majorRoads) : null, // null = couldn't check
  };
}

// Lower is better. Staying on public roads matters most, then not
// crossing or running along major roads, then fewer turns.
export function qualityPenalty(q) {
  return (
    q.questionableMiles * 60 +
    q.stateRoadMiles * 20 +
    (q.crossings?.length || 0) * 8 +
    q.turns * 0.5
  );
}

export function isClean(q) {
  return q.questionableMiles < 0.03 && q.stateRoadMiles < 0.06 && (q.crossings?.length || 0) === 0;
}
