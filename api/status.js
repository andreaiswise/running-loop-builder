// GET /api/status
// Tells the page whether the site is open to everyone (daily limits are
// set up) or needs the password.

import { limitsReady } from '../src/limits.js';
import { noStore } from '../src/auth.js';

export default function handler(req, res) {
  noStore(res);
  return res.status(200).json({ open: limitsReady() });
}
