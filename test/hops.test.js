import { test } from 'node:test';
import assert from 'node:assert/strict';
import { straightenHops } from '../public/lib/hops.js';
import { findCrossings } from '../public/lib/quality.js';

// Made-up streets on a blank grid. Points are given in meters east/north
// of an arbitrary origin and filled in every 10 m, like a real route.
const LAT0 = 40, LON0 = -100;
const toLonLat = ([x, y]) => [LON0 + x / (111320 * Math.cos((LAT0 * Math.PI) / 180)), LAT0 + y / 110540];
const toXY = ([lon, lat]) => [(lon - LON0) * 111320 * Math.cos((LAT0 * Math.PI) / 180), (lat - LAT0) * 110540];

function path(corners) {
  const out = [corners[0]];
  for (let k = 1; k < corners.length; k++) {
    const [ax, ay] = corners[k - 1], [bx, by] = corners[k];
    const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / 10));
    for (let s = 1; s <= steps; s++) out.push([ax + ((bx - ax) * s) / steps, ay + ((by - ay) * s) / steps]);
  }
  return out;
}
const route = (corners, extra = {}) => {
  const coords = path(corners).map(toLonLat);
  return { coords, waytypes: [[0, coords.length - 1, 3]], steps: [], crossings: null, ...extra };
};

// Direction changes sharper than 25 degrees, signed.
function sharpTurns(coords) {
  const xy = coords.map(toXY);
  const h = (a, b) => (Math.atan2(b[0] - a[0], b[1] - a[1]) * 180) / Math.PI;
  const out = [];
  for (let i = 1; i < xy.length - 1; i++) {
    const d = ((h(xy[i], xy[i + 1]) - h(xy[i - 1], xy[i]) + 540) % 360) - 180;
    if (Math.abs(d) > 25) out.push(Math.round(d));
  }
  return out;
}
const bothWays = (turns) => turns.some((t) => t > 0) && turns.some((t) => t < 0);

function farthestFrom(original, cleaned) {
  const a = original.map(toXY), b = cleaned.map(toXY);
  const seg = (p, s, e) => {
    const dx = e[0] - s[0], dy = e[1] - s[1], len = dx * dx + dy * dy;
    const t = len ? Math.max(0, Math.min(1, ((p[0] - s[0]) * dx + (p[1] - s[1]) * dy) / len)) : 0;
    return Math.hypot(p[0] - s[0] - t * dx, p[1] - s[1] - t * dy);
  };
  return Math.max(...b.map((p) => Math.min(...a.slice(1).map((e, k) => seg(p, a[k], e)))));
}

test('a switch to the other sidewalk becomes a straight line', () => {
  // North on the west side, cross 20 m, carry on north on the east side.
  const r = route([[0, 0], [0, 150], [20, 155], [20, 300]]);
  const out = straightenHops(r);
  assert.equal(out.straightened, 1);
  assert.ok(!bothWays(sharpTurns(out.coords)), `still sidesteps: ${sharpTurns(out.coords)}`);
  assert.ok(farthestFrom(r.coords, out.coords) < 1, 'new points must come from the original route');
});

test('a small jog through an offset crosswalk disappears', () => {
  const r = route([[0, 0], [0, 150], [6, 150], [6, 158], [0, 158], [0, 300]]);
  const out = straightenHops(r);
  assert.ok(out.straightened >= 1);
  assert.deepEqual(sharpTurns(out.coords), []);
});

test('a jog at a corner becomes one turn', () => {
  // North, sidestep west to a crosswalk, then turn east.
  const r = route([[0, 0], [0, 150], [-6, 150], [-6, 158], [150, 158]]);
  const out = straightenHops(r);
  const turns = sharpTurns(out.coords);
  assert.ok(out.straightened >= 1);
  assert.ok(!bothWays(turns), `still jogs: ${turns}`);
  assert.ok(turns.length >= 1 && turns.length <= 2, `expected one turn, got ${turns}`);
});

test('a plain turn is left alone', () => {
  const r = route([[0, 0], [0, 200], [200, 200]]);
  const out = straightenHops(r);
  assert.equal(out.straightened, 0);
  assert.deepEqual(out.coords, r.coords);
});

test('a smooth bend is left alone', () => {
  const arc = [];
  for (let a = 0; a <= 90; a += 10) arc.push([100 - 100 * Math.cos((a * Math.PI) / 180), 100 * Math.sin((a * Math.PI) / 180)]);
  const r = route([[0, -100], ...arc, [300, 100]]);
  assert.equal(straightenHops(r).straightened, 0);
});

test('a real side street between two pieces of the same street stays', () => {
  // Oak St ends at Elm St; the route takes Elm for 20 m and picks Oak up again.
  const r = route([[0, 0], [0, 150], [20, 150], [20, 300]]);
  const coords = r.coords;
  const at = (y) => coords.findIndex((p) => Math.abs(toXY(p)[1] - y) < 0.01);
  r.steps = [
    { type: 11, name: 'Oak St', way_points: [0, at(150)] },
    { type: 1, name: 'Elm St', way_points: [at(150), at(150) + 2] },
    { type: 0, name: 'Oak St', way_points: [at(150) + 2, coords.length - 1] },
    { type: 10, name: '-', way_points: [coords.length - 1, coords.length - 1] },
  ];
  assert.equal(straightenHops(r).straightened, 0);
});

test('a sidewalk switch along one named street is folded, and its crosswalk instruction drops out', () => {
  const r = route([[0, 0], [0, 150], [20, 155], [20, 300]]);
  const n = r.coords.length;
  const cross = r.coords.findIndex((p) => toXY(p)[1] > 150.5);
  r.steps = [
    { type: 11, name: 'Main St', way_points: [0, cross - 1] },
    { type: 0, name: '-', way_points: [cross - 1, cross] },
    { type: 1, name: 'Main St', way_points: [cross, n - 1] },
    { type: 10, name: '-', way_points: [n - 1, n - 1] },
  ];
  const out = straightenHops(r);
  assert.equal(out.straightened, 1);
  assert.deepEqual(out.steps.map((s) => s.name), ['Main St', 'Main St', '-']);
  const last = out.coords.length - 1;
  for (const s of out.steps) for (const w of s.way_points) assert.ok(w >= 0 && w <= last);
  assert.equal(out.waytypes[0][0], 0);
  assert.equal(out.waytypes.at(-1)[1], last);
});

test('the start and finish never move', () => {
  const r = route([[0, 0], [0, 150], [20, 155], [20, 300], [200, 300], [200, 0], [0, 0]]);
  const out = straightenHops(r);
  assert.deepEqual(out.coords[0], r.coords[0]);
  assert.deepEqual(out.coords.at(-1), r.coords.at(-1));
});

test('cleaning a cleaned route changes nothing', () => {
  const r = route([[0, 0], [0, 150], [20, 155], [20, 400], [26, 400], [26, 408], [20, 408], [20, 600]]);
  const once = straightenHops(r);
  assert.ok(once.straightened >= 2);
  assert.equal(straightenHops(once).straightened, 0);
});

test('running alongside a road is not a crossing; cutting across it is', () => {
  const road = path([[10, -500], [10, 500]]).map(toLonLat);
  // A straightened sidestep drifts over the center line at a shallow angle.
  const drift = path([[0, 0], [20, 80]]).map(toLonLat);
  assert.equal(findCrossings(drift, [road]).length, 0);
  const across = path([[-55, 3], [45, 3]]).map(toLonLat);
  assert.equal(findCrossings(across, [road]).length, 1);
});
