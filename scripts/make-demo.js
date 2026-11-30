// Makes the saved loops that demo mode shows, so visitors never use your
// routing quota. Every half mile from 1 to 26, plus 26.2, one loop each.
// Each loop can take up to 14 routing requests, so the whole set uses up to
// about half of the free plan's 2,000 daily requests.
//
// Usually run by the "Make demo loops" button on GitHub (Actions tab).
// To run it yourself:
//
//   ORS_API_KEY=your-key npm run make-demo
//   ORS_API_KEY=your-key npm run make-demo -- --only-missing   (resume after a failure)
//   npm run make-demo -- --placeholder                         (fake shapes, no key)

import { writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { findLoop } from '../src/ors.js';
import { fakeFetch } from '../test/helpers.js';

export const DEMO_START = [-105.2797, 40.0176]; // Pearl Street Mall, Boulder, CO
const SEEDS = [100]; // one loop per distance
const DISTANCES = [];
for (let mi = 1; mi <= 26; mi += 0.5) DISTANCES.push(mi);
DISTANCES.push(26.2);

const placeholder = process.argv.includes('--placeholder');
const onlyMissing = process.argv.includes('--only-missing');

if (!placeholder && !process.env.ORS_API_KEY) {
  console.error('Set ORS_API_KEY, or add --placeholder for fake shapes.');
  process.exit(1);
}

// The free plan allows 40 route requests a minute. Stay under it. (Each
// loop also asks the Overpass map service once for nearby major roads.)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let last = 0;
const throttled = async (url, init) => {
  const wait = last + 1700 - Date.now();
  if (wait > 0) await sleep(wait);
  last = Date.now();
  return fetch(url, init);
};
const fetchImpl = placeholder ? fakeFetch().impl : throttled;

const round = ([lon, lat]) => [Number(lon.toFixed(5)), Number(lat.toFixed(5))];
const fileFor = (mi) => `public/demo/loop-${mi}.json`;

mkdirSync('public/demo', { recursive: true });
const failed = [];

for (const miles of DISTANCES) {
  if (onlyMissing && existsSync(fileFor(miles))) continue;
  const variants = [];
  for (const seed of SEEDS) {
    try {
      const loop = await findLoop({
        apiKey: process.env.ORS_API_KEY || 'placeholder',
        start: DEMO_START,
        miles,
        startSeed: seed,
        fetchImpl,
      });
      // Road types and turns too, so the demo shows the same turn count,
      // red and orange stretches, and flipping as a live loop.
      variants.push({
        miles: loop.miles, withinTolerance: loop.withinTolerance, quality: loop.quality,
        coords: loop.coords.map(round), waytypes: loop.waytypes,
        steps: loop.steps.map(({ type, name, way_points }) => ({ type, name, way_points })),
      });
    } catch (err) {
      console.error(`  ${miles} mi, seed ${seed}: ${err.message}`);
    }
  }
  if (!variants.length) {
    failed.push(miles);
    continue;
  }
  writeFileSync(fileFor(miles), JSON.stringify({ demo: true, placeholder, requestedMiles: miles, variants }) + '\n');
  console.log(`${miles} mi: ${variants.map((v) => v.miles).join(', ')}${placeholder ? ' (placeholder)' : ''}`);
}

writeFileSync(
  'public/demo/index.json',
  JSON.stringify({ start: DEMO_START, distances: DISTANCES.filter((mi) => existsSync(fileFor(mi))) }) + '\n'
);

if (failed.length) {
  console.error(`No loop for: ${failed.join(', ')} mi. Run again with --only-missing.`);
  process.exitCode = 1;
}
