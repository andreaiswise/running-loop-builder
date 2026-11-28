// Makes the sample loops that demo mode shows, so visitors never use your
// routing quota. Run once with your key, then commit public/demo/.
//
//   ORS_API_KEY=your-key npm run make-demo
//
// Without a key it writes placeholder shapes (not real streets):
//
//   npm run make-demo -- --placeholder

import { writeFileSync, mkdirSync } from 'node:fs';
import { findLoop } from '../src/ors.js';
import { fakeFetch } from '../test/helpers.js';

const START = [-105.2797, 40.0176]; // Pearl Street Mall, Boulder, CO
const DISTANCES = [3, 6, 10];
const placeholder = process.argv.includes('--placeholder');

if (!placeholder && !process.env.ORS_API_KEY) {
  console.error('Set ORS_API_KEY, or add --placeholder for fake shapes.');
  process.exit(1);
}

mkdirSync('public/demo', { recursive: true });
for (const miles of DISTANCES) {
  const loop = await findLoop({
    apiKey: process.env.ORS_API_KEY || 'placeholder',
    start: START,
    miles,
    startSeed: 42,
    fetchImpl: placeholder ? fakeFetch().impl : fetch,
  });
  const coords = loop.coords.map(([lon, lat]) => [Number(lon.toFixed(6)), Number(lat.toFixed(6))]);
  writeFileSync(
    `public/demo/loop-${miles}.json`,
    JSON.stringify({ demo: true, placeholder, miles: loop.miles, withinTolerance: loop.withinTolerance, coords }) + '\n'
  );
  console.log(`loop-${miles}.json: ${loop.miles} mi${placeholder ? ' (placeholder)' : ''}`);
}
