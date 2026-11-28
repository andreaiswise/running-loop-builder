import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findCrossings, analyze, isClean, countTurns, qualityPenalty } from '../public/lib/quality.js';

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

test('turns are street changes, not sidewalk and crosswalk hops', () => {
  const steps = [
    { type: 11, name: 'Main St' },
    { type: 0, name: '-' }, { type: 1, name: '-' }, { type: 0, name: 'Main St' }, // crosswalk hops on Main
    { type: 1, name: 'Oak Ave' },                                                  // real turn
    { type: 6, name: 'Oak Avenue Extension' },                                     // renamed, straight on
    { type: 0, name: 'Elm St' },                                                   // real turn
    { type: 1, name: 'Main St' },                                                  // real turn
    { type: 10, name: 'Main St' },
  ];
  assert.equal(countTurns(steps), 3);
});

test('analyze adds up tracks, busy roads without sidewalks, and turns', () => {
  const q = analyze(
    {
      coords: square,
      waytypes: [[0, 1, 5], [1, 2, 2], [2, 4, 3]],
      steps: [{ type: 11, name: 'A' }, { type: 0, name: 'B' }, { type: 1, name: 'C' }, { type: 10, name: 'C' }],
    },
    []
  );
  assert.equal(q.turns, 2);
  assert.deepEqual(q.questionable, [[0, 1]]);
  assert.deepEqual(q.noSidewalk, [[1, 2]]);
  assert.ok(q.questionableMiles > 0.6 && q.questionableMiles < 0.7);
  assert.ok(q.noSidewalkMiles > 0.6);
  assert.equal(isClean(q), false);
});

test('43 turns in 5 miles costs far more than a short stretch of busy road', () => {
  const base = { miles: 5, questionableMiles: 0, noSidewalkMiles: 0, stateRoadMiles: 0, crossings: [] };
  const twisty = qualityPenalty({ ...base, turns: 43 });
  const busy = qualityPenalty({ ...base, turns: 8, noSidewalkMiles: 0.3 });
  assert.ok(twisty > busy * 3, `${twisty} vs ${busy}`);
});

test('an out-and-back stretch counts as run twice', async () => {
  const { repeatedMeters } = await import('../public/lib/quality.js');
  const out = [[0, 0], [0, 0.001], [0, 0.002]];
  assert.equal(repeatedMeters(out), 0);
  const backAgain = [...out, [0, 0.001], [0, 0]];
  assert.ok(repeatedMeters(backAgain) > 200);
});
