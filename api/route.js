// POST /api/route
// Header: x-password: <SITE_PASSWORD> (optional once daily limits are set up)
// Body:   { "points": [[lon, lat], [lon, lat], ...] }   (2 to 40 points)
//         optional "avoid": [[lon, lat], ...] with exactly 2 points: the way
//         from the first point to the second that reuses least of this path
//         (closing a loop you drew yourself).
//         optional "roads": false skips the crossings and sidewalk check, so
//         the answer comes back faster (the page checks the loop later).
//
// A walking route through the points in order. The page uses it when you
// draw a new stretch of a loop, snapping your finger path to real streets.

import { routeThrough, routeBack } from '../src/ors.js';
import { jsonBody, noStore } from '../src/auth.js';
import { gate } from '../src/limits.js';

export default async function handler(req, res) {
  noStore(res);
  if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST' });
  if (!process.env.ORS_API_KEY) return res.status(500).json({ error: 'Server is missing ORS_API_KEY' });

  const points = jsonBody(req).points;
  const valid =
    Array.isArray(points) && points.length >= 2 && points.length <= 40 &&
    points.every((p) => Array.isArray(p) && Math.abs(Number(p[0])) <= 180 && Math.abs(Number(p[1])) <= 90);
  if (!valid) return res.status(400).json({ error: 'Send 2 to 40 points as [lon, lat]' });

  const avoid = jsonBody(req).avoid;
  const avoidOk = avoid === undefined || (
    Array.isArray(avoid) && avoid.length <= 3000 &&
    avoid.every((p) => Array.isArray(p) && Math.abs(Number(p[0])) <= 180 && Math.abs(Number(p[1])) <= 90)
  );
  if (!avoidOk) return res.status(400).json({ error: 'avoid must be up to 3000 points as [lon, lat]' });

  const roads = jsonBody(req).roads !== false;

  const pass = await gate(req, 'route');
  if (!pass.ok) return res.status(pass.status).json({ error: pass.error, limit: pass.limit });

  try {
    const pts = points.map(([a, b]) => [Number(a), Number(b)]);
    const route = avoid && pts.length === 2
      ? await routeBack({ apiKey: process.env.ORS_API_KEY, from: pts[0], to: pts[1], avoid: avoid.map(([a, b]) => [Number(a), Number(b)]), roads })
      : await routeThrough({ apiKey: process.env.ORS_API_KEY, points: pts, roads });
    return res.status(200).json(route);
  } catch (err) {
    return res.status(err.status === 429 ? 429 : 502).json({ error: err.message });
  }
}
