import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findLoop, searchAddress } from '../src/ors.js';
import { direction, reverseLoop, METERS_PER_MILE } from '../public/lib/geo.js';
import { toGpx } from '../public/lib/gpx.js';
import { DEMO_START, fakeFetch } from './helpers.js';
import { splitState } from '../src/states.js';
import loopHandler from '../api/loop.js';
import unlockHandler from '../api/unlock.js';

const opts = (fetchImpl, miles = 6) => ({ apiKey: 'k', start: DEMO_START, miles, startSeed: 1, fetchImpl });

// --- finding a loop ---

test('stops after the first round when a loop lands close', async () => {
  const { impl, calls } = fakeFetch();
  const loop = await findLoop(opts(impl));
  assert.equal(calls.length, 4); // four loops asked for at once
  assert.ok(Math.abs(loop.miles - 6) <= 0.25, `got ${loop.miles}`);
  assert.equal(loop.withinTolerance, true);
});

test('corrects the length when a loop comes back too long', async () => {
  // This seed always runs 30% long, so scaling the request down fixes it.
  const { impl, calls } = fakeFetch({ fudge: () => 1.3 });
  const loop = await findLoop(opts(impl));
  assert.equal(calls.length, 8);
  assert.ok(calls[4].options.round_trip.length < calls[0].options.round_trip.length);
  assert.equal(loop.withinTolerance, true);
});

test('keeps adjusting when the routing service responds unevenly', async () => {
  // Each seed answers a curve that a single correction overshoots, the
  // kind of miss that left a 3.5 mi request at 3.14.
  const { impl } = fakeFetch({ fudge: (seed, n) => 0.75 + 0.002 * n + 0.01 * (seed % 4) });
  const curved = async (url, init) => {
    const body = JSON.parse(init.body);
    const L = body.options.round_trip.length;
    body.options.round_trip.length = L * (L / (3.5 * 1609.344)) ** 0.6; // nonlinear response
    return impl(url, { ...init, body: JSON.stringify(body) });
  };
  const loop = await findLoop({ ...opts(curved, 3.5) });
  assert.equal(loop.withinTolerance, true, `got ${loop.miles}`);
});

test('gives back the closest loop, flagged, when nothing lands in range', async () => {
  // A start where every loop comes back about 9 miles, whatever we ask for.
  const { impl, calls } = fakeFetch();
  const stuck = (url, init) => {
    const body = JSON.parse(init.body);
    body.options.round_trip.length = 9 * 1609.344;
    return impl(url, { ...init, body: JSON.stringify(body) });
  };
  const loop = await findLoop(opts(stuck));
  assert.equal(calls.length, 12); // 4 + 4 + 2 + 2
  assert.equal(loop.withinTolerance, false);
});

test('the loop starts where it was asked to', async () => {
  const { impl, calls } = fakeFetch();
  await findLoop(opts(impl));
  assert.deepEqual(calls[0].coordinates[0], DEMO_START);
});

test('one failed loop does not sink the others', async () => {
  const { impl } = fakeFetch();
  let n = 0;
  const flaky = async (url, init) => (++n === 1 ? { ok: false, status: 404, json: async () => ({}) } : impl(url, init));
  const loop = await findLoop(opts(flaky));
  assert.equal(loop.withinTolerance, true);
});

test('routing errors come through without the start location', async () => {
  const { impl } = fakeFetch({ failWith: 403 });
  await assert.rejects(findLoop(opts(impl)), (err) => err.message.includes('403') && !err.message.includes('40.01'));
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
  assert.deepEqual(splitState('Lawrenceville New Jersey'), { place: 'Lawrenceville', code: 'NJ', name: 'New Jersey' });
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
