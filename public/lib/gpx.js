// Turns a loop ([lon, lat] points) into a GPX file for navigation apps.
//
// Kept deliberately plain so picky importers accept it (RunGo's rejected
// an early version): the full standard header, no repeated points, and
// the line simplified to the points that matter for its shape, since
// edited loops carry a point every 15 m and some importers fail on
// thousands of points.

import { haversine } from './geo.js';

const escapeXml = (s) =>
  String(s).replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' })[c]);

// Distance in meters from p to the segment a-b (flat approximation, fine
// at street scale).
function offLine(p, a, b) {
  const k = Math.cos((a[1] * Math.PI) / 180) * 111320;
  const ax = a[0] * k, ay = a[1] * 110540, bx = b[0] * k, by = b[1] * 110540, px = p[0] * k, py = p[1] * 110540;
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

// Drop points that sit within `tolerance` meters of the line between their
// neighbors (Douglas-Peucker), so straight stretches become two points.
export function simplify(coords, tolerance = 2) {
  if (coords.length < 3) return coords;
  const keep = new Uint8Array(coords.length);
  keep[0] = keep[coords.length - 1] = 1;
  const stack = [[0, coords.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let worst = -1, worstD = tolerance;
    for (let i = a + 1; i < b; i++) {
      const d = offLine(coords[i], coords[a], coords[b]);
      if (d > worstD) { worst = i; worstD = d; }
    }
    if (worst > 0) {
      keep[worst] = 1;
      stack.push([a, worst], [worst, b]);
    }
  }
  return coords.filter((_, i) => keep[i]);
}

export function cleanForExport(coords) {
  const deduped = coords.filter((c, i) => i === 0 || haversine(c, coords[i - 1]) > 0.5);
  // A closed loop: split it in half so simplifying can't collapse it to the
  // single point where it starts and ends.
  const mid = Math.floor(deduped.length / 2);
  if (mid < 2) return deduped;
  return [...simplify(deduped.slice(0, mid + 1)), ...simplify(deduped.slice(mid)).slice(1)];
}

export function toGpx(coords, name) {
  const points = cleanForExport(coords)
    .map(([lon, lat]) => `      <trkpt lat="${lat.toFixed(6)}" lon="${lon.toFixed(6)}"/>`)
    .join('\n');
  const title = escapeXml(name);

  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Loop Builder"
  xmlns="http://www.topografix.com/GPX/1/1"
  xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
  xsi:schemaLocation="http://www.topografix.com/GPX/1/1 http://www.topografix.com/GPX/1/1/gpx.xsd">
  <metadata>
    <name>${title}</name>
  </metadata>
  <trk>
    <name>${title}</name>
    <trkseg>
${points}
    </trkseg>
  </trk>
</gpx>
`;
}
