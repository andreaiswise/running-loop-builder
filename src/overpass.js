// Road data around a start point, from OpenStreetMap via the free Overpass
// API:
//   - major roads (full shape), to count how often a loop crosses one.
//     Roads on a bridge or in a tunnel are left out, since running under or
//     over them isn't a street crossing.
//   - busier roads tagged as having sidewalks (full shape). Where sidewalks
//     aren't drawn as their own paths, this tag is often the only sign
//     they exist, so a loop along such a road isn't marked "no sidewalk".
//   - residential streets (just the middle point of each), to aim loops
//     through neighborhoods.
// If Overpass is slow or down, loops still work without this data.

const OVERPASS = 'https://overpass-api.de/api/interpreter';
const MAJOR = '^(motorway|motorway_link|trunk|trunk_link|primary|primary_link|secondary|secondary_link)$';
const RESIDENTIAL = '^(residential|living_street)$';
const BUSY = '^(trunk|trunk_link|primary|primary_link|secondary|secondary_link|tertiary|tertiary_link|unclassified)$';
const HAS_SIDEWALK = /^(both|left|right|yes|separate)$/;
const SIDE_TAGS = ['sidewalk:both', 'sidewalk:left', 'sidewalk:right'];
export const hasSidewalkTag = (tags = {}) =>
  HAS_SIDEWALK.test(tags.sidewalk || '') || SIDE_TAGS.some((k) => /^(yes|separate)$/.test(tags[k] || ''));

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

// { major: [line, ...], sidewalked: [line, ...] }, each line [[lon, lat], ...],
// or null if Overpass couldn't be reached.
export async function roadsAround({ start, radiusMeters, fetchImpl = fetch, timeoutMs = 8000 }) {
  const a = around(start, radiusMeters);
  const busy = `way${a}["highway"~"${BUSY}"]`;
  const elements = await query(
    `[out:json][timeout:8];(way${a}["highway"~"${MAJOR}"]["bridge"!="yes"]["tunnel"!="yes"];` +
      `${busy}["sidewalk"];${busy}["sidewalk:both"];${busy}["sidewalk:left"];${busy}["sidewalk:right"];);out geom;`,
    fetchImpl,
    timeoutMs
  );
  if (!elements) return null;
  const line = (e) => e.geometry.map((p) => [p.lon, p.lat]);
  const ways = elements.filter((e) => Array.isArray(e.geometry));
  const isMajor = (e) =>
    !e.tags || (new RegExp(MAJOR).test(e.tags.highway || '') && e.tags.bridge !== 'yes' && e.tags.tunnel !== 'yes');
  return {
    major: ways.filter(isMajor).map(line),
    sidewalked: ways.filter((e) => hasSidewalkTag(e.tags)).map(line),
  };
}

export async function majorRoadsAround(opts) {
  return (await roadsAround(opts))?.major ?? null;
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
