// Daily limits, so the site can be open to anyone without one visitor, or
// a crowd, using up the routing quota.
//
// Each visitor gets 10 loops a day. Drawing strokes and address searches
// have their own, roomier caps. On top of that, the whole site stops a bit
// short of OpenRouteService's free daily quota, so the owner always has
// headroom. The owner's password skips all of it.
//
// Counts live in Upstash Redis (free tier, added through the Vercel
// Marketplace). The only things stored are counts, keyed by the day and a
// scrambled stand-in for the visitor's IP address that changes every day.
// No routes, places or real IP addresses. Keys expire after two days.
//
// Without Redis set up, the site stays password-only, as before.

import { createHmac } from 'node:crypto';
import { passwordOk } from './auth.js';

export const LIMITS = {
  loop: { perPerson: 10, pool: 'routing', units: 14 }, // a loop can take up to 14 routing calls
  route: { perPerson: 150, pool: 'routing', units: 2 }, // one drawn stroke
  search: { perPerson: 150, pool: 'search', units: 2 }, // one address lookup
  roads: { perPerson: 60, pool: 'roads', units: 1 }, // the road check on a drawn loop (OpenStreetMap only)
};
// Site-wide, per day. OpenRouteService allows 2,000 directions a day on
// the free plan; address suggestions have their own quota.
export const POOLS = { routing: 1500, search: 800, roads: 1500 };

const MESSAGES = {
  loop: "You've built 10 loops today. Come back tomorrow.",
  route: "You've drawn a lot today. Come back tomorrow.",
  roads: "You've drawn a lot today. Come back tomorrow.",
  search: "That's a lot of searches for one day. Tap the map to drop a pin instead, or come back tomorrow.",
  pool: 'Loop Builder is at its limit for today. Come back tomorrow.',
  down: "Loop Builder can't check today's limit right now. Try again in a minute.",
};

const TWO_DAYS = 2 * 24 * 60 * 60;

// Upstash's REST API, with either set of names the Vercel integration uses.
function upstashStore(env = process.env) {
  const url = env.KV_REST_API_URL || env.UPSTASH_REDIS_REST_URL;
  const token = env.KV_REST_API_TOKEN || env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return null;
  return {
    async incr(key, by) {
      const res = await fetch(`${url.replace(/\/$/, '')}/pipeline`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify([['INCRBY', key, by], ['EXPIRE', key, TWO_DAYS]]),
      });
      if (!res.ok) throw new Error(`Redis ${res.status}`);
      const [first] = await res.json();
      if (first.error) throw new Error(first.error);
      return Number(first.result);
    },
  };
}

// For tests and the fake dev server.
export function memoryStore() {
  const counts = new Map();
  return {
    counts,
    async incr(key, by) {
      const n = (counts.get(key) || 0) + by;
      counts.set(key, n);
      return n;
    },
  };
}

let store; // undefined: not looked up yet; null: not set up
export function setStore(s) { store = s; }
function getStore() {
  if (store === undefined) store = upstashStore();
  return store;
}

export function limitsReady() {
  return !!getStore();
}

// The day in New York, so "tomorrow" turns over at midnight Eastern.
export function today(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(now);
}

function visitor(req, day) {
  const ip = String(req.headers['x-real-ip'] || req.headers['x-forwarded-for'] || 'unknown').split(',')[0].trim();
  const secret = process.env.LIMIT_SALT || process.env.SITE_PASSWORD || process.env.ORS_API_KEY || 'loop-builder';
  return createHmac('sha256', secret).update(`${day}|${ip}`).digest('hex').slice(0, 24);
}

// Decides whether a request may go ahead.
// Returns { ok: true } or { ok: false, status, error }.
export async function gate(req, kind, now = new Date()) {
  if (passwordOk(req)) return { ok: true, owner: true };
  const s = getStore();
  if (!s) return { ok: false, status: 401, error: 'Wrong password' };

  const rule = LIMITS[kind];
  const day = today(now);
  const personKey = `lb:${day}:${kind}:${visitor(req, day)}`;
  const poolKey = `lb:${day}:pool:${rule.pool}`;
  try {
    const mine = await s.incr(personKey, 1);
    if (mine > rule.perPerson) {
      await s.incr(personKey, -1);
      return { ok: false, status: 429, error: MESSAGES[kind], limit: 'person' };
    }
    const all = await s.incr(poolKey, rule.units);
    if (all > POOLS[rule.pool]) {
      await s.incr(poolKey, -rule.units);
      await s.incr(personKey, -1);
      return { ok: false, status: 429, error: MESSAGES.pool, limit: 'site' };
    }
    return { ok: true, left: rule.perPerson - mine };
  } catch {
    return { ok: false, status: 503, error: MESSAGES.down };
  }
}
