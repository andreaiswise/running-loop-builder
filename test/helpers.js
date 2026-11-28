// A stand-in for OpenRouteService so tests run offline.
// It returns a wobbly counterclockwise loop around home whose length is the
// requested length times a per-seed fudge factor, imitating how ORS misses.

import { lineLength } from '../public/lib/geo.js';

export const DEMO_START = [-105.2797, 40.0176]; // Pearl Street Mall, Boulder, CO (public demo spot)

export function fakeLoop(home, lengthMeters, steps = 120) {
  const [lon0, lat0] = home;
  // Rough radius for a circle of this circumference, in degrees of latitude.
  const r = lengthMeters / (2 * Math.PI) / 111_320;
  const k = Math.cos((lat0 * Math.PI) / 180);
  const coords = [];
  for (let i = 0; i <= steps; i++) {
    const t = (i / steps) * 2 * Math.PI;
    const wobble = 1 + 0.15 * Math.sin(3 * t);
    // Circle that passes through home: center is offset east of home.
    const x = r * wobble * (Math.cos(t + Math.PI) + 1);
    const y = r * wobble * Math.sin(t + Math.PI);
    coords.push([lon0 + x / k, lat0 + y]);
  }
  coords[coords.length - 1] = coords[0];
  // The wobble adds length, so scale the shape around home to hit the request exactly.
  const s = lengthMeters / lineLength(coords);
  return coords.map(([lon, lat]) => [lon0 + (lon - lon0) * s, lat0 + (lat - lat0) * s]);
}

// fudge(seed, n):    how far off the requested length a loop comes back
// shape(seed):       { questionable: share of the loop on tracks/paths,
//                      turns, stateRoad: share on state roads }
// roads:             major roads the Overpass stand-in returns ([[lon, lat], ...] each)
export function fakeFetch({ fudge = () => 1, failWith, shape = () => ({}), roads = [], rejectQuiet = false } = {}) {
  const calls = [];
  const overpassCalls = [];
  const impl = async (url, init) => {
    if (String(url).includes('overpass')) {
      overpassCalls.push(init.body);
      return {
        ok: true,
        json: async () => ({ elements: roads.map((r) => ({ geometry: r.map(([lon, lat]) => ({ lon, lat })) })) }),
      };
    }
    const body = JSON.parse(init.body);
    calls.push(body);
    if (failWith) {
      return { ok: false, status: failWith, json: async () => ({ error: { message: 'quota exceeded' } }) };
    }
    if (rejectQuiet && body.options.profile_params) {
      return { ok: false, status: 400, json: async () => ({ error: { message: 'Parameter not supported' } }) };
    }
    const { length, seed } = body.options.round_trip;
    const coords = fakeLoop(body.coordinates[0], length * fudge(seed, calls.length));
    const { questionable = 0, turns = 6, stateRoad = 0 } = shape(seed);
    const n = coords.length - 1;
    const waytypes = [];
    let i = 0;
    const add = (share, type) => {
      const to = Math.min(n, i + Math.round(n * share));
      if (to > i) waytypes.push([i, to, type]);
      i = to;
    };
    add(questionable, 5);
    add(stateRoad, 1);
    if (i < n) waytypes.push([i, n, 3]);
    const steps = [{ type: 11 }, ...Array.from({ length: turns }, (_, k) => ({ type: k % 2 })), { type: 10 }];
    return {
      ok: true,
      status: 200,
      json: async () => ({
        features: [{
          geometry: { coordinates: coords },
          properties: {
            summary: { distance: lineLength(coords) },
            extras: { waytypes: { values: waytypes } },
            segments: [{ steps }],
          },
        }],
      }),
    };
  };
  return { impl, calls, overpassCalls };
}
