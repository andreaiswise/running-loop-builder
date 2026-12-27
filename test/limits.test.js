import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { gate, setStore, memoryStore, limitsReady, today, LIMITS, POOLS } from '../src/limits.js';
import statusHandler from '../api/status.js';

process.env.SITE_PASSWORD = 'right-password';

const visitor = (ip) => ({ headers: { 'x-forwarded-for': ip } });
const NOON = new Date('2027-03-10T17:00:00Z');

let store;
beforeEach(() => {
  store = memoryStore();
  setStore(store);
});

test('without a counter store the site stays password-only', async () => {
  setStore(null);
  assert.equal(limitsReady(), false);
  assert.equal((await gate(visitor('1.2.3.4'), 'loop')).status, 401);
  assert.equal((await gate({ headers: { 'x-password': 'right-password' } }, 'loop')).ok, true);
});

test('ten loops a day per visitor, then come back tomorrow', async () => {
  for (let i = 0; i < 10; i++) {
    const r = await gate(visitor('1.2.3.4'), 'loop', NOON);
    assert.equal(r.ok, true);
    assert.equal(r.left, 9 - i);
  }
  const over = await gate(visitor('1.2.3.4'), 'loop', NOON);
  assert.equal(over.ok, false);
  assert.equal(over.status, 429);
  assert.match(over.error, /10 loops today\. Come back tomorrow/);

  // Someone else is unaffected, and so is the same visitor the next day.
  assert.equal((await gate(visitor('5.6.7.8'), 'loop', NOON)).ok, true);
  assert.equal((await gate(visitor('1.2.3.4'), 'loop', new Date('2027-03-11T17:00:00Z'))).ok, true);
});

test('the password skips the limits', async () => {
  const owner = { headers: { 'x-forwarded-for': '1.2.3.4', 'x-password': 'right-password' } };
  for (let i = 0; i < 25; i++) assert.equal((await gate(owner, 'loop', NOON)).ok, true);
  assert.equal(store.counts.size, 0);
});

test('the whole site stops before the routing quota runs out', async () => {
  const perLoop = LIMITS.loop.units;
  const fits = Math.floor(POOLS.routing / perLoop);
  for (let i = 0; i < fits; i++) {
    assert.equal((await gate(visitor(`10.0.${Math.floor(i / 200)}.${i % 200}`), 'loop', NOON)).ok, true);
  }
  const over = await gate(visitor('9.9.9.9'), 'loop', NOON);
  assert.equal(over.ok, false);
  assert.match(over.error, /at its limit for today/);
  // The turned-away visitor wasn't charged a loop.
  const mineKey = [...store.counts.keys()].find((k) => k.includes(':loop:') && store.counts.get(k) === 0);
  assert.ok(mineKey);
});

test('no IP addresses are stored, only a daily stand-in', async () => {
  await gate(visitor('203.0.113.7'), 'loop', NOON);
  const keys = [...store.counts.keys()].join(' ');
  assert.doesNotMatch(keys, /203\.0\.113\.7/);
  assert.match(keys, new RegExp(`lb:${today(NOON)}:loop:[0-9a-f]{24}`));
});

test('a broken counter store turns visitors away instead of letting them through', async () => {
  setStore({ incr: async () => { throw new Error('down'); } });
  const r = await gate(visitor('1.2.3.4'), 'loop');
  assert.equal(r.ok, false);
  assert.equal(r.status, 503);
});

test('the day turns over at midnight in New York', () => {
  assert.equal(today(new Date('2027-03-11T04:30:00Z')), '2027-03-10'); // 11:30pm EST
  assert.equal(today(new Date('2027-03-11T05:30:00Z')), '2027-03-11');
});

test('status tells the page whether it is open', () => {
  const res = { body: null, status() { return this; }, setHeader() {}, json(b) { this.body = b; return this; } };
  statusHandler({ method: 'GET', headers: {} }, res);
  assert.deepEqual(res.body, { open: true });
});
