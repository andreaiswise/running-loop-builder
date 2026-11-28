// POST /api/geocode
// Header: x-password: <SITE_PASSWORD>
// Body:   { "text": "123 Main St, Madison WI" }
//
// Up to five matching places in the US. The search text goes in the body
// so addresses don't end up in server logs.

import { searchAddress } from '../src/ors.js';
import { passwordOk, jsonBody, noStore } from '../src/auth.js';

export default async function handler(req, res) {
  noStore(res);
  if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST' });
  if (!passwordOk(req)) return res.status(401).json({ error: 'Wrong password' });
  if (!process.env.ORS_API_KEY) return res.status(500).json({ error: 'Server is missing ORS_API_KEY' });

  const text = String(jsonBody(req).text || '').trim().slice(0, 200);
  if (text.length < 3) return res.status(400).json({ error: 'Type a little more of the address' });

  try {
    const results = await searchAddress({ apiKey: process.env.ORS_API_KEY, text });
    return res.status(200).json({ results });
  } catch (err) {
    return res.status(502).json({ error: err.message });
  }
}
