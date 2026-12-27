// POST /api/geocode
// Header: x-password: <SITE_PASSWORD> (optional once daily limits are set up)
// Body:   { "text": "123 Main St, Madi", "near": { "lat": 40.0, "lon": -105.3 } }
//
// Up to six suggested places in the US, for the address box as you type.
// "near" is optional. Everything goes in the body so addresses don't end
// up in server logs.

import { searchAddress } from '../src/ors.js';
import { jsonBody, noStore } from '../src/auth.js';
import { gate } from '../src/limits.js';

export default async function handler(req, res) {
  noStore(res);
  if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST' });
  if (!process.env.ORS_API_KEY) return res.status(500).json({ error: 'Server is missing ORS_API_KEY' });

  const body = jsonBody(req);
  const text = String(body.text || '').trim().slice(0, 200);
  if (text.length < 3) return res.status(400).json({ error: 'Type a little more of the address' });
  const lat = Number(body.near?.lat), lon = Number(body.near?.lon);
  const near = Number.isFinite(lat) && Number.isFinite(lon) ? { lat, lon } : undefined;

  const pass = await gate(req, 'search');
  if (!pass.ok) return res.status(pass.status).json({ error: pass.error, limit: pass.limit });

  try {
    const results = await searchAddress({ apiKey: process.env.ORS_API_KEY, text, near });
    return res.status(200).json({ results });
  } catch (err) {
    return res.status(err.status === 429 ? 429 : 502).json({ error: err.message });
  }
}
