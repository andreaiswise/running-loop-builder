// Talks to OpenRouteService (free routing and address search built on
// OpenStreetMap). Only the server calls this, so the API key stays private.
//
// Finding a loop: we lay out candidate loops in every compass direction,
// with corners on residential streets (see generate.js), route each one,
// check its distance, road types, major-road crossings, turns and repeated
// stretches, keep resizing the promising ones to hit the distance, and
// return the best. At most 14 routing requests per loop.

import { METERS_PER_MILE, lineLength } from '../public/lib/geo.js';
import { trimSpurs } from '../public/lib/spurs.js';
import { straightenHops } from '../public/lib/hops.js';
import { splitState } from './states.js';
import { analyze, qualityPenalty, isClean, findCrossings, markSidewalks, overlapMeters } from '../public/lib/quality.js';
import { roadsAround, residentialAround } from './overpass.js';
import { SHAPES, sizeFor, densityIndex, corners } from './generate.js';

// OpenRouteService moved to api.heigit.org in November 2026; the old
// api.openrouteservice.org address no longer works.
const ORS = 'https://api.heigit.org';

export const DEFAULTS = {
  toleranceMiles: 0.1,  // good enough if within this many miles of the target
  headings: 8,          // compass directions to try
};

async function orsError(res) {
  // Pass along ORS's message, never the request (which holds a location).
  let detail = '';
  try {
    const body = await res.json();
    detail = body?.error?.message || (typeof body?.error === 'string' ? body.error : '');
  } catch {}
  const err = res.status === 429
    ? new Error('Too many route requests in the last minute. Wait about a minute and try again.')
    : new Error(`OpenRouteService error ${res.status}${detail ? `: ${detail}` : ''}`);
  err.status = res.status;
  return err;
}

// Prefer quiet streets. If the service ever rejects this option, retry
// without it instead of failing (remembered while the server stays warm).
let quietSupported = true;

// One walking route: either a round trip from a single point, or through
// a list of points in order (used when you edit a loop).
async function walkRoute({ apiKey, coordinates, roundTrip, alternatives = false, fetchImpl }) {
  const send = (quiet, alts) =>
    fetchImpl(`${ORS}/openrouteservice/v2/directions/foot-walking/geojson`, {
      method: 'POST',
      headers: {
        Authorization: apiKey,
        'Content-Type': 'application/json',
        Accept: 'application/geo+json, application/json',
      },
      body: JSON.stringify({
        coordinates,
        options: {
          ...(roundTrip ? { round_trip: roundTrip } : {}),
          avoid_features: ['steps', 'fords'],
          ...(quiet ? { profile_params: { weightings: { quiet: 1 } } } : {}),
        },
        // A few different ways between two points, to choose from.
        ...(alts ? { alternative_routes: { target_count: 3, weight_factor: 1.6, share_factor: 0.6 } } : {}),
        instructions: true,          // turn list, used to count turns
        extra_info: ['waytype'],     // road type of each stretch
      }),
    });

  let alts = alternatives;
  let res = await send(quietSupported, alts);
  if (res.status === 400 && alts) {
    alts = false; // alternatives refused: one route will do
    res = await send(quietSupported, false);
  }
  if (res.status === 400 && quietSupported) {
    quietSupported = false;
    res = await send(false, alts);
  }
  if (!res.ok) throw await orsError(res);

  const data = await res.json();
  const routes = (data?.features || []).map(parseFeature).filter(Boolean);
  if (!routes.length) throw new Error('OpenRouteService returned no usable route');
  return alternatives ? routes : routes[0];
}

function parseFeature(feature) {
  const coords = feature?.geometry?.coordinates;
  const meters = feature?.properties?.summary?.distance;
  if (!Array.isArray(coords) || coords.length < 2 || typeof meters !== 'number') return null;
  const extras = feature.properties.extras || {};
  return {
    coords: coords.map(([lon, lat]) => [lon, lat]),
    meters,
    waytypes: (extras.waytypes || extras.waytype)?.values || [],
    // Only what's needed to count turns and split the route when editing.
    steps: (feature.properties.segments || [])
      .flatMap((s) => s.steps || [])
      .map((s) => ({ type: s.type, name: s.name, way_points: s.way_points })),
    wayPoints: feature.properties.way_points || [0, coords.length - 1],
  };
}

// A route through the given points in order, for editing a loop. With
// `roads: false` it skips the crossings and sidewalk check, so a drawn
// stroke shows right away; the page checks the whole loop afterward.
export async function routeThrough({ apiKey, points, roads = true, fetchImpl = fetch }) {
  const route = straightenHops(await walkRoute({ apiKey, coordinates: points, fetchImpl }));
  return roads ? withRoadData(route, fetchImpl) : { ...route, crossings: null };
}

// The way back to the start when you draw a loop yourself: of a few
// different routes, the one that reuses least of what you've already drawn
// (`avoid`, [[lon, lat], ...]), so the loop doesn't run out and back.
export async function routeBack({ apiKey, from, to, avoid = [], roads = true, fetchImpl = fetch }) {
  const options = await walkRoute({ apiKey, coordinates: [from, to], alternatives: true, fetchImpl });
  const scored = options.map((r) => {
    const route = straightenHops(trimSpurs(r));
    const reused = overlapMeters(route.coords, avoid);
    // Each meter run twice counts as four extra meters: a route a little
    // longer is better than retracing your steps.
    return { route, reused, score: route.meters + reused * 4 };
  });
  scored.sort((a, b) => a.score - b.score);
  const best = roads ? await withRoadData(scored[0].route, fetchImpl) : { ...scored[0].route, crossings: null };
  return { ...best, reusedMeters: Math.round(scored[0].reused) };
}

// Crossings and sidewalk tags along a route: a new stretch, or a whole loop
// you drew yourself.
export async function withRoadData(route, fetchImpl = fetch) {
  const lons = route.coords.map((c) => c[0]);
  const lats = route.coords.map((c) => c[1]);
  const center = [(Math.min(...lons) + Math.max(...lons)) / 2, (Math.min(...lats) + Math.max(...lats)) / 2];
  const halfDiagonal = Math.hypot(
    (Math.max(...lons) - Math.min(...lons)) * 111320 * Math.cos((center[1] * Math.PI) / 180),
    (Math.max(...lats) - Math.min(...lats)) * 110540
  ) / 2;
  const roads = await roadsAround({ start: center, radiusMeters: halfDiagonal + 300, fetchImpl });
  const marked = markSidewalks(route, roads?.sidewalked);
  return { ...marked, crossings: roads ? findCrossings(route.coords, roads.major) : null };
}

export async function findLoop({
  apiKey,
  start,              // [lon, lat]
  miles,
  startSeed = Math.floor(Math.random() * 10000),
  toleranceMiles = DEFAULTS.toleranceMiles,
  headings = DEFAULTS.headings,
  checkCrossings = true,
  fetchImpl = fetch,
}) {
  const target = miles * METERS_PER_MILE;
  const tolerance = toleranceMiles * METERS_PER_MILE;
  const reach = target / 2.2; // far enough to cover any corner

  // Road data, in parallel. Either can fail; loops still work without it.
  const [roads, residential] = await Promise.all([
    checkCrossings ? roadsAround({ start, radiusMeters: reach, fetchImpl }) : null,
    residentialAround({ start, radiusMeters: reach, fetchImpl }),
  ]);
  const index = densityIndex(residential);

  // "Try another" passes a new seed, which turns the compass a little so
  // the candidates differ.
  const turn = ((startSeed * 23) % 45 + 45) % 45;
  const candidates = Array.from({ length: headings }, (_, i) => ({
    key: i,
    heading: turn + (360 / headings) * i,
    shape: i % 2 ? 'four' : 'triangle',
    tries: [],
  }));

  let best = null;
  let attempts = 0;
  let firstError = null;
  const score = (loop) =>
    (loop.offBy <= tolerance ? 0 : 1000 + loop.offBy / 16) + qualityPenalty(loop.quality);

  async function tryLoop(c, size) {
    attempts++;
    const pts = corners({ start, heading: c.heading, shape: c.shape, size, index });
    try {
      const routed = await walkRoute({ apiKey, coordinates: [start, ...pts, start], fetchImpl });
      // Cut out any spur where the route ran down a side street to touch a
      // corner and came straight back, fold away sidesteps between
      // sidewalks, then measure what's left.
      // Busier roads tagged with sidewalks don't count as "no sidewalk".
      const route = markSidewalks(straightenHops(trimSpurs(routed)), roads?.sidewalked);
      if (route.trimmed || route.straightened) route.meters = routed.meters * (lineLength(route.coords) / lineLength(routed.coords));
      const loop = { ...route, size, candidate: c.key, offBy: Math.abs(route.meters - target) };
      loop.quality = analyze(loop, roads?.major);
      loop.score = score(loop);
      c.tries.push(loop);
      if (!best || loop.score < best.score) best = loop;
    } catch (err) {
      firstError ??= err;
    }
  }
  const done = () => best && best.offBy <= tolerance && isClean(best.quality);

  // Next size for a candidate: scale by how far off it came back, or with
  // two tries, aim along the line between them.
  function nextSize(c) {
    const a = c.tries.at(-1), b = c.tries.at(-2);
    let next = a.size * (target / a.meters);
    if (b && b.meters !== a.meters) next = b.size + ((target - b.meters) * (a.size - b.size)) / (a.meters - b.meters);
    return Math.min(Math.max(next, a.size * 0.4), a.size * 2.5);
  }

  // Candidates whose loops look most runnable, ignoring distance for now.
  const mostRunnable = (n) =>
    candidates
      .filter((c) => c.tries.length && !c.tries.some((l) => l.offBy <= tolerance && isClean(l.quality)))
      .sort((x, y) => Math.min(...x.tries.map((l) => qualityPenalty(l.quality))) -
                      Math.min(...y.tries.map((l) => qualityPenalty(l.quality))))
      .slice(0, n);

  // Round 1: every direction, at a first-guess size.
  await Promise.all(candidates.map((c) => tryLoop(c, sizeFor(c.shape, target))));
  // Rounds 2 to 4: resize the most runnable ones until one hits the distance.
  // At most 8 + 3 + 2 + 1 = 14 requests, to stay under the free plan's
  // per-minute limit with room left for edits.
  for (const n of [3, 2, 1]) {
    if (done()) break;
    const picks = mostRunnable(n);
    if (!picks.length) break;
    await Promise.all(picks.map((c) => tryLoop(c, nextSize(c))));
  }

  if (!best) throw firstError || new Error('OpenRouteService returned no usable route');
  const q = best.quality;
  return {
    coords: best.coords,
    miles: Number((best.meters / METERS_PER_MILE).toFixed(2)),
    withinTolerance: best.offBy <= tolerance,
    seed: startSeed,
    attempts,
    // Raw road types and turn list, so the page can split the loop for editing.
    waytypes: best.waytypes,
    steps: best.steps,
    quality: {
      turns: q.turns,
      crossings: q.crossings,                 // [[lon, lat], ...] or null if not checked
      questionable: q.questionable,           // [[fromIndex, toIndex], ...]
      questionableMiles: Number(q.questionableMiles.toFixed(2)),
      noSidewalk: q.noSidewalk,               // [[fromIndex, toIndex], ...]
      noSidewalkMiles: Number(q.noSidewalkMiles.toFixed(2)),
      repeatedMiles: Number(q.repeatedMiles.toFixed(2)),
      stateRoadMiles: Number(q.stateRoadMiles.toFixed(2)),
    },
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
