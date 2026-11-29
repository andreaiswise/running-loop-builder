import { test } from 'node:test';
import assert from 'node:assert/strict';
import { densify, erase, openEnds, gaps, connect, totalMiles, finishedLoop } from '../public/lib/pieces.js';
import { haversine, lineLength } from '../public/lib/geo.js';

// A square loop about 1.1 km a side, with a few road types and turns.
const sq = [[0, 0], [0.01, 0], [0.01, 0.01], [0, 0.01], [0, 0]];
const loop = densify({
  coords: sq,
  waytypes: [[0, 2, 3], [2, 4, 2]],
  steps: [
    { type: 11, name: 'S', way_points: [0, 1] },
    { type: 0, name: 'E', way_points: [1, 2] },
    { type: 0, name: 'N', way_points: [2, 3] },
    { type: 0, name: 'W', way_points: [3, 4] },
    { type: 10, name: 'W', way_points: [4, 4] },
  ],
  crossings: [],
});
const start = { pieces: [loop], closed: true };
const indicesNear = (p, test) => new Set(p.coords.map((c, i) => (test(c) ? i : -1)).filter((i) => i >= 0));
const straight = (a, b, n = 10) => ({
  coords: Array.from({ length: n + 1 }, (_, k) => [a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]),
  waytypes: [[0, n, 3]],
  steps: [{ type: 11, name: 'New St', way_points: [0, n] }],
  crossings: [],
});

test('densify adds points but keeps the shape and road types', () => {
  assert.ok(loop.coords.length > 250);
  assert.ok(Math.abs(lineLength(loop.coords) - lineLength(sq)) < 1);
  assert.equal(loop.waytypes.at(-1)[1], loop.coords.length - 1);
  for (let i = 1; i < loop.coords.length; i++) assert.ok(haversine(loop.coords[i - 1], loop.coords[i]) <= 15.01);
});

test('erasing part of the east side leaves one piece with a gap', () => {
  const gone = indicesNear(loop, ([x, y]) => x > 0.0099 && y > 0.003 && y < 0.007);
  const s = erase(start, [gone]);
  assert.equal(s.closed, false);
  assert.equal(s.pieces.length, 1);
  const [a, b] = gaps(s)[0];
  assert.ok(haversine(a, b) > 400 && haversine(a, b) < 500, 'gap is the erased stretch');
  assert.equal(openEnds(s).length, 2);
  assert.ok(totalMiles(s) < totalMiles(start));
});

test('the piece left after one cut still runs through the start', () => {
  const gone = indicesNear(loop, ([x, y]) => x > 0.0099 && y > 0.003 && y < 0.007);
  const p = erase(start, [gone]).pieces[0];
  assert.ok(p.coords.some((c) => c[0] === 0 && c[1] === 0));
});

test('erasing two parts erases everything between them', () => {
  // Cuts high on the east and west sides: the short northern stretch sits
  // between them and goes; the long southern part, through the start, stays.
  const gone = indicesNear(loop, ([x, y]) => (x > 0.0099 && y > 0.006 && y < 0.008) || (x < 0.0001 && y > 0.007 && y < 0.009));
  const s = erase(start, [gone]);
  assert.equal(s.pieces.length, 1);
  assert.equal(gaps(s).length, 1);
  assert.equal(openEnds(s).length, 2);
  assert.ok(s.pieces[0].coords.every(([, y]) => y < 0.0085));
  assert.ok(s.pieces[0].coords.some(([x, y]) => x === 0 && y === 0));
});

test('a tiny orphan left by sloppy erasing disappears', () => {
  // Two nearby swipes leave a 30 m sliver between them on the east side.
  const gone = indicesNear(loop, ([x, y]) => x > 0.0099 && ((y > 0.003 && y < 0.0045) || (y > 0.0048 && y < 0.006)));
  const s = erase(start, [gone]);
  assert.equal(s.pieces.length, 1);
  assert.ok(!s.pieces[0].coords.some(([x, y]) => x > 0.0099 && y > 0.0045 && y < 0.0048), 'the sliver is gone');
});

test('drawing across the gap closes the loop', () => {
  const gone = indicesNear(loop, ([x, y]) => x > 0.0099 && y > 0.003 && y < 0.007);
  const s = erase(start, [gone]);
  const [from, to] = [openEnds(s).find((e) => e.end === 'end'), openEnds(s).find((e) => e.end === 'start')];
  // A detour a block east, from the open end back to the other open end.
  const out = straight(from.point, [0.012, from.point[1]], 4);
  const up = straight([0.012, from.point[1]], [0.012, to.point[1]], 8);
  const back = straight([0.012, to.point[1]], to.point, 4);
  const { state, error } = connect(s, from, to, { ...out, coords: [...out.coords, ...up.coords.slice(1), ...back.coords.slice(1)], waytypes: [[0, 16, 3]], steps: [{ type: 11, name: 'Detour', way_points: [0, 16] }] });
  assert.equal(error, undefined);
  assert.equal(state.closed, true);
  assert.deepEqual(state.pieces[0].coords[0], state.pieces[0].coords.at(-1));
  assert.ok(totalMiles(state) > totalMiles(start), 'the detour is longer');
});

test('drawing from the start side toward the end works too', () => {
  const gone = indicesNear(loop, ([x, y]) => x > 0.0099 && y > 0.003 && y < 0.007);
  const s = erase(start, [gone]);
  const from = openEnds(s).find((e) => e.end === 'start');
  const to = openEnds(s).find((e) => e.end === 'end');
  const { state } = connect(s, from, to, straight(from.point, to.point));
  assert.equal(state.closed, true);
});

test('drawing out from an end without reaching the other end extends the piece', () => {
  const gone = indicesNear(loop, ([x, y]) => x > 0.0099 && y > 0.003 && y < 0.007);
  const s = erase(start, [gone]);
  const from = openEnds(s).find((e) => e.end === 'end');
  const { state } = connect(s, from, null, straight(from.point, [0.01, 0.0045]));
  assert.equal(state.closed, false);
  assert.ok(totalMiles(state) > totalMiles(s));
  const [a, b] = gaps(state)[0];
  assert.ok(haversine(a, b) < haversine(...gaps(s)[0]), 'the gap got smaller');
});

test('the finished loop starts at the point nearest the start pin', () => {
  const gone = indicesNear(loop, ([x, y]) => x > 0.0099 && y > 0.003 && y < 0.007);
  const s = erase(start, [gone]);
  const from = openEnds(s).find((e) => e.end === 'end');
  const to = openEnds(s).find((e) => e.end === 'start');
  const { state } = connect(s, from, to, straight(from.point, to.point));
  const done = finishedLoop(state, [0, 0]);
  assert.deepEqual(done.coords[0], [0, 0]);
  assert.deepEqual(done.coords.at(-1), [0, 0]);
});
