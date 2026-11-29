// POST /api/route
// Header: x-password: <SITE_PASSWORD>
// Body:   { "points": [[lon, lat], [lon, lat], ...] }   (2 to 40 points)
//
// A walking route through the points in order. The page uses it when you
// draw a new stretch of a loop, snapping your finger path to real streets.

import { routeThrough } from '../src/ors.js';
import { passwordOk, jsonBody, noStore } from '../src/auth.js';

export default async function handler(req, res) {
  noStore(res);
  if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST' });
  if (!passwordOk(req)) return res.status(401).json({ error: 'Wrong password' });
  if (!process.env.ORS_API_KEY) return res.status(500).json({ error: 'Server is missing ORS_API_KEY' });

  const points = jsonBody(req).points;
  const valid =
    Array.isArray(points) && points.length >= 2 && points.length <= 40 &&
    points.every((p) => Array.isArray(p) && Math.abs(Number(p[0])) <= 180 && Math.abs(Number(p[1])) <= 90);
  if (!valid) return res.status(400).json({ error: 'Send 2 to 40 points as [lon, lat]' });

  try {
    const route = await routeThrough({ apiKey: process.env.ORS_API_KEY, points: points.map(([a, b]) => [Number(a), Number(b)]) });
    return res.status(200).json(route);
  } catch (err) {
    return res.status(err.status === 429 ? 429 : 502).json({ error: err.message });
  }
}
