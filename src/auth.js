// The site password. Visitors without it can only use demo mode.

import { timingSafeEqual } from 'node:crypto';

export function passwordOk(req) {
  const expected = process.env.SITE_PASSWORD;
  const given = req.headers['x-password'];
  if (!expected || !given) return false;
  const a = Buffer.from(String(given));
  const b = Buffer.from(String(expected));
  return a.length === b.length && timingSafeEqual(a, b);
}

// Vercel usually parses JSON bodies, but handle a raw string too.
export function jsonBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  try {
    return JSON.parse(req.body || '{}');
  } catch {
    return {};
  }
}

export function noStore(res) {
  res.setHeader('Cache-Control', 'no-store');
}
