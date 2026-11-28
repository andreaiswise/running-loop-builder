// POST /api/unlock
// Header: x-password: <SITE_PASSWORD>
// Lets the page check a password before saving it in the browser.

import { passwordOk, noStore } from '../src/auth.js';

export default function handler(req, res) {
  noStore(res);
  if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST' });
  if (!passwordOk(req)) return res.status(401).json({ ok: false });
  return res.status(200).json({ ok: true });
}
