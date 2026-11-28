import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitIntoLegs, joinLegs, cutAt, flipRoute, summarize, legsFromRoute } from '../public/lib/legs.js';
import { fakeLoop, DEMO_START } from './helpers.js';

function sampleRoute() {
  const coords = fakeLoop(DEMO_START, 5 * 1609.344, 200);
  const n = coords.length - 1;
  return {
    coords,
    waytypes: [[0, 40, 3], [40, 60, 5], [60, 120, 3], [120, 150, 2], [150, n, 7]],
    steps: [
      { type: 11, name: 'A', way_points: [0, 40] },
      { type: 0, name: 'B', way_points: [40, 60] },
      { type: 1, name: 'C', way_points: [60, 120] },
      { type: 0, name: 'D', way_points: [120, n] },
      { type: 10, name: 'D', way_points: [n, n] },
    ],
    crossings: [coords[100]],
  };
}

test('splitting and joining a loop gives back the same loop', () => {
  const route = sampleRoute();
  const legs = splitIntoLegs(route);
  assert.ok(legs.length >= 6 && legs.length <= 14, `${legs.length} legs`);
  const back = joinLegs(legs);
  assert.deepEqual(back.coords, route.coords);
  assert.equal(back.crossings.length, 1);
  assert.equal(summarize(back).turns, summarize(route).turns);
  assert.equal(summarize(back).questionableMiles, summarize(route).questionableMiles);
  assert.equal(summarize(back).noSidewalkMiles, summarize(route).noSidewalkMiles);
});

test('legs meet end to start', () => {
  const legs = splitIntoLegs(sampleRoute());
  for (let j = 1; j < legs.length; j++) assert.deepEqual(legs[j].coords[0], legs[j - 1].coords.at(-1));
});

test('replacing one leg leaves every other leg untouched', () => {
  const route = sampleRoute();
  const legs = splitIntoLegs(route);
  const detour = { coords: [legs[2].coords[0], [0, 0], legs[2].coords.at(-1)], waytypes: [[0, 2, 3]], steps: [], crossings: [] };
  const edited = joinLegs([...legs.slice(0, 2), detour, ...legs.slice(3)]);
  const before = joinLegs(legs.slice(0, 2)).coords;
  assert.deepEqual(edited.coords.slice(0, before.length), before);
  assert.deepEqual(edited.coords.at(-1), route.coords.at(-1));
});

test('a routed stretch through three points becomes two legs', () => {
  const r = sampleRoute();
  const legs = legsFromRoute({ ...r, wayPoints: [0, 90, r.coords.length - 1] });
  assert.equal(legs.length, 2);
  assert.equal(legs[0].coords.length, 91);
});

test('flipping keeps road types on the right stretches', () => {
  const route = sampleRoute();
  const flipped = flipRoute(route);
  const q = summarize(route), f = summarize(flipped);
  assert.equal(f.questionableMiles, q.questionableMiles);
  assert.equal(f.noSidewalkMiles, q.noSidewalkMiles);
  assert.deepEqual(flipRoute(flipped).coords, route.coords);
});

test('cutAt keeps waytypes inside each leg', () => {
  const legs = cutAt(sampleRoute(), [0, 50, 200]);
  assert.deepEqual(legs[0].waytypes, [[0, 40, 3], [40, 50, 5]]);
  assert.deepEqual(legs[1].waytypes[0], [0, 10, 5]);
});

test('flipping a loop keeps the same number of turns', () => {
  const route = sampleRoute();
  assert.equal(summarize(flipRoute(route)).turns, summarize(route).turns);
});
