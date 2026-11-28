// Talks to OpenRouteService (free routing and address search built on
// OpenStreetMap). Only the server calls this, so the API key stays private.
//
// OpenRouteService treats a requested loop length as a rough target, so a
// loop can come back off by a mile or more. We start four different loops
// ("seeds") at once, then keep adjusting the requested length on the most
// promising ones until one lands within a quarter mile. At most 12 requests.

import { METERS_PER_MILE } from '../public/lib/geo.js';
import { splitState } from './states.js';

// OpenRouteService moved to api.heigit.org in November 2026; the old
// api.openrouteservice.org address no longer works.
const ORS = 'https://api.heigit.org';

export const DEFAULTS = {
  toleranceMiles: 0.25, // good enough if within this many miles of the target
  seedsToTry: 4,        // how many different loops to start from
  points: 5,            // how many turning points ORS uses to shape a loop
};

async function orsError(res) {
  // Pass along ORS's message, never the request (which holds a location).
  let detail = '';
  try {
    const body = await res.json();
    detail = body?.error?.message || (typeof body?.error === 'string' ? body.error : '');
  } catch {}
  const err = new Error(`OpenRouteService error ${res.status}${detail ? `: ${detail}` : ''}`);
  err.status = res.status;
  return err;
}

async function requestLoop({ apiKey, start, lengthMeters, seed, points, fetchImpl }) {
  const res = await fetchImpl(`${ORS}/openrouteservice/v2/directions/foot-walking/geojson`, {
    method: 'POST',
    headers: {
      Authorization: apiKey,
      'Content-Type': 'application/json',
      Accept: 'application/geo+json, application/json',
    },
    body: JSON.stringify({
      coordinates: [start],
      options: { round_trip: { length: Math.round(lengthMeters), points, seed } },
      instructions: false,
    }),
  });
  if (!res.ok) throw await orsError(res);

  const data = await res.json();
  const feature = data?.features?.[0];
  const coords = feature?.geometry?.coordinates;
  const meters = feature?.properties?.summary?.distance;
  if (!Array.isArray(coords) || coords.length < 2 || typeof meters !== 'number') {
    throw new Error('OpenRouteService returned no usable route');
  }
  return { coords: coords.map(([lon, lat]) => [lon, lat]), meters, seed };
}

export async function findLoop({
  apiKey,
  start,              // [lon, lat]
  miles,
  startSeed = Math.floor(Math.random() * 10000),
  toleranceMiles = DEFAULTS.toleranceMiles,
  seedsToTry = DEFAULTS.seedsToTry,
  points = DEFAULTS.points,
  fetchImpl = fetch,
}) {
  const target = miles * METERS_PER_MILE;
  const tolerance = toleranceMiles * METERS_PER_MILE;
  const tries = new Map(); // seed -> every loop asked for with that seed
  let best = null;
  let attempts = 0;
  let firstError = null;

  // Ask for several loops at once. A seed that fails (some areas have no
  // walkable loop for a given seed) shouldn't sink the others.
  async function ask(requests) {
    const settled = await Promise.allSettled(
      requests.map(({ seed, lengthMeters }) =>
        requestLoop({ apiKey, start, lengthMeters, seed, points, fetchImpl }).then((loop) => ({ ...loop, lengthMeters }))
      )
    );
    for (const r of settled) {
      attempts++;
      if (r.status === 'rejected') {
        firstError ??= r.reason;
        continue;
      }
      const loop = r.value;
      loop.offBy = Math.abs(loop.meters - target);
      if (!tries.has(loop.seed)) tries.set(loop.seed, []);
      tries.get(loop.seed).push(loop);
      if (!best || loop.offBy < best.offBy) best = loop;
    }
    return best && best.offBy <= tolerance;
  }

  // Next length to ask for with this seed. With two tries, draw a line
  // through them and aim where it crosses the target; with one, scale.
  function nextLength(seed) {
    const list = tries.get(seed);
    const a = list.at(-1);
    let next = a.lengthMeters * (target / a.meters);
    const b = list.at(-2);
    if (b && b.meters !== a.meters) {
      next = b.lengthMeters + ((target - b.meters) * (a.lengthMeters - b.lengthMeters)) / (a.meters - b.meters);
    }
    return Math.min(Math.max(next, target * 0.4), target * 2.5);
  }

  const seeds = Array.from({ length: seedsToTry }, (_, i) => startSeed + i);
  const closest = (n) => [...tries.keys()]
    .sort((x, y) => Math.min(...tries.get(x).map((l) => l.offBy)) - Math.min(...tries.get(y).map((l) => l.offBy)))
    .slice(0, n);

  // Round 1: several different loops at the target length.
  let done = await ask(seeds.map((seed) => ({ seed, lengthMeters: target })));
  // Rounds 2 to 4: keep adjusting the most promising loops, fewer each round.
  for (const keep of [seedsToTry, 2, 2]) {
    if (done || !tries.size) break;
    done = await ask(closest(keep).map((seed) => ({ seed, lengthMeters: nextLength(seed) })));
  }

  if (!best) throw firstError || new Error('OpenRouteService returned no usable route');
  return {
    coords: best.coords,
    miles: Number((best.meters / METERS_PER_MILE).toFixed(2)),
    withinTolerance: best.offBy <= tolerance,
    seed: best.seed,
    attempts,
  };
}

// Place suggestions as you type (towns, neighborhoods, landmarks, addresses),
// limited to the US. If the page knows roughly where you are, matches near
// you come first.
//
// The suggestion service stumbles on a state typed at the end ("Rockville
// MD" turns up Rockville Meadows, MA). So when the text ends in a state, we
// also search the place name alone, then put matches in that state first.
export async function searchAddress({ apiKey, text, near, fetchImpl = fetch }) {
  const state = splitState(text);
  const queries = state ? [`${state.place}, ${state.name}`, state.place] : [text];
  const lists = await Promise.all(queries.map((q) => autocomplete({ apiKey, text: q, near, fetchImpl })));

  const seen = new Set();
  let results = lists.flat().filter((r) => !seen.has(r.label) && seen.add(r.label));
  if (state) {
    const inState = (r) => new RegExp(`,\\s*(${state.code}|${state.name})(,|$)`, 'i').test(r.label);
    results = [...results.filter(inState), ...results.filter((r) => !inState(r))];
  }
  return results.slice(0, 6);
}

async function autocomplete({ apiKey, text, near, fetchImpl }) {
  const params = new URLSearchParams({ text, 'boundary.country': 'US' });
  if (near) {
    params.set('focus.point.lat', near.lat.toFixed(2)); // about a mile of precision is plenty
    params.set('focus.point.lon', near.lon.toFixed(2));
  }
  const res = await fetchImpl(`${ORS}/pelias/v1/autocomplete?${params}`, {
    headers: { Authorization: apiKey, Accept: 'application/json' },
  });
  if (!res.ok) throw await orsError(res);
  const data = await res.json();
  return (data?.features || []).map((f) => ({
    label: f.properties?.label || 'Unnamed place',
    kind: f.properties?.layer || 'place', // address, street, locality, region...
    lon: f.geometry.coordinates[0],
    lat: f.geometry.coordinates[1],
  }));
}
