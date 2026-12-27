// POST /api/roads
// Header: x-password: <SITE_PASSWORD> (optional once daily limits are set up)
// Body:   { "coords": [[lon, lat], ...], "waytypes": [[from, to, type], ...] }
//
// The crossings and sidewalk check for a loop you drew yourself. Strokes
// come back from /api/route without it so they show right away; once the
// loop is closed, the page sends the whole loop here and fills in the
// warnings when the answer arrives. Returns { waytypes, crossings }.

import { withRoadData } from '../src/ors.js';
import { jsonBody, noStore } from '../src/auth.js';
import { gate } from '../src/limits.js';

const MAX_POINTS = 6000; // a marathon-length loop, densified every 15 m

export default async function handler(req, res) {
  noStore(res);
  if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST' });

  const { coords, waytypes } = jsonBody(req);
  const coordsOk =
    Array.isArray(coords) && coords.length >= 2 && coords.length <= MAX_POINTS &&
    coords.every((p) => Array.isArray(p) && Math.abs(Number(p[0])) <= 180 && Math.abs(Number(p[1])) <= 90);
  const last = Array.isArray(coords) ? coords.length - 1 : -1;
  const typesOk =
    Array.isArray(waytypes) && waytypes.length <= MAX_POINTS &&
    waytypes.every((w) => Array.isArray(w) && w.length === 3 && w.every(Number.isInteger) && w[0] >= 0 && w[1] <= last && w[0] <= w[1]);
  if (!coordsOk || !typesOk) return res.status(400).json({ error: `Send up to ${MAX_POINTS} coords as [lon, lat] with matching waytypes` });

  const pass = await gate(req, 'roads');
  if (!pass.ok) return res.status(pass.status).json({ error: pass.error, limit: pass.limit });

  const route = { coords: coords.map(([a, b]) => [Number(a), Number(b)]), waytypes };
  const checked = await withRoadData(route);
  return res.status(200).json({ waytypes: checked.waytypes, crossings: checked.crossings });
}
