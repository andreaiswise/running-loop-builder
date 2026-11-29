import { test } from 'node:test';
import assert from 'node:assert/strict';
import { trimSpurs } from '../public/lib/spurs.js';
import { repeatedMeters } from '../public/lib/quality.js';

// A square loop with a spur off its east side: out two points and back.
const A = [0, 0], B = [0.01, 0], C = [0.01, 0.005], S1 = [0.015, 0.005], S2 = [0.02, 0.005],
      D = [0.01, 0.01], E = [0, 0.01];
const withSpur = [A, B, C, S1, S2, S1, C, D, E, A];

test('cuts an out-and-back spur and keeps the loop connected', () => {
  const r = trimSpurs({ coords: withSpur, waytypes: [], steps: [] });
  assert.deepEqual(r.coords, [A, B, C, D, E, A]);
  assert.equal(r.trimmed, 4);
  assert.equal(repeatedMeters(r.coords), 0);
});

test('leaves a loop without spurs alone', () => {
  const loop = [A, B, C, D, E, A];
  const r = trimSpurs({ coords: loop, waytypes: [], steps: [] });
  assert.deepEqual(r.coords, loop);
  assert.equal(r.trimmed, 0);
});

test('keeps the way out of a dead-end start', () => {
  // Start partway down a dead end at H, out to A, around, back to H.
  const H = [-0.005, 0];
  const loop = [H, A, B, C, D, E, A, H];
  const r = trimSpurs({ coords: loop, waytypes: [], steps: [] });
  assert.deepEqual(r.coords, loop);
});

test('handles a turnaround point listed twice', () => {
  const r = trimSpurs({ coords: [A, B, C, S1, S2, S2, S1, C, D, E, A], waytypes: [], steps: [] });
  assert.deepEqual(r.coords, [A, B, C, D, E, A]);
});

test('road types and turns stay lined up after trimming', () => {
  const r = trimSpurs({
    coords: withSpur,
    // A to C street (3), the spur a track (5), C onward street (3).
    waytypes: [[0, 2, 3], [2, 6, 5], [6, 9, 3]],
    steps: [
      { type: 11, name: 'Main', way_points: [0, 2] },
      { type: 1, name: 'Dead End Ct', way_points: [2, 4] },
      { type: 0, name: 'Dead End Ct', way_points: [4, 6] },
      { type: 0, name: 'Oak', way_points: [6, 9] },
      { type: 10, name: 'Oak', way_points: [9, 9] },
    ],
  });
  assert.deepEqual(r.waytypes, [[0, 5, 3]]); // the track was all spur
  assert.deepEqual(r.steps.map((s) => s.name), ['Main', 'Oak', 'Oak']); // the dead end is gone
  for (const s of r.steps) assert.ok(s.way_points.every((w) => w >= 0 && w < r.coords.length));
});

test('cuts a spur that comes back on the other side of the street', () => {
  // Out along y = 0.005, back along y = 0.00515 (about 17 m apart).
  const out = [[0.012, 0.005], [0.014, 0.005], [0.016, 0.005]];
  const back = [[0.0161, 0.00515], [0.014, 0.00515], [0.012, 0.00515], [0.0101, 0.00515]];
  const coords = [A, B, C, ...out, ...back, D, E, A];
  const r = trimSpurs({ coords, waytypes: [], steps: [] });
  assert.ok(r.trimmed >= 5, `trimmed ${r.trimmed}`);
  const furthestEast = Math.max(...r.coords.map((p) => p[0]));
  assert.ok(furthestEast < 0.0125, 'the spur is gone');
});

test('does not cut a real sharp corner', () => {
  // A hairpin where the two sides are 200 m apart: a loop, not a spur.
  const coords = [A, [0.01, 0], [0.02, 0], [0.02, 0.002], [0.01, 0.002], [0, 0.002], A];
  const r = trimSpurs({ coords, waytypes: [], steps: [] });
  assert.equal(r.trimmed, 0);
});

test('cleaning a cleaned loop changes nothing', async () => {
  const { fakeRouteThrough, DEMO_START } = await import('./helpers.js');
  const [lon, lat] = DEMO_START;
  const res = fakeRouteThrough([DEMO_START, [lon + 0.01, lat + 0.01], [lon + 0.02, lat], DEMO_START], { spurs: true });
  const f = (await res.json()).features[0];
  const route = { coords: f.geometry.coordinates, waytypes: f.properties.extras.waytypes.values, steps: f.properties.segments[0].steps };
  const once = trimSpurs(route);
  const twice = trimSpurs(once);
  assert.ok(once.trimmed > 0);
  assert.equal(twice.trimmed, 0);
  assert.deepEqual(twice.coords, once.coords);
});
