// POST /api/loop
// Header: x-password: <SITE_PASSWORD> (optional once daily limits are set up)
// Body:   { "lat": 40.0176, "lon": -105.2797, "miles": 6 }
//
// Returns one loop that starts and ends at that point. The start point
// arrives in the request body (not the URL, which servers tend to log) and
// is never stored.

import { findLoop } from '../src/ors.js';
import { jsonBody, noStore } from '../src/auth.js';
import { gate } from '../src/limits.js';

const MIN_MILES = 0.5;
const MAX_MILES = 26.2;

export default async function handler(req, res) {
  noStore(res);
  if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST' });
  if (!process.env.ORS_API_KEY) return res.status(500).json({ error: 'Server is missing ORS_API_KEY' });

  const { lat, lon, miles, seed } = jsonBody(req);
  const la = Number(lat), lo = Number(lon), mi = Number(miles);
  if (!Number.isFinite(la) || !Number.isFinite(lo) || Math.abs(la) > 90 || Math.abs(lo) > 180) {
    return res.status(400).json({ error: 'Pick a starting point first' });
  }
  if (!Number.isFinite(mi) || mi < MIN_MILES || mi > MAX_MILES) {
    return res.status(400).json({ error: `Distance must be ${MIN_MILES} to ${MAX_MILES} miles` });
  }

  const pass = await gate(req, 'loop');
  if (!pass.ok) return res.status(pass.status).json({ error: pass.error, limit: pass.limit });

  try {
    const loop = await findLoop({
      apiKey: process.env.ORS_API_KEY,
      start: [lo, la],
      miles: mi,
      startSeed: Number.isFinite(Number(seed)) ? Number(seed) : undefined,
    });
    return res.status(200).json({ requestedMiles: mi, ...loop });
  } catch (err) {
    return res.status(err.status === 429 ? 429 : 502).json({ error: err.message });
  }
}
