// Talks to OpenRouteService (free routing and address search built on
// OpenStreetMap). Only the server calls this, so the API key stays private.
//
// OpenRouteService treats a requested loop length as a rough target, so the
// first loop can be off by a mile or more. We try a few different loops
// ("seeds"), correct the requested length once for each, and keep the one
// closest to the distance asked for.

import { METERS_PER_MILE } from '../public/lib/geo.js';
import { splitState } from './states.js';

// OpenRouteService moved to api.heigit.org in November 2026; the old
// api.openrouteservice.org address no longer works.
const ORS = 'https://api.heigit.org';

export const DEFAULTS = {
  toleranceMiles: 0.25, // good enough if within this many miles of the target
  seedsToTry: 3,        // how many different loops to try at most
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
  let best = null;
  let attempts = 0;

  const consider = (loop) => {
    attempts++;
    loop.offBy = Math.abs(loop.meters - target);
    if (!best || loop.offBy < best.offBy) best = loop;
    return loop.offBy <= tolerance;
  };

  for (let i = 0; i < seedsToTry; i++) {
    const seed = startSeed + i;
    const first = await requestLoop({ apiKey, start, lengthMeters: target, seed, points, fetchImpl });
    if (consider(first)) break;

    // Scale the request by how far off it was and try the same seed again.
    const corrected = target * (target / first.meters);
    const second = await requestLoop({ apiKey, start, lengthMeters: corrected, seed, points, fetchImpl });
    if (consider(second)) break;
  }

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
