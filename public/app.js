// Loop Builder web app.
// Demo mode shows saved sample loops. With the password, it asks the server
// for real loops from wherever you choose to start.

import { direction, reverseLoop, haversine } from './lib/geo.js';
import { toGpx } from './lib/gpx.js';

// Map imagery. OpenStreetMap's own tiles are fine for light personal use;
// swap in a tile provider if the site gets real traffic.
const TILES = {
  url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
};

// Demo mode uses saved loops from Boulder, CO in half-mile steps
// (see scripts/make-demo.js), so visitors never use the routing quota.
const DEMO = {
  start: { lat: 40.0176, lon: -105.2797 },
  distances: [],
};
fetch('/demo/index.json')
  .then((r) => r.json())
  .then((d) => { DEMO.distances = d.distances || []; })
  .catch(() => {});

// Closest saved demo distance to what was typed.
function demoDistance(typed) {
  if (!DEMO.distances.length) return null;
  return DEMO.distances.reduce((best, d) => (Math.abs(d - typed) < Math.abs(best - typed) ? d : best));
}

const PASSWORD_KEY = 'loop-builder-password';
const $ = (id) => document.getElementById(id);

const state = {
  password: readPassword(),
  start: null,       // { lat, lon, label }
  coords: null,      // current loop, [lon, lat] pairs, in the direction you'll run
  miles: null,
  withinTolerance: true,
  seed: null,
  demoVariant: 0,
  note: '',
};

// ---------- map ----------

const map = L.map('map', { zoomControl: false, attributionControl: false }).setView([39.5, -98.35], 4);
L.control.zoom({ position: 'topright' }).addTo(map);
// Map credit has to stay visible, so on phones it moves above the bottom panel.
L.control.attribution({ position: window.matchMedia('(min-width: 900px)').matches ? 'bottomright' : 'topleft' }).addTo(map);
L.tileLayer(TILES.url, { maxZoom: 19, attribution: TILES.attribution }).addTo(map);
const layer = L.layerGroup().addTo(map);

function panelPadding() {
  const panel = $('panel');
  const wide = window.matchMedia('(min-width: 900px)').matches;
  return wide
    ? { paddingTopLeft: [panel.offsetWidth + 40, 30], paddingBottomRight: [30, 30] }
    : { paddingTopLeft: [24, 24], paddingBottomRight: [24, panel.offsetHeight + 24] };
}

// Evenly spaced arrows along the route, about one every half mile.
function arrowPoints(coords) {
  const segs = [];
  let total = 0;
  for (let i = 1; i < coords.length; i++) {
    const d = haversine(coords[i - 1], coords[i]);
    segs.push(d);
    total += d;
  }
  const count = Math.max(4, Math.min(14, Math.round(total / 800)));
  const out = [];
  for (let n = 1; n <= count; n++) {
    let want = (total * n) / (count + 1);
    for (let i = 0; i < segs.length; i++) {
      if (want <= segs[i] && segs[i] > 0) {
        const [lon1, lat1] = coords[i];
        const [lon2, lat2] = coords[i + 1];
        const t = want / segs[i];
        const k = Math.cos((lat1 * Math.PI) / 180);
        // Screen angle: 0 points east, positive turns clockwise.
        const angle = (Math.atan2(-(lat2 - lat1), (lon2 - lon1) * k) * 180) / Math.PI;
        out.push({ lat: lat1 + (lat2 - lat1) * t, lon: lon1 + (lon2 - lon1) * t, angle });
        break;
      }
      want -= segs[i];
    }
  }
  return out;
}

function arrowIcon(angle) {
  return L.divIcon({
    className: 'arrow-icon',
    iconSize: [22, 22],
    iconAnchor: [11, 11],
    html: `<svg width="22" height="22" viewBox="-11 -11 22 22" style="transform: rotate(${angle.toFixed(1)}deg)">
      <path d="M-7,-7 L8,0 L-7,7 L-3,0 Z" fill="#3ccf9a" stroke="#1f2a44" stroke-width="1.5" stroke-linejoin="round"/>
    </svg>`,
  });
}

const startIcon = L.divIcon({ className: '', html: '<div class="start-icon"></div>', iconSize: [22, 22], iconAnchor: [11, 11] });

function drawStart() {
  layer.clearLayers();
  if (!state.start) return;
  L.marker([state.start.lat, state.start.lon], { icon: startIcon, keyboard: false }).addTo(layer);
  map.setView([state.start.lat, state.start.lon], 15);
}

function drawLoop() {
  layer.clearLayers();
  const latlngs = state.coords.map(([lon, lat]) => [lat, lon]);
  L.polyline(latlngs, { color: '#ffffff', weight: 9, opacity: 0.9 }).addTo(layer);
  const line = L.polyline(latlngs, { color: '#1f2a44', weight: 5 }).addTo(layer);
  for (const a of arrowPoints(state.coords)) {
    L.marker([a.lat, a.lon], { icon: arrowIcon(a.angle), keyboard: false, interactive: false }).addTo(layer);
  }
  const [lon, lat] = state.coords[0];
  L.marker([lat, lon], { icon: startIcon, keyboard: false }).addTo(layer);
  map.fitBounds(line.getBounds(), panelPadding());
}

// ---------- server calls ----------

async function post(path, body = {}) {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-password': state.password || '' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== '/api/unlock') {
    lock();
    throw new Error('The password stopped working, so you are back in demo mode.');
  }
  if (!res.ok) throw new Error(data.error || `Something went wrong (${res.status})`);
  return data;
}

// ---------- password ----------

function readPassword() {
  try { return localStorage.getItem(PASSWORD_KEY); } catch { return null; }
}
function savePassword(p) {
  try { p ? localStorage.setItem(PASSWORD_KEY, p) : localStorage.removeItem(PASSWORD_KEY); } catch {}
}

function lock() {
  state.password = null;
  savePassword(null);
  render();
}

$('lock-toggle').addEventListener('click', () => {
  if (state.password) return lock();
  const form = $('unlock-form');
  form.hidden = !form.hidden;
  if (!form.hidden) $('password').focus();
});

$('unlock-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const attempt = $('password').value;
  state.password = attempt;
  try {
    await post('/api/unlock');
    savePassword(attempt);
    $('password').value = '';
    $('unlock-form').hidden = true;
    $('unlock-error').hidden = true;
    state.start = null;
    state.coords = null;
    render();
    layer.clearLayers();
  } catch {
    state.password = null;
    $('unlock-error').hidden = false;
  }
});

// ---------- choosing a start ----------

function setStart(start) {
  state.start = start;
  state.coords = null;
  $('results').hidden = true;
  $('search').value = '';
  $('start-chosen').textContent = start.label;
  $('start-chosen').hidden = false;
  render();
  drawStart();
}

$('use-location').addEventListener('click', () => {
  if (!navigator.geolocation) return showError('This browser cannot share your location.');
  const btn = $('use-location');
  btn.disabled = true;
  btn.textContent = 'Finding you…';
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      btn.disabled = false;
      btn.textContent = 'Use my location';
      setStart({ lat: pos.coords.latitude, lon: pos.coords.longitude, label: 'Your current location' });
    },
    () => {
      btn.disabled = false;
      btn.textContent = 'Use my location';
      showError('Could not get your location. Check location permission for this site, or type an address.');
    },
    { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 }
  );
});

$('search-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const text = $('search').value.trim();
  if (!text) return;
  hideError();
  const list = $('results');
  list.innerHTML = '<li><button type="button" disabled>Searching…</button></li>';
  list.hidden = false;
  try {
    const { results } = await post('/api/geocode', { text });
    list.innerHTML = '';
    if (!results.length) {
      list.innerHTML = '<li><button type="button" disabled>No matches. Try adding the city.</button></li>';
      return;
    }
    for (const r of results) {
      const li = document.createElement('li');
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = r.label;
      b.addEventListener('click', () => setStart(r));
      li.append(b);
      list.append(li);
    }
  } catch (err) {
    list.hidden = true;
    showError(err.message);
  }
});

// ---------- distance ----------

for (const b of document.querySelectorAll('[data-step]')) {
  b.addEventListener('click', () => {
    const input = $('miles');
    const next = Math.min(26.2, Math.max(0.5, (Number(input.value) || 0) + Number(b.dataset.step)));
    input.value = String(Math.round(next * 10) / 10);
  });
}

// ---------- making a loop ----------

async function makeLoop({ newSeed = false } = {}) {
  hideError();
  const btn = $('make');
  btn.disabled = true;
  btn.textContent = 'Finding a loop…';
  try {
    let data;
    if (!state.password) {
      const typed = Number($('miles').value);
      const mi = demoDistance(typed);
      if (mi == null) throw new Error('Demo loops are still loading. Try again in a moment.');
      const res = await fetch(`/demo/loop-${mi}.json`);
      if (!res.ok) throw new Error('That demo loop is missing.');
      const saved = await res.json();
      const variant = saved.variants[state.demoVariant % saved.variants.length];
      data = { ...variant, seed: null };
      state.note = mi !== typed ? `The demo has loops in half-mile steps, so this is the ${mi} mi loop.` : '';
    } else {
      state.note = '';
      if (!state.start) throw new Error('Choose where to start first.');
      const miles = Number($('miles').value);
      data = await post('/api/loop', {
        lat: state.start.lat,
        lon: state.start.lon,
        miles,
        seed: newSeed || state.seed == null ? undefined : state.seed,
      });
    }
    state.coords = data.coords;
    state.miles = data.miles;
    state.withinTolerance = data.withinTolerance !== false;
    state.seed = data.seed ?? null;
    render(); // show the result first so the map knows how much the panel covers
    drawLoop();
  } catch (err) {
    showError(err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Make a loop';
  }
}

$('make').addEventListener('click', () => {
  state.demoVariant = 0;
  makeLoop({ newSeed: true });
});
$('again').addEventListener('click', () => {
  if (!state.password) {
    state.demoVariant += 1; // each demo distance has more than one saved loop
    return makeLoop();
  }
  if (state.seed == null) return makeLoop({ newSeed: true });
  state.seed += 10; // jump past the seeds already tried
  makeLoop();
});

$('flip').addEventListener('click', () => {
  if (!state.coords) return;
  state.coords = reverseLoop(state.coords);
  render();
  drawLoop();
});

// ---------- sharing the GPX ----------

const canShareFiles = (() => {
  try {
    return !!navigator.canShare && navigator.canShare({ files: [new File(['x'], 'x.gpx', { type: 'application/gpx+xml' })] });
  } catch {
    return false;
  }
})();

$('share').addEventListener('click', async () => {
  if (!state.coords) return;
  const name = `loop-${state.miles.toFixed(2)}mi-${direction(state.coords)}`;
  const gpx = toGpx(state.coords, `${state.miles.toFixed(2)} mi loop`);
  const file = new File([gpx], `${name}.gpx`, { type: 'application/gpx+xml' });

  if (canShareFiles) {
    try {
      await navigator.share({ files: [file], title: `${state.miles.toFixed(2)} mi loop` });
      return;
    } catch (err) {
      if (err.name === 'AbortError') return; // closed the share sheet
    }
  }
  const url = URL.createObjectURL(file);
  const a = Object.assign(document.createElement('a'), { href: url, download: file.name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});

// ---------- page state ----------

function showError(msg) {
  $('make-error').textContent = msg;
  $('make-error').hidden = false;
}
function hideError() {
  $('make-error').hidden = true;
}

function render() {
  const live = !!state.password;
  $('mode-badge').textContent = live ? 'Unlocked' : 'Demo';
  $('mode-badge').classList.toggle('live', live);
  $('lock-toggle').textContent = live ? 'Lock' : 'Unlock';
  $('demo-note').hidden = live;
  $('start-real').hidden = !live;
  $('start-demo').hidden = live;
  $('make').textContent = 'Make a loop';
  $('make').disabled = live && !state.start;

  const has = !!state.coords;
  $('result').hidden = !has;
  if (has) {
    $('result-miles').textContent = `${state.miles.toFixed(2)} mi`;
    $('result-dir').textContent = `· ${direction(state.coords)}`;
    $('result-warn').hidden = state.withinTolerance;
    $('result-note').textContent = state.note;
    $('result-note').hidden = !state.note;
    $('share').textContent = canShareFiles ? 'Share GPX' : 'Download GPX';
  }
}

render();
if (!state.password) {
  map.setView([DEMO.start.lat, DEMO.start.lon], 14);
}

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}
