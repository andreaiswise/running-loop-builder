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

export function fakeFetch({ fudge = () => 1, failWith } = {}) {
  const calls = [];
  const impl = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push(body);
    if (failWith) {
      return { ok: false, status: failWith, json: async () => ({ error: { message: 'quota exceeded' } }) };
    }
    const { length, seed } = body.options.round_trip;
    const coords = fakeLoop(body.coordinates[0], length * fudge(seed, calls.length));
    return {
      ok: true,
      status: 200,
      json: async () => ({
        features: [{ geometry: { coordinates: coords }, properties: { summary: { distance: lineLength(coords) } } }],
      }),
    };
  };
  return { impl, calls };
}
