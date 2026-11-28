// Making loop candidates ourselves, instead of OpenRouteService's random
// round trips: for each compass direction, lay a simple shape (a triangle or
// a four-sided loop) out from the start, move each corner onto the nearest
// cluster of residential streets, and route through the corners. Every
// direction gets tried, so the side of town with neighborhoods is always in
// the running, and the corners pull routes through those neighborhoods.

import { haversine } from '../public/lib/geo.js';

// Shapes, as corners: [bearing offset in degrees, distance as a share of
// the shape's size]. Start and finish are the loop's start point.
export const SHAPES = {
  triangle: [[-30, 1], [30, 1]],
  four: [[-50, 0.8], [0, 1.15], [50, 0.8]],
};

const R = 6371008.8;
const toRad = (d) => (d * Math.PI) / 180;
const toDeg = (r) => (r * 180) / Math.PI;

// The point `meters` away from `from` on compass bearing `degrees`.
export function offset([lon, lat], degrees, meters) {
  const b = toRad(degrees), d = meters / R, la = toRad(lat), lo = toRad(lon);
  const la2 = Math.asin(Math.sin(la) * Math.cos(d) + Math.cos(la) * Math.sin(d) * Math.cos(b));
  const lo2 = lo + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(la), Math.cos(d) - Math.sin(la) * Math.sin(la2));
  return [toDeg(lo2), toDeg(la2)];
}

// Straight-line length of a shape of size 1 km, used to pick a starting size.
function unitPerimeter(shape) {
  const start = [0, 45];
  const pts = [start, ...shape.map(([b, f]) => offset(start, b, 1000 * f)), start];
  let m = 0;
  for (let i = 1; i < pts.length; i++) m += haversine(pts[i - 1], pts[i]);
  return m / 1000;
}

// Streets wander, so a route is longer than the straight lines between its
// corners. This is the first guess; each loop's own ratio corrects it.
export const DETOUR = 1.3;

// Shape size in meters for a target loop length.
export function sizeFor(shapeName, targetMeters) {
  return targetMeters / DETOUR / unitPerimeter(SHAPES[shapeName]);
}

// ---------- residential streets ----------

const CELL = 0.003; // about 300 m

// Counts residential streets per grid cell, so a corner can be moved toward
// where neighborhoods are densest.
export function densityIndex(centers) {
  const cells = new Map();
  for (const c of centers || []) {
    const k = `${Math.floor(c[0] / CELL)},${Math.floor(c[1] / CELL)}`;
    if (!cells.has(k)) cells.set(k, []);
    cells.get(k).push(c);
  }
  const countNear = ([x, y]) => {
    let n = 0;
    const cx = Math.floor(x / CELL), cy = Math.floor(y / CELL);
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) n += cells.get(`${cx + i},${cy + j}`)?.length || 0;
    return n;
  };
  return { cells, countNear, empty: !centers?.length };
}

// Move a corner onto a residential street near where the shape put it,
// favoring streets in dense neighborhoods. Without data, keep the corner.
export function snapCorner(p, index, searchMeters) {
  if (index.empty) return p;
  const reach = Math.ceil(searchMeters / 1000 / (CELL * 111)) + 1;
  const cx = Math.floor(p[0] / CELL), cy = Math.floor(p[1] / CELL);
  let best = null, bestScore = -Infinity;
  for (let i = -reach; i <= reach; i++) {
    for (let j = -reach; j <= reach; j++) {
      for (const c of index.cells.get(`${cx + i},${cy + j}`) || []) {
        const d = haversine(p, c);
        if (d > searchMeters) continue;
        const score = Math.log(1 + index.countNear(c)) - 1.5 * (d / searchMeters);
        if (score > bestScore) { bestScore = score; best = c; }
      }
    }
  }
  return best || p;
}

// Corners for one candidate loop.
export function corners({ start, heading, shape, size, index }) {
  return SHAPES[shape].map(([b, f]) => {
    const raw = offset(start, heading + b, size * f);
    return snapCorner(raw, index, Math.max(250, size * f * 0.35));
  });
}
