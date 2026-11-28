// Talks to OpenRouteService (free routing and address search built on
// OpenStreetMap). Only the server calls this, so the API key stays private.
//
// Finding a loop: OpenRouteService treats a requested loop length as a rough
// target and knows nothing about how pleasant a loop is to run. So we ask
// for several different loops ("seeds"), check each one's distance, road
// types, major-road crossings and turns, keep adjusting the promising ones,
// and return the best. At most 18 routing requests per loop.

import { METERS_PER_MILE } from '../public/lib/geo.js';
import { splitState } from './states.js';
import { analyze, qualityPenalty, isClean, findCrossings } from '../public/lib/quality.js';
import { majorRoadsAround } from './overpass.js';

// OpenRouteService moved to api.heigit.org in November 2026; the old
// api.openrouteservice.org address no longer works.
const ORS = 'https://api.heigit.org';

export const DEFAULTS = {
  toleranceMiles: 0.25, // good enough if within this many miles of the target
  seedsToTry: 6,        // how many different loops to start from
  points: [3, 4, 3, 4, 5, 3], // turning points that shape each loop; fewer means simpler loops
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

// Prefer quiet streets. If the service ever rejects this option, retry
// without it instead of failing (remembered while the server stays warm).
let quietSupported = true;

// One walking route: either a round trip from a single point, or through
// a list of points in order (used when you edit a loop).
async function walkRoute({ apiKey, coordinates, roundTrip, fetchImpl }) {
  const send = (quiet) =>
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
        instructions: true,          // turn list, used to count turns
        extra_info: ['waytype'],     // road type of each stretch
      }),
    });

  let res = await send(quietSupported);
  if (res.status === 400 && quietSupported) {
    quietSupported = false;
    res = await send(false);
  }
  if (!res.ok) throw await orsError(res);

  const data = await res.json();
  const feature = data?.features?.[0];
  const coords = feature?.geometry?.coordinates;
  const meters = feature?.properties?.summary?.distance;
  if (!Array.isArray(coords) || coords.length < 2 || typeof meters !== 'number') {
    throw new Error('OpenRouteService returned no usable route');
  }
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

async function requestLoop({ apiKey, start, lengthMeters, seed, points, fetchImpl }) {
  const loop = await walkRoute({
    apiKey,
    coordinates: [start],
    roundTrip: { length: Math.round(lengthMeters), points, seed },
    fetchImpl,
  });
  return { ...loop, seed };
}

// A route through the given points in order, for editing a loop. Comes
// with its own crossings check around the new stretch.
export async function routeThrough({ apiKey, points, fetchImpl = fetch }) {
  const route = await walkRoute({ apiKey, coordinates: points, fetchImpl });
  const lons = route.coords.map((c) => c[0]);
  const lats = route.coords.map((c) => c[1]);
  const center = [(Math.min(...lons) + Math.max(...lons)) / 2, (Math.min(...lats) + Math.max(...lats)) / 2];
  const halfDiagonal = Math.hypot(
    (Math.max(...lons) - Math.min(...lons)) * 111320 * Math.cos((center[1] * Math.PI) / 180),
    (Math.max(...lats) - Math.min(...lats)) * 110540
  ) / 2;
  const roads = await majorRoadsAround({ start: center, radiusMeters: halfDiagonal + 300, fetchImpl });
  return { ...route, crossings: roads ? findCrossings(route.coords, roads) : null };
}

export async function findLoop({
  apiKey,
  start,              // [lon, lat]
  miles,
  startSeed = Math.floor(Math.random() * 10000),
  toleranceMiles = DEFAULTS.toleranceMiles,
  seedsToTry = DEFAULTS.seedsToTry,
  points = DEFAULTS.points,
  checkCrossings = true,
  fetchImpl = fetch,
}) {
  const target = miles * METERS_PER_MILE;
  const tolerance = toleranceMiles * METERS_PER_MILE;
  const tries = new Map(); // seed -> every loop asked for with that seed
  let best = null;
  let attempts = 0;
  let firstError = null;
  let nextSeed = startSeed;
  // Each seed keeps the same number of shaping points across its tries.
  const pointsFor = (seed) => (Array.isArray(points) ? points[(seed - startSeed) % points.length] : points);

  // Major roads near the start, fetched once while the first loops route.
  const roadsPromise = checkCrossings
    ? majorRoadsAround({ start, radiusMeters: target / 2.5, fetchImpl })
    : Promise.resolve(null);
  let roads;

  // Distance first: a loop outside the tolerance loses to any loop inside
  // it. Then quality decides.
  const score = (loop) =>
    (loop.offBy <= tolerance ? 0 : 1000 + loop.offBy / 16) + qualityPenalty(loop.quality);

  async function ask(requests) {
    const settled = await Promise.allSettled(
      requests.map(({ seed, lengthMeters }) =>
        requestLoop({ apiKey, start, lengthMeters, seed, points: pointsFor(seed), fetchImpl }).then((loop) => ({ ...loop, lengthMeters }))
      )
    );
    roads ??= await roadsPromise;
    for (const r of settled) {
      attempts++;
      if (r.status === 'rejected') {
        firstError ??= r.reason;
        continue;
      }
      const loop = r.value;
      loop.offBy = Math.abs(loop.meters - target);
      loop.quality = analyze(loop, roads);
      loop.score = score(loop);
      if (!tries.has(loop.seed)) tries.set(loop.seed, []);
      tries.get(loop.seed).push(loop);
      if (!best || loop.score < best.score) best = loop;
    }
    return best && best.offBy <= tolerance && isClean(best.quality);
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

  // Seeds whose loops look most runnable and still need their distance fixed.
  const worthAdjusting = (n) =>
    [...tries.keys()]
      .filter((seed) => !tries.get(seed).some((l) => l.offBy <= tolerance))
      .sort((x, y) => Math.min(...tries.get(x).map((l) => qualityPenalty(l.quality))) -
                      Math.min(...tries.get(y).map((l) => qualityPenalty(l.quality))))
      .slice(0, n);
  const fresh = (n) => Array.from({ length: n }, () => ({ seed: nextSeed++, lengthMeters: target }));

  // Round 1: several different loops at the target length.
  let done = await ask(fresh(seedsToTry));
  // Rounds 2 to 4: adjust the distance on the most runnable loops, and keep
  // trying new shapes in case none of them is clean.
  for (const [adjust, extra] of [[3, 3], [2, 2], [2, 0]]) {
    if (done || !tries.size) break;
    const requests = [...worthAdjusting(adjust).map((seed) => ({ seed, lengthMeters: nextLength(seed) })), ...fresh(extra)];
    if (!requests.length) break;
    done = await ask(requests);
  }

  if (!best) throw firstError || new Error('OpenRouteService returned no usable route');
  const q = best.quality;
  return {
    coords: best.coords,
    miles: Number((best.meters / METERS_PER_MILE).toFixed(2)),
    withinTolerance: best.offBy <= tolerance,
    seed: best.seed,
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
