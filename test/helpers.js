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

// A stand-in for OpenRouteService and Overpass.
//   distanceFactor   how much longer than the straight lines a route comes back
//   typeAt(lon, lat) way type for each point (3 = street, 2 = busy road, 5 = track)
//   roads            major roads for Overpass ([[lon, lat], ...] each)
//   residential      residential street centers for Overpass ([lon, lat] each)
//   sidewalkRoads    busier roads OpenStreetMap tags with sidewalks ([[lon, lat], ...] each)
export function fakeFetch({
  distanceFactor = 1, typeAt = () => 3, roads = [], residential = [], failWith, rejectQuiet = false, failOverpass = false,
  spurs = false, sidewalkRoads = [],
} = {}) {
  const calls = [];
  const overpassCalls = [];
  const impl = async (url, init) => {
    if (String(url).includes('overpass')) {
      const ql = new URLSearchParams(init.body).get('data');
      overpassCalls.push(ql);
      if (failOverpass) throw new Error('overpass down');
      const elements = ql.includes('residential')
        ? residential.map(([lon, lat], id) => ({ type: 'way', id, center: { lon, lat } }))
        : [
            ...roads.map((r) => ({ geometry: r.map(([lon, lat]) => ({ lon, lat })) })),
            ...sidewalkRoads.map((r) => ({ tags: { highway: 'tertiary', sidewalk: 'both' }, geometry: r.map(([lon, lat]) => ({ lon, lat })) })),
          ];
      return { ok: true, json: async () => ({ elements }) };
    }
    const body = JSON.parse(init.body);
    calls.push(body);
    if (failWith) {
      return { ok: false, status: failWith, json: async () => ({ error: { message: 'quota exceeded' } }) };
    }
    if (rejectQuiet && body.options.profile_params) {
      return { ok: false, status: 400, json: async () => ({ error: { message: 'Parameter not supported' } }) };
    }
    return fakeRouteThrough(body.coordinates, { distanceFactor, typeAt, spurs });
  };
  return { impl, calls, overpassCalls };
}

// A route through points in order: a slightly bent line between each pair,
// on ordinary streets, turning at each point.
// spurs: at each corner, run 200 m down a side street and back, the way a
// real router does when a corner sits partway down a dead end.
export function fakeRouteThrough(points, { distanceFactor = 1, typeAt = () => 3, spurs = false } = {}) {
  const coords = [points[0]];
  const wayPoints = [0];
  for (let i = 1; i < points.length; i++) {
    const [x0, y0] = points[i - 1], [x1, y1] = points[i];
    for (let k = 1; k <= 12; k++) {
      const t = k / 12;
      const bend = Math.sin(Math.PI * t) * 0.0004;
      coords.push([x0 + (x1 - x0) * t + bend, y0 + (y1 - y0) * t]);
    }
    if (spurs && i < points.length - 1) {
      const base = coords.at(-1);
      const out = [1, 2, 3, 4].map((k) => [base[0] + k * 0.0006, base[1] + k * 0.0002]);
      coords.push(...out, ...out.slice(0, -1).reverse(), base);
    }
    wayPoints.push(coords.length - 1);
  }
  const n = coords.length - 1;
  // Way types per point, merged into ranges.
  const waytypes = [];
  for (let i = 0; i < n; i++) {
    const t = typeAt(coords[i][0], coords[i][1]);
    const last = waytypes.at(-1);
    if (last && last[2] === t && last[1] === i) last[1] = i + 1;
    else waytypes.push([i, i + 1, t]);
  }
  const steps = wayPoints.slice(0, -1).map((w, i) => ({ type: i ? i % 2 : 11, name: `Edit St ${i}`, way_points: [w, wayPoints[i + 1]] }));
  steps.push({ type: 10, name: steps.at(-1).name, way_points: [n, n] });
  return {
    ok: true,
    status: 200,
    json: async () => ({
      features: [{
        geometry: { coordinates: coords },
        properties: {
          summary: { distance: lineLength(coords) * distanceFactor },
          extras: { waytypes: { values: waytypes } },
          segments: [{ steps }],
          way_points: wayPoints,
        },
      }],
    }),
  };
}
