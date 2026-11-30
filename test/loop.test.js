import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findLoop, searchAddress, routeThrough, withRoadData } from '../src/ors.js';
import { direction, reverseLoop, METERS_PER_MILE } from '../public/lib/geo.js';
import { toGpx } from '../public/lib/gpx.js';
import { DEMO_START, fakeFetch } from './helpers.js';
import { splitState } from '../src/states.js';
import loopHandler from '../api/loop.js';
import unlockHandler from '../api/unlock.js';

const opts = (fetchImpl, miles = 6) => ({ apiKey: 'k', start: DEMO_START, miles, startSeed: 0, fetchImpl });
const [LON, LAT] = DEMO_START;
const bearingOf = ([lon, lat]) => (Math.atan2((lon - LON) * Math.cos((LAT * Math.PI) / 180), lat - LAT) * 180) / Math.PI;
const centroid = (coords) => coords.reduce((a, c) => [a[0] + c[0] / coords.length, a[1] + c[1] / coords.length], [0, 0]);

// --- where loops go ---

test('tries loops in every compass direction', async () => {
  const { impl, calls } = fakeFetch();
  await findLoop(opts(impl));
  const octants = new Set(calls.map((c) => {
    const [a, b] = [c.coordinates[1], c.coordinates.at(-2)];
    const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    return Math.round(((bearingOf(mid) + 360) % 360) / 45) % 8;
  }));
  assert.equal(octants.size, 8, [...octants].join());
});

test('every candidate starts and finishes at the start point', async () => {
  const { impl, calls } = fakeFetch();
  await findLoop(opts(impl));
  for (const c of calls) {
    assert.deepEqual(c.coordinates[0], DEMO_START);
    assert.deepEqual(c.coordinates.at(-1), DEMO_START);
  }
});

test('heads for the neighborhoods when busy roads lie the other way', async () => {
  // North of the start: busy roads with no sidewalk. South: residential.
  const typeAt = (lon, lat) => (lat > LAT + 0.004 ? 2 : 3);
  const { impl } = fakeFetch({ typeAt });
  const loop = await findLoop(opts(impl, 5));
  assert.ok(centroid(loop.coords)[1] < LAT, 'loop should sit south of the start');
  assert.equal(loop.quality.noSidewalkMiles, 0);
});

test('stays off farm tracks when there is a cleaner direction', async () => {
  const typeAt = (lon) => (lon > LON + 0.004 ? 5 : 3); // tracks to the east
  const { impl } = fakeFetch({ typeAt });
  const loop = await findLoop(opts(impl, 5));
  assert.equal(loop.quality.questionableMiles, 0);
});

test('puts corners on residential streets', async () => {
  // A dense cluster of residential streets about a mile southwest.
  const cluster = Array.from({ length: 40 }, (_, i) => [LON - 0.02 + (i % 8) * 0.0008, LAT - 0.015 + Math.floor(i / 8) * 0.0008]);
  const { impl, calls } = fakeFetch({ residential: cluster });
  await findLoop(opts(impl, 5));
  const asked = calls.flatMap((c) => c.coordinates.slice(1, -1));
  assert.ok(asked.some((p) => cluster.some((r) => r[0] === p[0] && r[1] === p[1])));
});

test('never returns a loop with out-and-back spurs', async () => {
  const { impl } = fakeFetch({ spurs: true });
  const loop = await findLoop(opts(impl, 4));
  assert.equal(loop.quality.repeatedMiles, 0);
  assert.equal(loop.withinTolerance, true, `got ${loop.miles}`);
});

test('resizes loops until one hits the distance', async () => {
  const { impl, calls } = fakeFetch({ distanceFactor: 1.7 }); // streets much twistier than the first guess
  const loop = await findLoop(opts(impl));
  assert.equal(loop.withinTolerance, true, `got ${loop.miles}`);
  assert.ok(calls.length > 8 && calls.length <= 14, `${calls.length} requests`);
});

test('gives back the closest loop, flagged, when nothing lands in range', async () => {
  // Every route comes back 9 miles, whatever its size.
  const { impl } = fakeFetch();
  const stuck = async (url, init) => {
    const res = await impl(url, init);
    if (String(url).includes('overpass')) return res;
    const data = await res.json();
    data.features[0].properties.summary.distance = 9 * 1609.344;
    return { ...res, json: async () => data };
  };
  const loop = await findLoop(opts(stuck));
  assert.equal(loop.withinTolerance, false);
});

test('one failed route does not sink the others', async () => {
  const { impl } = fakeFetch();
  let n = 0;
  const flaky = async (url, init) =>
    !String(url).includes('overpass') && ++n === 1 ? { ok: false, status: 404, json: async () => ({}) } : impl(url, init);
  const loop = await findLoop(opts(flaky));
  assert.ok(loop.coords.length > 2);
});

test('hitting the per-minute limit gives a plain message', async () => {
  const { impl } = fakeFetch({ failWith: 429 });
  await assert.rejects(findLoop(opts(impl)), (err) => err.status === 429 && /Wait about a minute/.test(err.message));
});

test('routing errors come through without the start location', async () => {
  const { impl } = fakeFetch({ failWith: 403 });
  await assert.rejects(findLoop(opts(impl)), (err) => err.message.includes('403') && !err.message.includes('40.01'));
});

test('without road data, loops still come back', async () => {
  const { impl } = fakeFetch({ failOverpass: true });
  const loop = await findLoop(opts(impl));
  assert.equal(loop.quality.crossings, null);
  assert.ok(loop.coords.length > 2);
});

test('try another gives different loops', async () => {
  const a = fakeFetch(), b = fakeFetch();
  await findLoop({ ...opts(a.impl), startSeed: 0 });
  await findLoop({ ...opts(b.impl), startSeed: 10 });
  assert.notDeepEqual(a.calls[0].coordinates, b.calls[0].coordinates);
});

// --- what each route request asks for ---

test('asks for road types and turns, and prefers quiet streets', async () => {
  const { impl, calls } = fakeFetch();
  await findLoop(opts(impl));
  const b = calls[0];
  assert.deepEqual(b.extra_info, ['waytype']);
  assert.equal(b.instructions, true);
  assert.equal(b.options.profile_params.weightings.quiet, 1);
  assert.equal(b.options.round_trip, undefined);
});

test('falls back without the quiet option if the service rejects it', async () => {
  const { impl } = fakeFetch({ rejectQuiet: true });
  const loop = await findLoop(opts(impl));
  assert.ok(loop.coords.length > 2);
});

test('counts crossings of major roads near the start', async () => {
  // A highway running north-south just east of the start.
  const highway = [[LON + 0.003, LAT - 0.2], [LON + 0.003, LAT + 0.2]];
  const { impl, overpassCalls } = fakeFetch({ roads: [highway] });
  const loop = await findLoop(opts(impl, 5));
  assert.equal(overpassCalls.length, 2); // major roads and residential streets
  assert.equal(loop.quality.crossings.length, 0, 'should pick a loop that stays on the west side');
});

// --- editing ---

test('routes through edit points in order and says where it passed each', async () => {
  const { impl } = fakeFetch();
  const [lon, lat] = DEMO_START;
  const points = [[lon, lat], [lon + 0.01, lat + 0.005], [lon + 0.02, lat]];
  const r = await routeThrough({ apiKey: 'k', points, fetchImpl: impl });
  assert.equal(r.wayPoints.length, 3);
  assert.deepEqual(r.coords[0], points[0]);
  assert.ok(Array.isArray(r.crossings));
  assert.ok(r.steps.every((s) => Array.isArray(s.way_points)));
});

test('a drawn stroke can skip the road check, and the whole loop gets it later', async () => {
  const { impl, overpassCalls } = fakeFetch();
  const [lon, lat] = DEMO_START;
  const points = [[lon, lat], [lon + 0.01, lat + 0.005], [lon + 0.02, lat]];
  const fast = await routeThrough({ apiKey: 'k', points, roads: false, fetchImpl: impl });
  assert.equal(overpassCalls.length, 0);
  assert.equal(fast.crossings, null);
  const checked = await withRoadData(fast, impl);
  assert.equal(overpassCalls.length, 1);
  assert.ok(Array.isArray(checked.crossings));
  assert.equal(checked.coords.length, fast.coords.length);
});

test('a new loop comes with what the page needs to edit it', async () => {
  const { impl } = fakeFetch();
  const loop = await findLoop(opts(impl));
  assert.ok(loop.waytypes.length > 0);
  assert.ok(loop.steps.every((s) => 'name' in s && Array.isArray(s.way_points)));
});

// --- shared helpers the web page also uses ---

test('flipping keeps the start at both ends and swaps direction', async () => {
  const { impl } = fakeFetch();
  const loop = await findLoop(opts(impl, 3));
  const flipped = reverseLoop(loop.coords);
  assert.deepEqual(flipped[0], loop.coords.at(-1));
  assert.deepEqual(flipped.at(-1), loop.coords[0]);
  assert.notEqual(direction(loop.coords), direction(flipped));
});

test('GPX has every point and escapes the name', () => {
  const coords = [[-105.1, 40.1], [-105.2, 40.2], [-105.1, 40.1]];
  const gpx = toGpx(coords, 'A & B <loop>');
  assert.equal((gpx.match(/<trkpt /g) || []).length, 3);
  assert.ok(gpx.includes('A &amp; B &lt;loop&gt;'));
});

test('miles conversion sanity check', () => {
  assert.equal(Math.round(METERS_PER_MILE), 1609);
});

// --- address search ---

test('address suggestions search the full text and favor nearby places', async () => {
  const fetchImpl = async (url) => {
    const q = new URL(url).searchParams;
    assert.ok(url.includes('/pelias/v1/autocomplete'));
    assert.equal(q.get('text'), 'pearl st boulder');
    assert.equal(q.get('boundary.country'), 'US');
    assert.equal(q.get('focus.point.lat'), '40.02');
    return {
      ok: true,
      json: async () => ({
        features: [{ properties: { label: 'Pearl St, Boulder, CO', layer: 'street' }, geometry: { coordinates: DEMO_START } }],
      }),
    };
  };
  const results = await searchAddress({ apiKey: 'k', text: 'pearl st boulder', near: { lat: 40.0176, lon: -105.2797 }, fetchImpl });
  assert.deepEqual(results, [{ label: 'Pearl St, Boulder, CO', kind: 'street', lon: DEMO_START[0], lat: DEMO_START[1] }]);
});

test('recognizes a state typed at the end, in any form', () => {
  for (const t of ['Rockville MD', 'Rockville, MD', 'rockville md ', 'Rockville Maryland', 'Rockville, maryland,']) {
    assert.deepEqual(splitState(t), { place: t.trim().replace(/[,\s]+$/, '').replace(/[,\s]+(md|maryland)$/i, ''), code: 'MD', name: 'Maryland' }, t);
  }
  assert.deepEqual(splitState('Santa Fe New Mexico'), { place: 'Santa Fe', code: 'NM', name: 'New Mexico' });
  assert.equal(splitState('Rockville'), null);
  assert.equal(splitState('Pearl St'), null); // "St" is not a state
  assert.equal(splitState('MD'), null);       // a state alone is not a place
});

test('a typed state puts places in that state first', async () => {
  const fetchImpl = async (url) => {
    const text = new URL(url).searchParams.get('text');
    const features = text === 'Rockville'
      ? [
          { properties: { label: 'Rockville Centre, NY, USA', layer: 'locality' }, geometry: { coordinates: [-73.6, 40.6] } },
          { properties: { label: 'Rockville, MD, USA', layer: 'locality' }, geometry: { coordinates: [-77.15, 39.08] } },
        ]
      : [{ properties: { label: 'Rockville Meadows, Millis, MA, USA', layer: 'neighbourhood' }, geometry: { coordinates: [-71.3, 42.2] } }];
    return { ok: true, json: async () => ({ features }) };
  };
  const results = await searchAddress({ apiKey: 'k', text: 'Rockville MD', fetchImpl });
  assert.equal(results[0].label, 'Rockville, MD, USA');
  assert.equal(results.length, 3);
});

// --- the web endpoints ---

function fakeRes() {
  return {
    statusCode: 0, body: null, headers: {},
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
    setHeader(k, v) { this.headers[k] = v; },
  };
}

process.env.SITE_PASSWORD = 'right-password';
process.env.ORS_API_KEY = 'k';

test('unlock accepts the right password and rejects others', () => {
  const good = fakeRes();
  unlockHandler({ method: 'POST', headers: { 'x-password': 'right-password' } }, good);
  assert.equal(good.statusCode, 200);
  const bad = fakeRes();
  unlockHandler({ method: 'POST', headers: { 'x-password': 'nope' } }, bad);
  assert.equal(bad.statusCode, 401);
});

test('loop endpoint refuses requests without the password', async () => {
  const res = fakeRes();
  await loopHandler({ method: 'POST', headers: {}, body: { lat: 40, lon: -105, miles: 6 } }, res);
  assert.equal(res.statusCode, 401);
});

test('loop endpoint rejects a missing start point and a silly distance', async () => {
  const headers = { 'x-password': 'right-password' };
  const noStart = fakeRes();
  await loopHandler({ method: 'POST', headers, body: { miles: 6 } }, noStart);
  assert.equal(noStart.statusCode, 400);
  const tooFar = fakeRes();
  await loopHandler({ method: 'POST', headers, body: { lat: 40, lon: -105, miles: 100 } }, tooFar);
  assert.equal(tooFar.statusCode, 400);
});

test('loop endpoint only answers POST, so locations never sit in a URL', async () => {
  const res = fakeRes();
  await loopHandler({ method: 'GET', headers: { 'x-password': 'right-password' }, query: {} }, res);
  assert.equal(res.statusCode, 405);
});
