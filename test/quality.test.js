import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findCrossings, analyze, isClean } from '../src/quality.js';

const square = [[0, 0], [0.01, 0], [0.01, 0.01], [0, 0.01], [0, 0]];

test('a road through the square is crossed twice', () => {
  assert.equal(findCrossings(square, [[[0.005, -1], [0.005, 1]]]).length, 2);
});

test('running along a road is not crossing it', () => {
  assert.equal(findCrossings(square, [[[0, 0], [0.01, 0]]]).length, 0);
});

test('a divided highway counts once per crossing', () => {
  const north = [[0.005, -1], [0.005, 1]];
  const south = [[0.0052, -1], [0.0052, 1]]; // about 20 m apart
  assert.equal(findCrossings(square, [north, south]).length, 2);
});

test('analyze adds up tracks, state roads and turns', () => {
  const q = analyze(
    { coords: square, waytypes: [[0, 1, 5], [1, 2, 1], [2, 4, 3]], steps: [{ type: 11 }, { type: 0 }, { type: 6 }, { type: 4 }, { type: 1 }, { type: 10 }] },
    []
  );
  assert.equal(q.turns, 2); // left and right count; straight and slight bends don't
  assert.deepEqual(q.questionable, [[0, 1]]);
  assert.ok(q.questionableMiles > 0.6 && q.questionableMiles < 0.7);
  assert.ok(q.stateRoadMiles > 0.6);
  assert.equal(isClean(q), false);
});
