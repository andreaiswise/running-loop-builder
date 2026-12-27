// Runs the site on your computer at http://localhost:3000
//
//   npm run dev              real routing; needs ORS_API_KEY and SITE_PASSWORD in .env
//   npm run dev -- --fake    made-up loops, no keys needed (password: test)
//   add --open               open to everyone, with daily limits counted in memory

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { readFileSync, existsSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';

const fake = process.argv.includes('--fake');

if (existsSync('.env')) {
  for (const line of readFileSync('.env', 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
  }
}

if (fake) {
  process.env.SITE_PASSWORD = 'test';
  process.env.ORS_API_KEY = 'fake';
  const { fakeFetch } = await import('../test/helpers.js');
  // Made-up roads around Chautauqua Park: busy roads to the north, a farm
  // track to the east, a highway nearby, and neighborhoods to the south
  // and west, so you can see the search pick the neighborhoods.
  const LAT = 39.999, LON = -105.2817;
  const loops = fakeFetch({
    distanceFactor: 1,

    typeAt: (lon, lat) => (lat > LAT + 0.006 ? 2 : lon > LON + 0.008 ? 5 : 3),
    roads: [[[-105.268, 39.95], [-105.268, 40.06]]],
    residential: Array.from({ length: 60 }, (_, i) => [LON - 0.02 + (i % 10) * 0.001, LAT - 0.012 + Math.floor(i / 10) * 0.001]),
  }).impl;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url).includes('/pelias/')) {
      const text = new URL(url).searchParams.get('text').toLowerCase();
      const all = [
        { properties: { label: 'Boulder, CO, USA', layer: 'locality' }, geometry: { coordinates: [-105.2705, 40.0150] } },
        { properties: { label: 'Pearl Street Mall, Boulder, CO', layer: 'venue' }, geometry: { coordinates: [-105.2797, 40.0176] } },
        { properties: { label: 'Chautauqua Park, Boulder, CO', layer: 'venue' }, geometry: { coordinates: [-105.2817, 39.9990] } },
      ];
      const words = text.split(/\s+/);
      const features = all.filter((f) => words.every((w) => f.properties.label.toLowerCase().includes(w)));
      return { ok: true, json: async () => ({ features }) };
    }
    if (false) {
      return {
        ok: true,
        json: async () => ({
          features: [
            { properties: { label: 'Pearl Street Mall, Boulder, CO' }, geometry: { coordinates: [-105.2797, 40.0176] } },
            { properties: { label: 'Chautauqua Park, Boulder, CO' }, geometry: { coordinates: [-105.2817, 39.9990] } },
          ],
        }),
      };
    }
    if (String(url).includes('api.heigit.org') || String(url).includes('overpass')) return loops(url, init);
    return realFetch(url, init);
  };
}

if (process.argv.includes('--open')) {
  const { setStore, memoryStore } = await import('../src/limits.js');
  setStore(memoryStore());
}

const handlers = {
  '/api/loop': (await import('../api/loop.js')).default,
  '/api/geocode': (await import('../api/geocode.js')).default,
  '/api/unlock': (await import('../api/unlock.js')).default,
  '/api/route': (await import('../api/route.js')).default,
  '/api/roads': (await import('../api/roads.js')).default,
  '/api/status': (await import('../api/status.js')).default,
};

const TYPES = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.png': 'image/png', '.webmanifest': 'application/manifest+json',
};

// Minimal stand-in for Vercel's request and response helpers.
function vercelRes(res) {
  return {
    status(code) { res.statusCode = code; return this; },
    setHeader(k, v) { res.setHeader(k, v); },
    json(body) { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(body)); return this; },
  };
}

createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const handler = handlers[url.pathname];
  if (handler) {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    let body = {};
    try { body = raw ? JSON.parse(raw) : {}; } catch {}
    req.body = body;
    req.query = Object.fromEntries(url.searchParams);
    return handler(req, vercelRes(res));
  }
  const path = normalize(url.pathname === '/' ? '/index.html' : url.pathname).replace(/^(\.\.[/\\])+/, '');
  try {
    const file = await readFile(join('public', path));
    res.setHeader('Content-Type', TYPES[extname(path)] || 'application/octet-stream');
    res.end(file);
  } catch {
    res.statusCode = 404;
    res.end('Not found');
  }
}).listen(3000, () => console.log(`http://localhost:3000${fake ? '  (fake routing, password: test)' : ''}`));
