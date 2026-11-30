import { test } from 'node:test';
import assert from 'node:assert/strict';
import { markSidewalks, analyze, WITH_SIDEWALK, WAYTYPE } from '../public/lib/quality.js';
import { hasSidewalkTag } from '../src/overpass.js';
import { routeThrough } from '../src/ors.js';
import { fakeFetch, fakeRouteThrough, DEMO_START } from './helpers.js';

// Made-up roads on a blank grid, in meters east/north of an arbitrary origin.
const LAT0 = 40, LON0 = -100;
const ll = ([x, y]) => [LON0 + x / (111320 * Math.cos((LAT0 * Math.PI) / 180)), LAT0 + y / 110540];
const line = (from, to, step = 10) => {
  const n = Math.round(Math.hypot(to[0] - from[0], to[1] - from[1]) / step);
  return Array.from({ length: n + 1 }, (_, k) => ll([from[0] + ((to[0] - from[0]) * k) / n, from[1] + ((to[1] - from[1]) * k) / n]));
};
// A route straight east for 1 km along a busy road with no sidewalk drawn.
const busyRoute = (type = WAYTYPE.ROAD) => {
  const coords = line([0, 0], [1000, 0]);
  return { coords, waytypes: [[0, coords.length - 1, type]], steps: [] };
};

test('a busy road tagged with sidewalks no longer counts as "no sidewalk"', () => {
  const road = line([-50, 3], [1050, 3]); // the road's center line, a few meters off the route
  const q = analyze(markSidewalks(busyRoute(), [road]), null);
  assert.equal(q.noSidewalkMiles, 0);
  assert.deepEqual(q.noSidewalk, []);
});

test('only the stretch along the tagged road is cleared', () => {
  const road = line([0, 0], [500, 0]); // tagged for the first half only
  const before = analyze(busyRoute(), null).noSidewalkMiles;
  const after = analyze(markSidewalks(busyRoute(), [road]), null).noSidewalkMiles;
  assert.ok(Math.abs(after - before / 2) < 0.02, `${after} vs half of ${before}`);
});

test('a tagged road that crosses the route, or runs far off, clears nothing', () => {
  const across = line([500, -300], [500, 300]);
  const far = line([0, 60], [1000, 60]);
  const q = analyze(markSidewalks(busyRoute(), [across, far]), null);
  assert.equal(q.noSidewalkMiles, analyze(busyRoute(), null).noSidewalkMiles);
});

test('a state road with sidewalks is still a state road', () => {
  const road = line([0, 0], [1000, 0]);
  const q = analyze(markSidewalks(busyRoute(WAYTYPE.STATE_ROAD), [road]), null);
  assert.equal(q.noSidewalkMiles, 0);
  assert.ok(q.stateRoadMiles > 0.6);
});

test('quiet streets and paths keep their types', () => {
  const coords = line([0, 0], [1000, 0]);
  const route = { coords, waytypes: [[0, 50, WAYTYPE.STREET], [50, coords.length - 1, WAYTYPE.FOOTWAY]], steps: [] };
  assert.deepEqual(markSidewalks(route, [line([0, 0], [1000, 0])]).waytypes, route.waytypes);
});

test('no map data, no change', () => {
  const r = busyRoute();
  assert.equal(markSidewalks(r, null), r);
  assert.equal(markSidewalks(r, []), r);
});

test('reads the ways OpenStreetMap records sidewalks', () => {
  assert.ok(hasSidewalkTag({ sidewalk: 'both' }));
  assert.ok(hasSidewalkTag({ sidewalk: 'right' }));
  assert.ok(hasSidewalkTag({ sidewalk: 'separate' }));
  assert.ok(hasSidewalkTag({ 'sidewalk:left': 'yes', 'sidewalk:right': 'no' }));
  assert.ok(!hasSidewalkTag({ sidewalk: 'no' }));
  assert.ok(!hasSidewalkTag({ sidewalk: 'none' }));
  assert.ok(!hasSidewalkTag({ 'sidewalk:both': 'no' }));
  assert.ok(!hasSidewalkTag({}));
});

test('a drawn path along a sidewalk-tagged road is not marked red', async () => {
  const points = [DEMO_START, [DEMO_START[0] + 0.01, DEMO_START[1]]];
  const typeAt = () => WAYTYPE.ROAD;
  const tagged = fakeRouteThrough(points, { typeAt });
  const roadLine = (await tagged.json()).features[0].geometry.coordinates;
  const { impl, overpassCalls } = fakeFetch({ typeAt, sidewalkRoads: [roadLine] });
  const route = await routeThrough({ apiKey: 'k', points, fetchImpl: impl });
  assert.ok(overpassCalls.some((q) => q.includes('sidewalk')), 'asks for sidewalk tags');
  assert.ok(route.waytypes.every(([, , t]) => t === WAYTYPE.ROAD + WITH_SIDEWALK), JSON.stringify(route.waytypes));
  assert.equal(analyze(route, null).noSidewalkMiles, 0);
});
