// Major roads around a start point, from OpenStreetMap via the free
// Overpass API. Used to count how often a loop crosses one. Roads on a
// bridge or in a tunnel are left out, since running under or over them
// isn't a street crossing.

const OVERPASS = 'https://overpass-api.de/api/interpreter';
const MAJOR = '^(motorway|motorway_link|trunk|trunk_link|primary|primary_link|secondary|secondary_link)$';

export async function majorRoadsAround({ start, radiusMeters, fetchImpl = fetch, timeoutMs = 8000 }) {
  const [lon, lat] = start;
  const r = Math.round(Math.min(Math.max(radiusMeters, 800), 20000));
  const query =
    `[out:json][timeout:8];` +
    `way(around:${r},${lat.toFixed(5)},${lon.toFixed(5)})["highway"~"${MAJOR}"]["bridge"!="yes"]["tunnel"!="yes"];` +
    `out geom;`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(OVERPASS, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'running-loop-builder' },
      body: new URLSearchParams({ data: query }).toString(),
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const data = await res.json();
    return (data.elements || [])
      .filter((e) => Array.isArray(e.geometry))
      .map((e) => e.geometry.map((p) => [p.lon, p.lat]));
  } catch {
    return null; // crossings just won't be counted
  } finally {
    clearTimeout(timer);
  }
}
