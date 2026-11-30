import { test } from 'node:test';
import assert from 'node:assert/strict';
import { routeBack } from '../src/ors.js';
import { overlapMeters } from '../public/lib/quality.js';
import { startWith, connect, finishedLoop, totalMiles } from '../public/lib/pieces.js';

// Made-up streets on a blank grid, in meters east/north of an arbitrary origin.
const LAT0 = 40, LON0 = -100;
const ll = ([x, y]) => [LON0 + x / (111320 * Math.cos((LAT0 * Math.PI) / 180)), LAT0 + y / 110540];
const path = (corners, step = 10) => {
  const out = [ll(corners[0])];
  for (let i = 1; i < corners.length; i++) {
    const [a, b] = [corners[i - 1], corners[i]];
    const n = Math.max(1, Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) / step));
    for (let k = 1; k <= n; k++) out.push(ll([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]));
  }
  return out;
};
const feature = (coords, meters) => ({
  geometry: { coordinates: coords },
  properties: { summary: { distance: meters }, extras: { waytypes: { values: [[0, coords.length - 1, 3]] } }, segments: [{ steps: [] }], way_points: [0, coords.length - 1] },
});

// What's been drawn so far: out east 800 m along y = 0, then north 400 m.
const drawnSoFar = path([[0, 0], [800, 0], [800, 400]]);
// Two ways back to the pin at (0, 0).
const retrace = path([[800, 400], [800, 0], [0, 0]]);               // 1200 m, all reused
const fresh = path([[800, 400], [0, 400], [0, 0]]);                 // 1200 m, none reused
const freshLonger = path([[800, 400], [800, 500], [0, 500], [0, 0]]); // 1500 m, none reused

function fakeOrs(features, { refuseAlternatives = false } = {}) {
  const bodies = [];
  const impl = async (url, init) => {
    if (String(url).includes('overpass')) return { ok: true, json: async () => ({ elements: [] }) };
    const body = JSON.parse(init.body);
    bodies.push(body);
    if (refuseAlternatives && body.alternative_routes) return { ok: false, status: 400, json: async () => ({ error: { message: 'no alternatives' } }) };
    const list = body.alternative_routes ? features : features.slice(0, 1);
    return { ok: true, json: async () => ({ features: list }) };
  };
  return { impl, bodies };
}

test('counts the meters one route runs along another', () => {
  assert.ok(Math.abs(overlapMeters(retrace, drawnSoFar) - 1200) < 30);
  assert.ok(overlapMeters(fresh, drawnSoFar) < 30);
});

test('the way back avoids streets already drawn, even when it is longer', async () => {
  const { impl, bodies } = fakeOrs([feature(retrace, 1200), feature(freshLonger, 1500)]);
  const r = await routeBack({ apiKey: 'k', from: ll([800, 400]), to: ll([0, 0]), avoid: drawnSoFar, fetchImpl: impl });
  assert.ok(bodies[0].alternative_routes, 'asks for a few different routes');
  assert.ok(r.reusedMeters < 30, `reused ${r.reusedMeters} m`);
  assert.equal(r.coords.length, freshLonger.length);
});

test('with only one way back, it takes it and says how much it reuses', async () => {
  const { impl } = fakeOrs([feature(retrace, 1200)], { refuseAlternatives: true });
  const r = await routeBack({ apiKey: 'k', from: ll([800, 400]), to: ll([0, 0]), avoid: drawnSoFar, fetchImpl: impl });
  assert.ok(r.reusedMeters > 1000);
});

test('a loop drawn from scratch: strokes chain from the pin and close back on it', () => {
  const asRoute = (coords) => ({ coords, waytypes: [[0, coords.length - 1, 3]], steps: [] });
  let s = startWith(asRoute(path([[0, 0], [800, 0]])));
  assert.equal(s.closed, false);
  s = connect(s, { piece: 0, end: 'end', point: s.pieces[0].coords.at(-1) }, null, asRoute(path([[800, 0], [800, 400]]))).state;
  assert.equal(s.closed, false);
  assert.ok(Math.abs(totalMiles(s) - 1200 / 1609.344) < 0.02);
  const end = { piece: 0, end: 'end', point: s.pieces[0].coords.at(-1) };
  const start = { piece: 0, end: 'start', point: s.pieces[0].coords[0] };
  s = connect(s, end, start, asRoute(fresh)).state;
  assert.equal(s.closed, true);
  const loop = finishedLoop(s, ll([0, 0]));
  assert.deepEqual(loop.coords[0], loop.coords.at(-1));
});
