// Judges how runnable a loop is: does it stay on public roads and
// sidewalks, how many major roads does it cross, and how many turns does
// it take.

import { haversine, METERS_PER_MILE } from './geo.js';

// OpenRouteService way types.
// https://giscience.github.io/openrouteservice/api-reference/endpoints/directions/extra-info/waytype
export const WAYTYPE = {
  UNKNOWN: 0, STATE_ROAD: 1, ROAD: 2, STREET: 3, PATH: 4, TRACK: 5,
  CYCLEWAY: 6, FOOTWAY: 7, STEPS: 8, FERRY: 9, CONSTRUCTION: 10,
};

// Ways that are often private, unpaved or not really there: farm and field
// tracks, unclassified paths, steps, construction, and anything unknown.
const QUESTIONABLE = new Set([WAYTYPE.UNKNOWN, WAYTYPE.PATH, WAYTYPE.TRACK, WAYTYPE.STEPS, WAYTYPE.CONSTRUCTION]);

// Roads with traffic where a runner needs a sidewalk: state roads plus
// county and through roads. When OpenStreetMap maps a sidewalk as its own
// path, the router uses it and the stretch shows as a footway instead, so
// a stretch on one of these road types usually means no mapped sidewalk.
const NEEDS_SIDEWALK = new Set([WAYTYPE.STATE_ROAD, WAYTYPE.ROAD]);

// The same two road types, on a stretch where OpenStreetMap tags the road as
// having sidewalks (see markSidewalks). Our own codes, past OpenRouteService's.
export const WITH_SIDEWALK = 100;
const isStateRoad = (type) => type === WAYTYPE.STATE_ROAD || type === WAYTYPE.STATE_ROAD + WITH_SIDEWALK;

// Instruction type 6 is "straight".
// https://giscience.github.io/openrouteservice/api-reference/endpoints/directions/instruction-types
const NOT_A_TURN = new Set([6]); // straight on, e.g. a street that changes name
const unnamed = (name) => !name || name === '-' || /^(footway|sidewalk|crossing|path)$/i.test(name);

// Turns a runner actually makes: moving from one named street onto a
// different one. OpenRouteService also gives instructions for every hop
// between sidewalk pieces and crosswalks along the same street; those are
// skipped, so running straight down a street with sidewalks counts as zero.
export function countTurns(steps) {
  let current = null;
  let turns = 0;
  for (const step of steps) {
    if (unnamed(step.name)) continue;
    if (current !== null && step.name !== current && !NOT_A_TURN.has(step.type)) turns++;
    current = step.name;
  }
  return turns;
}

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

// Angle between two segments, 0 to 90 degrees, ignoring direction.
function angleBetween(p, q, a, b) {
  const k = Math.cos((p[1] * Math.PI) / 180);
  const h1 = Math.atan2((q[0] - p[0]) * k, q[1] - p[1]);
  const h2 = Math.atan2((b[0] - a[0]) * k, b[1] - a[1]);
  let d = Math.abs(h1 - h2) % Math.PI;
  if (d > Math.PI / 2) d = Math.PI - d;
  return (d * 180) / Math.PI;
}
// Running alongside a road and drifting over its center line (a straightened
// sidestep does this) isn't crossing it. A real crossing cuts across.
const MIN_CROSSING_ANGLE = 30;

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
        if (segmentsCross(p, q, a, b) && angleBetween(p, q, a, b) >= MIN_CROSSING_ANGLE) {
          const mid = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
          if (!hits.some((h) => haversine(h, mid) < 40)) hits.push(mid);
        }
      }
    }
  }
  return hits;
}

// ---------- running the same stretch twice ----------

// Meters of the loop that retrace street already covered (out-and-back
// spurs, lollipops). Routes share exact points on the same street, so a
// repeated piece shows up as the same pair of points, in either direction.
export function repeatedMeters(coords) {
  const seen = new Set();
  let m = 0;
  const key = (p) => `${p[0].toFixed(5)},${p[1].toFixed(5)}`;
  for (let i = 1; i < coords.length; i++) {
    const a = key(coords[i - 1]), b = key(coords[i]);
    if (a === b) continue;
    const k = a < b ? `${a}|${b}` : `${b}|${a}`;
    if (seen.has(k)) m += haversine(coords[i - 1], coords[i]);
    else seen.add(k);
  }
  return m;
}

// ---------- the whole loop ----------

// waytypes: [[fromIndex, toIndex, type], ...] from OpenRouteService
// steps:    turn instructions, each with a numeric type
export function analyze({ coords, waytypes = [], steps = [] }, majorRoads) {
  const questionable = [];
  const noSidewalk = [];
  let questionableMeters = 0;
  let noSidewalkMeters = 0;
  let stateRoadMeters = 0;
  for (const [from, to, type] of waytypes) {
    const m = metersBetween(coords, from, to);
    if (QUESTIONABLE.has(type)) {
      questionable.push([from, to]);
      questionableMeters += m;
    }
    if (NEEDS_SIDEWALK.has(type)) {
      noSidewalk.push([from, to]);
      noSidewalkMeters += m;
    }
    if (isStateRoad(type)) stateRoadMeters += m; // busy either way
  }
  return {
    miles: metersBetween(coords, 0, coords.length - 1) / METERS_PER_MILE,
    turns: countTurns(steps),
    questionable,                       // index ranges to mark on the map
    questionableMiles: questionableMeters / METERS_PER_MILE,
    noSidewalk,                         // index ranges to mark on the map
    noSidewalkMiles: noSidewalkMeters / METERS_PER_MILE,
    stateRoadMiles: stateRoadMeters / METERS_PER_MILE,
    repeatedMiles: repeatedMeters(coords) / METERS_PER_MILE,
    crossings: majorRoads ? findCrossings(coords, majorRoads) : null, // null = couldn't check
  };
}

// About two turns a mile is a reasonable loop; past that, each turn costs more.
const easyTurns = (q) => Math.max(4, 2 * (q.miles || 0));

// Lower is better. Staying on public roads and off busy roads without
// sidewalks matters most, then major-road crossings, then turns.
export function qualityPenalty(q) {
  const extraTurns = Math.max(0, q.turns - easyTurns(q));
  return (
    q.questionableMiles * 60 +
    q.noSidewalkMiles * 50 +
    q.stateRoadMiles * 30 +
    (q.crossings?.length || 0) * 8 +
    (q.repeatedMiles || 0) * 12 +
    q.turns * 0.3 +
    extraTurns * 2
  );
}

export function isClean(q) {
  return (
    q.questionableMiles < 0.03 &&
    q.noSidewalkMiles < 0.06 &&
    (q.crossings?.length || 0) === 0 &&
    (q.repeatedMiles || 0) < 0.15 &&
    q.turns <= easyTurns(q)
  );
}

// ---------- sidewalks the map tags but doesn't draw ----------

// Many busier roads have sidewalks that OpenStreetMap records only as a tag
// on the road ("sidewalk=both"), not as paths of their own. The router then
// runs the loop down the road itself, and its road type alone would mark the
// stretch "no sidewalk". Here, each stretch of such a road type that runs
// along a road tagged with sidewalks gets WITH_SIDEWALK added to its type.
// sidewalked: [[lon, lat], ...] lines of the tagged roads.
const NEAR = 20; // meters from a tagged road's center line
const ALONG = 35; // degrees: running the same way as the road
export function markSidewalks(route, sidewalked) {
  if (!sidewalked?.length || !route.waytypes?.length) return route;
  const { coords } = route;
  const lat0 = coords[0][1];
  const k = Math.cos((lat0 * Math.PI) / 180);
  const xy = ([lon, lat]) => [lon * 111320 * k, lat * 110540];
  // Grid of the tagged roads' segments, 100 m cells.
  const G = 100, grid = new Map();
  for (const line of sidewalked) {
    for (let i = 1; i < line.length; i++) {
      const a = xy(line[i - 1]), b = xy(line[i]);
      for (let x = Math.floor((Math.min(a[0], b[0]) - NEAR) / G); x <= Math.floor((Math.max(a[0], b[0]) + NEAR) / G); x++) {
        for (let y = Math.floor((Math.min(a[1], b[1]) - NEAR) / G); y <= Math.floor((Math.max(a[1], b[1]) + NEAR) / G); y++) {
          const key = `${x},${y}`;
          if (!grid.has(key)) grid.set(key, []);
          grid.get(key).push([a, b]);
        }
      }
    }
  }
  const angle = (p, q, a, b) => {
    let d = Math.abs(Math.atan2(q[1] - p[1], q[0] - p[0]) - Math.atan2(b[1] - a[1], b[0] - a[0])) % Math.PI;
    if (d > Math.PI / 2) d = Math.PI - d;
    return (d * 180) / Math.PI;
  };
  const dist = (p, a, b) => {
    const dx = b[0] - a[0], dy = b[1] - a[1], len = dx * dx + dy * dy;
    const t = len ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len)) : 0;
    return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
  };
  const along = (i) => {
    const p = xy(coords[i]), q = xy(coords[i + 1]);
    if (Math.hypot(q[0] - p[0], q[1] - p[1]) < 0.5) return true;
    const mid = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
    const cell = grid.get(`${Math.floor(mid[0] / G)},${Math.floor(mid[1] / G)}`) || [];
    return cell.some(([a, b]) => dist(mid, a, b) <= NEAR && angle(p, q, a, b) <= ALONG);
  };
  const out = [];
  const push = (f, t, type) => {
    const last = out.at(-1);
    if (last && last[2] === type && last[1] === f) last[1] = t;
    else out.push([f, t, type]);
  };
  for (const [from, to, type] of route.waytypes) {
    if (!NEEDS_SIDEWALK.has(type)) { push(from, to, type); continue; }
    for (let i = from; i < to; i++) push(i, i + 1, along(i) ? type + WITH_SIDEWALK : type);
  }
  return { ...route, waytypes: out };
}

// Meters of `route` that run along `other` (both [[lon, lat], ...]): each
// stretch whose middle lies within 20 m of `other`, heading along it.
export function overlapMeters(route, other) {
  if (!other?.length || route.length < 2) return 0;
  const k = Math.cos((route[0][1] * Math.PI) / 180);
  const xy = ([lon, lat]) => [lon * 111320 * k, lat * 110540];
  const G = 100, grid = new Map();
  for (let i = 1; i < other.length; i++) {
    const a = xy(other[i - 1]), b = xy(other[i]);
    for (let x = Math.floor((Math.min(a[0], b[0]) - 20) / G); x <= Math.floor((Math.max(a[0], b[0]) + 20) / G); x++) {
      for (let y = Math.floor((Math.min(a[1], b[1]) - 20) / G); y <= Math.floor((Math.max(a[1], b[1]) + 20) / G); y++) {
        const key = `${x},${y}`;
        if (!grid.has(key)) grid.set(key, []);
        grid.get(key).push([a, b]);
      }
    }
  }
  let m = 0;
  for (let i = 1; i < route.length; i++) {
    const p = xy(route[i - 1]), q = xy(route[i]);
    const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (len < 0.5) continue;
    const mid = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
    const near = (grid.get(`${Math.floor(mid[0] / G)},${Math.floor(mid[1] / G)}`) || []).some(([a, b]) => {
      const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy;
      const t = l2 ? Math.max(0, Math.min(1, ((mid[0] - a[0]) * dx + (mid[1] - a[1]) * dy) / l2)) : 0;
      if (Math.hypot(mid[0] - a[0] - t * dx, mid[1] - a[1] - t * dy) > 20) return false;
      let d = Math.abs(Math.atan2(q[1] - p[1], q[0] - p[0]) - Math.atan2(dy, dx)) % Math.PI;
      if (d > Math.PI / 2) d = Math.PI - d;
      return d < (35 * Math.PI) / 180;
    });
    if (near) m += len;
  }
  return m;
}
