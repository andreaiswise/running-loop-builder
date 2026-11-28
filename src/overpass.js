// Road data around a start point, from OpenStreetMap via the free Overpass
// API:
//   - major roads (full shape), to count how often a loop crosses one.
//     Roads on a bridge or in a tunnel are left out, since running under or
//     over them isn't a street crossing.
//   - residential streets (just the middle point of each), to aim loops
//     through neighborhoods.
// If Overpass is slow or down, loops still work without this data.

const OVERPASS = 'https://overpass-api.de/api/interpreter';
const MAJOR = '^(motorway|motorway_link|trunk|trunk_link|primary|primary_link|secondary|secondary_link)$';
const RESIDENTIAL = '^(residential|living_street)$';

async function query(ql, fetchImpl, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(OVERPASS, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'running-loop-builder' },
      body: new URLSearchParams({ data: ql }).toString(),
      signal: controller.signal,
    });
    if (!res.ok) return null;
    return (await res.json()).elements || [];
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

const around = (start, radiusMeters) => {
  const [lon, lat] = start;
  const r = Math.round(Math.min(Math.max(radiusMeters, 800), 20000));
  return `(around:${r},${lat.toFixed(5)},${lon.toFixed(5)})`;
};

export async function majorRoadsAround({ start, radiusMeters, fetchImpl = fetch, timeoutMs = 8000 }) {
  const elements = await query(
    `[out:json][timeout:8];way${around(start, radiusMeters)}["highway"~"${MAJOR}"]["bridge"!="yes"]["tunnel"!="yes"];out geom;`,
    fetchImpl,
    timeoutMs
  );
  if (!elements) return null;
  return elements.filter((e) => Array.isArray(e.geometry)).map((e) => e.geometry.map((p) => [p.lon, p.lat]));
}

export async function residentialAround({ start, radiusMeters, fetchImpl = fetch, timeoutMs = 8000 }) {
  const elements = await query(
    `[out:json][timeout:8];way${around(start, radiusMeters)}["highway"~"${RESIDENTIAL}"];out ids center qt;`,
    fetchImpl,
    timeoutMs
  );
  if (!elements) return null;
  return elements.filter((e) => e.center).map((e) => [e.center.lon, e.center.lat]);
}
