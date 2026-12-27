// Loop Builder web app.
// Once the server's daily limits are set up (src/limits.js), it's open to
// everyone: first-time visitors get a short tour, then real loops from
// wherever they start. Until then, the tour ends at a password screen.
// The password also skips the daily limits.

import { direction, reverseLoop, haversine, lineLength } from './lib/geo.js';
import { toGpx } from './lib/gpx.js';
import { flipRoute, summarize } from './lib/legs.js';
import { trimSpurs } from './lib/spurs.js';
import { straightenHops } from './lib/hops.js';
import { densify, erase, openEnds, gaps, connect, totalMiles, finishedLoop, startWith } from './lib/pieces.js';

// Map imagery. OpenStreetMap's own tiles are fine for light personal use;
// swap in a tile provider if the site gets real traffic.
const TILES = {
  url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
};

// The tour draws on a loop saved ahead of time from a public spot in
// Boulder, CO (see scripts/make-demo.js), so visitors never use the routing
// quota.
const TOUR_LOOP = '/demo/loop-3.5.json';
const TOUR_SEEN_KEY = 'loop-builder-toured';

const PASSWORD_KEY = 'loop-builder-password';
const OPEN_KEY = 'loop-builder-open'; // last answer from /api/status, so the page starts in the right mode
const $ = (id) => document.getElementById(id);

const state = {
  password: readPassword(),
  open: readOpen(),  // open to everyone, with daily limits
  start: null,       // { lat, lon, label }
  coords: null,      // current loop, [lon, lat] pairs, in the direction you'll run
  miles: null,
  withinTolerance: true,
  seed: null,
  note: '',
  route: null,       // the loop with road types and turns, when it can be edited
  edit: null,        // while editing: { pieces, closed } (see lib/pieces.js)
  editHistory: [],   // earlier edit states, for Undo
  preEdit: null,     // the loop before editing, for Cancel
  tool: 'move',      // erase, draw or move
  edited: false,     // changed by hand since it was made
  busy: false,
  collapsed: false, // panel hidden down to a slim bar
  townChosen: false, // picked a town in search, so the next step is tapping the map
  town: null,         // that town's name, for "Starting at your pin, Boulder"
  startConfirmed: false, // tapped Start here: on to screen 2
};

// ---------- map ----------

const map = L.map('map', { zoomControl: false, attributionControl: false }).setView([39.5, -98.35], 4);
L.control.zoom({ position: 'topright' }).addTo(map);
// Map credit has to stay visible, so on phones it moves above the bottom panel.
L.control.attribution({ position: window.matchMedia('(min-width: 900px)').matches ? 'bottomright' : 'topleft' }).addTo(map);
L.tileLayer(TILES.url, { maxZoom: 19, attribution: TILES.attribution }).addTo(map);
const layer = L.layerGroup().addTo(map);

// Keep the loop in the part of the map the panel doesn't cover. If the panel
// leaves too little room, fit to a strip at least 140px tall anyway, so the
// map zooms out to show the loop instead of zooming into one corner of it.
// `top` leaves room for anything floating at the top of the map.
function panelPadding(panel = $('panel'), top = 24) {
  const box = map.getSize();
  const wide = window.matchMedia('(min-width: 900px)').matches;
  if (wide) return { paddingTopLeft: [panel.offsetWidth + 40, top], paddingBottomRight: [30, 30] };
  const covered = Math.min(panel.getBoundingClientRect().height, box.y - top - 140);
  return { paddingTopLeft: [24, top], paddingBottomRight: [24, Math.max(24, covered + 24)] };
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
      <path d="M-7,-7 L8,0 L-7,7 L-3,0 Z" fill="#d2ff1c" stroke="#1a0d17" stroke-width="1.5" stroke-linejoin="round"/>
    </svg>`,
  });
}

const crossingIcon = L.divIcon({ className: '', html: '<div class="crossing-icon">!</div>', iconSize: [20, 20], iconAnchor: [10, 10] });

// The visible dot is 22px, but the touch area is 44px so a finger can grab it.
// A pushpin, like 📍, in the app's neon pink (red already marks busy roads
// on the map). Drawn rather than the emoji itself, which looks
// different on every phone. Its needle tip is the exact start. The box
// around it is a finger-sized area for dragging.
const PIN_SVG =
  '<svg class="start-icon" viewBox="0 0 32 44" width="32" height="44" aria-hidden="true">' +
  '<ellipse cx="16" cy="42" rx="5" ry="2" fill="rgba(0,0,0,0.25)"/>' +
  '<path d="M16 22 L16 41" stroke="#4a3a5e" stroke-width="2.5" stroke-linecap="round"/>' +
  '<circle cx="16" cy="12" r="11" fill="#ff3fa4" stroke="#1a0d17" stroke-width="2"/>' +
  '<circle cx="12" cy="8" r="3.5" fill="#ffffff" fill-opacity="0.55"/>' +
  '</svg>';
const startIcon = L.divIcon({ className: 'start-hit', html: PIN_SVG, iconSize: [44, 52], iconAnchor: [22, 50] });

// The start pin. Unlocked, you can drop it by tapping the map and drag it
// to fine-tune, as long as no loop is showing.
const startPin = L.marker([0, 0], { icon: startIcon, keyboard: false, draggable: true });

function drawStart() {
  layer.clearLayers();
  if (!state.start) return startPin.remove();
  startPin.setLatLng([state.start.lat, state.start.lon]).addTo(map);
  startPin.dragging[live() && !state.coords && !state.edit ? 'enable' : 'disable']();
}

startPin.on('dragend', () => {
  const { lat, lng } = startPin.getLatLng();
  // Zoomed out, a pin is only a rough guess: zoom in so you can see exactly
  // where it landed and fine-tune it.
  setStart({ lat, lon: lng, label: 'Pin on the map' }, { move: map.getZoom() < STREET_LEVEL - 1 });
});

map.on('click', (e) => {
  // Taps set the start only on screen 1, not while a loop shows or is drawn.
  if (!live() || touring() || state.coords || state.edit || state.startConfirmed) return;
  setStart({ lat: e.latlng.lat, lon: e.latlng.lng, label: 'Pin on the map' }, { move: map.getZoom() < STREET_LEVEL - 1 });
});

// How close to zoom for each kind of search result.
const ZOOM = { region: 9, county: 11, localadmin: 13, locality: 13, borough: 13, neighbourhood: 15, postalcode: 14 };

function drawLoop({ fit = true } = {}) {
  layer.clearLayers();
  if (state.edit) return drawEditing();
  if (!state.coords) return;
  const latlngs = state.coords.map(([lon, lat]) => [lat, lon]);
  L.polyline(latlngs, { color: '#ffffff', weight: 9, opacity: 0.9 }).addTo(layer);
  const line = L.polyline(latlngs, { color: '#5212d6', weight: 5 }).addTo(layer);
  // Stretches on tracks or unmapped paths: dashed orange, so you can check
  // them before you run. Major-road crossings get a small warning dot.
  for (const [from, to] of state.quality?.noSidewalk || []) {
    L.polyline(latlngs.slice(from, to + 1), { color: '#c0262d', weight: 5 }).addTo(layer);
  }
  for (const [from, to] of state.quality?.questionable || []) {
    L.polyline(latlngs.slice(from, to + 1), { color: '#e8792b', weight: 5, dashArray: '6 7' }).addTo(layer);
  }
  for (const [cLon, cLat] of state.quality?.crossings || []) {
    L.marker([cLat, cLon], { icon: crossingIcon, keyboard: false, interactive: false }).addTo(layer);
  }
  for (const a of arrowPoints(state.coords)) {
    L.marker([a.lat, a.lon], { icon: arrowIcon(a.angle), keyboard: false, interactive: false }).addTo(layer);
  }
  const [lon, lat] = state.coords[0];
  if (live()) {
    startPin.setLatLng([lat, lon]).addTo(map);
    startPin.dragging.disable();
  } else {
    startPin.remove();
    L.marker([lat, lon], { icon: startIcon, keyboard: false }).addTo(layer);
  }
  if (fit) map.fitBounds(line.getBounds(), panelPadding());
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
    setOpen(false); // the server is password-only again
    lock();
    throw new Error('The password stopped working, so Loop Builder locked again.');
  }
  if (!res.ok) {
    const err = new Error(data.error || `Something went wrong (${res.status})`);
    err.status = res.status;
    err.limit = data.limit; // 'person' or 'site' when a daily limit was hit
    throw err;
  }
  return data;
}

// ---------- password ----------

function readPassword() {
  try { return localStorage.getItem(PASSWORD_KEY); } catch { return null; }
}
function readOpen() {
  try { return localStorage.getItem(OPEN_KEY) === '1'; } catch { return false; }
}
function setOpen(open) {
  state.open = open;
  try { localStorage.setItem(OPEN_KEY, open ? '1' : '0'); } catch {}
}
// Real loops from anywhere: open to everyone, or unlocked with the password.
function live() {
  return !!state.password || state.open;
}
function touring() {
  return document.body.classList.contains('touring');
}
// The owner's way to the password screen once the site is open: add
// #owner to the address.
function ownerLink() {
  return location.hash === '#owner';
}
function savePassword(p) {
  try { p ? localStorage.setItem(PASSWORD_KEY, p) : localStorage.removeItem(PASSWORD_KEY); } catch {}
}

function lock() {
  stopEditing();
  state.password = null;
  state.start = null;
  state.coords = null;
  state.startConfirmed = false;
  savePassword(null);
  layer.clearLayers();
  startPin.remove();
  render();
  if (state.open) enterApp();
  else showTour('unlock');
}

$('lock-toggle').addEventListener('click', () => {
  if (state.password) lock();
});

$('unlock-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const attempt = $('password').value;
  state.password = attempt;
  try {
    await post('/api/unlock');
    savePassword(attempt);
    $('password').value = '';
    $('unlock-error').hidden = true;
    hideTour();
    state.start = null;
    state.coords = null;
    state.route = null;
    state.townChosen = false;
    state.town = null;
    state.startConfirmed = false;
    // Leave the tour's Boulder loop: zoom out to the whole country, so the
    // first step is finding your own town.
    map.setView([39.5, -98.35], 4);
    render();
    layer.clearLayers();
  } catch {
    state.password = null;
    $('unlock-error').hidden = false;
  }
});

// ---------- choosing a start ----------

// Show a point at street level in the middle of the part of the map you can
// see: above the panel on a phone, to its right on a wide screen.
const STREET_LEVEL = 16;
function showPoint(lat, lon, zoom) {
  const panel = $('panel');
  const box = panel.hidden ? null : panel.getBoundingClientRect();
  const wide = window.innerWidth >= 900;
  const shift = !box ? [0, 0] : wide ? [-(box.right) / 2, 0] : [0, box.height / 2];
  const center = map.unproject(map.project([lat, lon], zoom).add(shift), zoom);
  map.setView(center, zoom);
}

function setStart(start, { move = true } = {}) {
  state.start = start;
  state.coords = null;
  render();
  drawStart();
  if (move) showPoint(start.lat, start.lon, Math.max(map.getZoom(), STREET_LEVEL));
}

// A search result moves the map there and drops the pin: on the address
// itself, or in the middle of a town or neighborhood for you to drag.
function goTo(place) {
  searchTurn++;
  showSuggestions([]);
  // Keep the place's name in the box, so it's clear where the map went.
  search.value = place.label;
  chosenLabel = place.label;
  search.blur();
  const zoom = ZOOM[place.kind];
  if (zoom) {
    // A town or neighborhood: drop the pin in the middle of it, so the next
    // step is the same as for an address: drag it to where you'll start.
    state.townChosen = true;
    state.town = place.label.split(',')[0];
    setStart({ ...place, label: place.label, area: true }, { move: false });
    showPoint(place.lat, place.lon, zoom);
  } else {
    setStart(place, { move: false });
    showPoint(place.lat, place.lon, 17);
  }
}

// Address suggestions while typing. Every lookup sends the whole box,
// waits for a short pause in typing, and ignores answers that arrive after
// a newer one was asked for.
const search = $('search');
let chosenLabel = null; // the place last picked, still showing in the box
const resultsList = $('results');
let searchTimer = null;
let searchTurn = 0;
let suggestions = [];
function showSuggestions(items, message) {
  suggestions = items;
  resultsList.innerHTML = '';
  if (message) {
    const li = document.createElement('li');
    li.className = 'results-message';
    li.textContent = message;
    resultsList.append(li);
  }
  items.forEach((r) => {
    const li = document.createElement('li');
    const b = document.createElement('button');
    b.type = 'button';
    b.setAttribute('role', 'option');
    b.textContent = r.label;
    // pointerdown fires before the box loses focus, so the tap always lands.
    b.addEventListener('pointerdown', (e) => e.preventDefault());
    b.addEventListener('click', () => goTo(r));
    li.append(b);
    resultsList.append(li);
  });
  const open = !!(items.length || message);
  resultsList.hidden = !open;
  search.setAttribute('aria-expanded', String(open));
}

async function lookUp(text) {
  const turn = ++searchTurn;
  try {
    const { results } = await post('/api/geocode', { text });
    if (turn !== searchTurn) return; // a newer search is on its way
    showSuggestions(results, results.length ? '' : 'No matches yet. Keep typing, or add the city.');
  } catch (err) {
    if (turn !== searchTurn) return;
    showSuggestions([], err.message);
  }
}

search.addEventListener('input', () => {
  clearTimeout(searchTimer);
  const text = search.value.trim();
  if (text.length < 3) {
    searchTurn++;
    return showSuggestions([]);
  }
  searchTimer = setTimeout(() => lookUp(text), 250);
});

// Return on the keyboard picks the top suggestion.
$('search-form').addEventListener('submit', (e) => {
  e.preventDefault();
  if (suggestions[0]) goTo(suggestions[0]);
  else if (search.value.trim().length >= 3) lookUp(search.value.trim());
});

search.addEventListener('blur', () => setTimeout(() => showSuggestions([]), 150));
search.addEventListener('focus', () => {
  // On phones the keyboard covers the bottom of the screen, so move the box
  // to the top of the panel where its suggestions have room to show.
  setTimeout(() => $('search-form').scrollIntoView({ block: 'start', behavior: 'smooth' }), 300);
  // Still showing the place you picked: select it, so typing replaces it.
  if (chosenLabel && search.value === chosenLabel) return search.select();
  if (search.value.trim().length >= 3) lookUp(search.value.trim());
});

// ---------- distance ----------

// The distance: typed, 0.5 to 26.2 miles, up to two decimals. Commas work
// as decimal points too.
const MIN_MILES = 0.5, MAX_MILES = 26.2;
function readMiles() {
  const text = $('miles').value.trim().replace(',', '.');
  const mi = Number(text);
  if (!text || !Number.isFinite(mi)) return { error: 'Type a distance in miles, like 3.5.' };
  if (mi < MIN_MILES || mi > MAX_MILES) return { error: `Pick a distance from ${MIN_MILES} to ${MAX_MILES} miles.` };
  return { miles: Math.round(mi * 100) / 100 };
}
function checkMiles() {
  const r = readMiles();
  $('miles-error').textContent = r.error || '';
  $('miles-error').hidden = !r.error;
  if (r.miles != null) $('miles').value = String(r.miles); // tidy "3.250" to "3.25"
  return r.miles ?? null;
}
$('miles').addEventListener('change', checkMiles);
$('miles').addEventListener('input', () => { $('miles-error').hidden = true; });
$('miles').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('miles').blur(); });

// ---------- making a loop ----------

async function makeLoop({ newSeed = false } = {}) {
  hideError();
  const typedMiles = checkMiles();
  if (typedMiles == null) return;
  const btn = $('make');
  btn.disabled = true;
  $('make-label').textContent = 'Finding a loop…';
  $('peek-make').disabled = true;
  $('peek-make').textContent = 'Finding a loop…';
  // Try another lives on the result screen, so it shows its own progress.
  const again = $('again');
  const againWas = again.textContent;
  again.disabled = true;
  again.textContent = 'Finding…';
  try {
    let data;
    state.note = '';
    if (!state.start) throw new Error('Choose where to start first.');
    const miles = typedMiles;
    state.requestedMiles = miles;
    data = await post('/api/loop', {
      lat: state.start.lat,
      lon: state.start.lon,
      miles,
      seed: newSeed || state.seed == null ? undefined : state.seed,
    });
    stopEditing();
    state.coords = data.coords;
    state.quality = data.quality || null;
    state.route = data.waytypes
      ? { coords: data.coords, waytypes: data.waytypes, steps: data.steps || [], crossings: data.quality?.crossings ?? null }
      : null;
    // Fold away any sidesteps the server's cleanup missed.
    if (state.route) {
      const clean = straightenHops(state.route);
      if (clean.straightened) {
        state.route = clean;
        state.coords = clean.coords;
        state.quality = summarize(clean);
        data = { ...data, miles: state.quality.miles };
      }
    }
    state.edited = false;
    state.miles = data.miles;
    state.withinTolerance = data.withinTolerance !== false;
    state.seed = data.seed ?? null;
    render(); // show the result first so the map knows how much the panel covers
    drawLoop();
  } catch (err) {
    showError(err.message);
  } finally {
    btn.disabled = false;
    $('make-label').textContent = 'Find a loop';
    $('peek-make').disabled = false;
    $('peek-make').textContent = 'Find a loop';
    again.disabled = false;
    again.textContent = againWas;
  }
}

$('make').addEventListener('click', () => {
  makeLoop({ newSeed: true });
});
$('again').addEventListener('click', () => {
  if (state.seed == null) return makeLoop({ newSeed: true });
  state.seed += 10; // jump past the seeds already tried
  makeLoop();
});

// "Change" on a finished loop: back to screen 2, same start, to change the
// distance or switch between finding and drawing.
$('setup-change').addEventListener('click', () => {
  stopEditing();
  state.coords = null;
  state.route = null;
  render();
  drawLoop();
  drawStart();
  $('panel').scrollTop = 0;
});

// "Change" on screen 2: back to screen 1 to move the start.
$('change-start').addEventListener('click', () => {
  state.startConfirmed = false;
  render();
  drawStart();
  if (state.start) showPoint(state.start.lat, state.start.lon, Math.max(map.getZoom(), STREET_LEVEL));
  $('panel').scrollTop = 0;
});

// Screen 1's "Start here": on to screen 2.
function confirmStart() {
  if (!state.start) return;
  state.startConfirmed = true;
  render();
  drawStart();
  $('panel').scrollTop = 0;
}
$('confirm-start').addEventListener('click', confirmStart);
$('peek-confirm').addEventListener('click', confirmStart);


$('result-dir').addEventListener('click', () => {
  if (!state.coords || (state.edit && !state.edit.closed)) return;
  if (state.route) {
    stopEditing();
    state.route = flipRoute(state.route);
    state.coords = state.route.coords;
    state.quality = summarize(state.route);
    render();
    drawLoop();
    return;
  }
  const last = state.coords.length - 1;
  state.coords = reverseLoop(state.coords);
  if (state.quality) {
    const flipRanges = (ranges) => ranges?.map(([a, b]) => [last - b, last - a]);
    state.quality = {
      ...state.quality,
      questionable: flipRanges(state.quality.questionable),
      noSidewalk: flipRanges(state.quality.noSidewalk),
    };
  }
  render();
  drawLoop();
});

// ---------- editing a loop ----------
// Erase: run a finger along the part of the loop you don't want.
// Draw: trace a new path from an open end; it snaps to real streets.
// Move map: pan and zoom as usual.
// The loop can't be shared until its ends meet again.

const ERASE_RADIUS = 22; // pixels around the finger
const END_REACH = 44;    // pixels: how close a stroke must start to an open end

const openEndIcon = L.divIcon({ className: 'edit-hit', html: '<div class="open-end"></div>', iconSize: [30, 30], iconAnchor: [15, 15] });
const toLatLng = ([lon, lat]) => [lat, lon];

function editSnapshot() {
  return { route: state.route, coords: state.coords, quality: state.quality, miles: state.miles, edited: state.edited, withinTolerance: state.withinTolerance, requestedMiles: state.requestedMiles };
}

function startEditing() {
  if (!state.route) return;
  state.preEdit = editSnapshot();
  state.edit = { pieces: [densify(state.route)], closed: true };
  state.editHistory = [];
  setTool('erase');
  render();
  drawLoop({ fit: false });
}

// Draw a loop yourself, from the pin: the same tools as editing, starting
// with nothing drawn.
function startDrawing() {
  if (!live() || !state.start || state.coords) return;
  const target = checkMiles();
  if (target == null) return;
  state.preEdit = editSnapshot();
  state.requestedMiles = target;
  state.edit = { pieces: [], closed: false, fromScratch: true };
  state.editHistory = [];
  state.miles = 0;
  setTool('draw');
  render();
  drawLoop({ fit: false });
}

const pinPoint = () => [state.start.lon, state.start.lat];

// Where a stroke can start or finish. A loop drawn from scratch starts at
// the pin until there's something drawn.
function ends() {
  const e = state.edit;
  if (e.fromScratch && !e.pieces.length) return [{ piece: -1, end: 'pin', point: pinPoint() }];
  return openEnds(e);
}

function stopEditing() {
  state.edit = null;
  state.editHistory = [];
  state.preEdit = null;
  setTool('move');
}

function setTool(tool) {
  state.tool = tool;
  const active = state.edit && tool !== 'move';
  map.dragging[active ? 'disable' : 'enable']();
  map.getContainer().classList.toggle('erasing', !!state.edit && tool === 'erase');
  map.getContainer().classList.toggle('drawing', !!state.edit && tool === 'draw');
  for (const t of ['erase', 'draw', 'move']) $(`tool-${t}`)?.setAttribute('aria-pressed', String(state.tool === t));
  if (state.edit) $('edit-status').textContent = toolHint();
}

function toolHint() {
  if (state.tool === 'erase') return "Run a finger along the part you don't want.";
  if (state.tool === 'draw') {
    if (state.edit?.fromScratch && !state.edit.closed) {
      return state.edit.pieces.length
        ? 'Keep drawing from the hollow circle, draw back to the pin, or tap Finish at start.'
        : 'Draw from the pin along the streets you want. Lift your finger anytime.';
    }
    return state.edit?.closed ? 'Erase part of the loop first, then draw the new path.' : 'Trace from one hollow circle to the other.';
  }
  return 'Two fingers zoom and move the map anytime.';
}

// After every change: update the distance, and once the loop is whole
// again, everything that depends on it (warnings, sharing).
function applyEdit(next) {
  state.editHistory.push(state.edit);
  // Keep track of a loop being drawn from scratch through every change.
  if (state.edit?.fromScratch) next = { ...next, fromScratch: true };
  state.edit = next;
  const finished = finishedLoop(next, state.start ? [state.start.lon, state.start.lat] : next.pieces[0].coords[0]);
  if (finished) {
    state.route = straightenHops(trimSpurs(finished));
    state.coords = state.route.coords;
    state.quality = summarize(state.route);
    state.miles = state.quality.miles;
    state.edited = true;
    if (state.requestedMiles) state.withinTolerance = Math.abs(state.miles - state.requestedMiles) <= 0.1;
    if (state.route.crossings === null) checkRoads(state.route);
  } else {
    state.miles = totalMiles(next);
  }
  render();
  drawLoop({ fit: false });
}

// Drawn strokes come back without the busy-road and sidewalk check, so they
// show right away. Once the loop is closed, check the whole loop in the
// background and fill in the warnings. If the loop has changed by the time
// the answer arrives, it's dropped; the next closed loop gets its own check.
async function checkRoads(route) {
  state.checkingRoads = route;
  try {
    const r = await post('/api/roads', { coords: route.coords, waytypes: route.waytypes });
    if (state.route !== route) return;
    state.route = { ...route, waytypes: r.waytypes, crossings: r.crossings };
    state.coords = state.route.coords;
    state.quality = summarize(state.route);
  } catch {
    // The loop still works without it; the summary just skips crossings.
  } finally {
    if (state.checkingRoads === route) state.checkingRoads = null;
  }
  render();
  drawLoop({ fit: false });
}

function drawEditing() {
  const e = state.edit;
  for (const [a, b] of gaps(e)) {
    L.polyline([toLatLng(a), toLatLng(b)], { color: '#5d6474', weight: 3, dashArray: '4 8', interactive: false }).addTo(layer);
  }
  for (const p of e.pieces) {
    const latlngs = p.coords.map(toLatLng);
    L.polyline(latlngs, { color: '#ffffff', weight: 9, opacity: 0.9, interactive: false }).addTo(layer);
    L.polyline(latlngs, { color: '#5212d6', weight: 5, interactive: false }).addTo(layer);
    for (const a of arrowPoints(p.coords)) {
      L.marker([a.lat, a.lon], { icon: arrowIcon(a.angle), keyboard: false, interactive: false }).addTo(layer);
    }
  }
  for (const end of ends()) {
    if (end.end === 'pin') continue; // the pin marks it
    L.marker(toLatLng(end.point), { icon: openEndIcon, keyboard: false, interactive: false }).addTo(layer);
  }
  if (state.start) startPin.setLatLng([state.start.lat, state.start.lon]).addTo(map);
}

// ----- finger strokes -----

const mapEl = map.getContainer();
let stroke = null;

const screenOf = (lonlat) => map.latLngToContainerPoint(toLatLng(lonlat));

function strokePoint(ev) {
  const pt = map.mouseEventToContainerPoint(ev);
  return { pt, lonlat: (({ lat, lng }) => [lng, lat])(map.containerPointToLatLng(pt)) };
}

// One finger erases or draws. Two fingers always zoom and pan: a second
// finger cancels the stroke (erasing only happens when the finger lifts,
// so a cancelled stroke changes nothing), and the map handles the pinch.
// Events aren't stopped here, so the map still sees every finger.
const fingers = new Set();
let pinching = false;

function cancelStroke() {
  if (!stroke) return;
  layer.removeLayer(stroke.line);
  stroke = null;
}

mapEl.addEventListener('pointerdown', (ev) => {
  fingers.add(ev.pointerId);
  if (fingers.size > 1) {
    pinching = true;
    cancelStroke();
    return;
  }
  if (!state.edit || state.tool === 'move' || state.busy || pinching) return;
  const first = strokePoint(ev);
  stroke = { points: [first], line: L.polyline([toLatLng(first.lonlat)], strokeStyle()).addTo(layer) };
  if (state.tool === 'erase') {
    // Screen positions of every point, so erasing is a quick distance check.
    stroke.screens = state.edit.pieces.map((p) => p.coords.map(screenOf));
    stroke.erased = state.edit.pieces.map(() => new Set());
    eraseNear(first.pt);
  }
}, true);

mapEl.addEventListener('pointermove', (ev) => {
  if (!stroke || pinching) return;
  const next = strokePoint(ev);
  const prev = stroke.points.at(-1);
  if (state.tool === 'erase') {
    // Fill in between finger samples so a fast swipe doesn't skip points.
    const steps = Math.ceil(prev.pt.distanceTo(next.pt) / 6);
    for (let k = 1; k <= steps; k++) eraseNear(prev.pt.add(next.pt.subtract(prev.pt).multiplyBy(k / steps)));
  }
  stroke.points.push(next);
  stroke.line.addLatLng(toLatLng(next.lonlat));
}, true);

const endStroke = (ev) => {
  fingers.delete(ev.pointerId);
  if (fingers.size === 0) pinching = false;
  if (!stroke || pinching) return;
  const done = stroke;
  stroke = null;
  layer.removeLayer(done.line);
  if (state.tool === 'erase') finishErase(done);
  else finishDraw(done);
};
mapEl.addEventListener('pointerup', endStroke, true);
mapEl.addEventListener('pointercancel', endStroke, true);

function strokeStyle() {
  return state.tool === 'erase'
    ? { color: '#c0262d', weight: ERASE_RADIUS * 2, opacity: 0.25, lineCap: 'round', interactive: false }
    : { color: '#5212d6', weight: 5, dashArray: '2 8', lineCap: 'round', interactive: false };
}

function eraseNear(pt) {
  stroke.screens.forEach((pts, i) => {
    pts.forEach((p, k) => { if (p.distanceTo(pt) <= ERASE_RADIUS) stroke.erased[i].add(k); });
  });
}

function finishErase(done) {
  if (!done.erased.some((set) => set.size)) return drawLoop({ fit: false });
  const next = erase(state.edit, done.erased);
  $('edit-status').textContent = !next.pieces.length
    ? 'You erased the whole loop. Undo to bring it back.'
    : next.closed ? '' : 'Now tap Draw and trace from one hollow circle to the other.';
  if (!next.pieces.length) return drawLoop({ fit: false });
  applyEdit(next);
}

// The open end nearest a screen point, if it's close enough.
function endNear(pt) {
  let best = null, bestD = END_REACH;
  for (const end of ends()) {
    const d = screenOf(end.point).distanceTo(pt);
    if (d < bestD) { best = end; bestD = d; }
  }
  return best;
}

async function finishDraw(done) {
  const pts = done.points;
  const from = endNear(pts[0].pt);
  if (!from) {
    $('edit-status').textContent = state.edit.closed
      ? 'Erase part of the loop first, then draw a new path between the open ends.'
      : state.edit.fromScratch && !state.edit.pieces.length
        ? 'Start drawing at the pin.'
        : 'Start drawing from one of the open ends (the hollow circles).';
    return drawLoop({ fit: false });
  }
  let to = from.end === 'pin' ? null : endNear(pts.at(-1).pt);
  if (to && to.piece === from.piece && to.end === from.end) to = null;

  // Points along the finger path, about every 40 pixels, for the router to
  // pass through. The first and last are the open ends themselves.
  const along = [];
  let last = pts[0].pt;
  for (const p of pts) {
    if (p.pt.distanceTo(last) >= 40) { along.push(p.lonlat); last = p.pt; }
  }
  const middle = along.slice(0, 36);
  const route = [from.point, ...middle, to ? to.point : pts.at(-1).lonlat];
  if (route.length < 2 || (route.length === 2 && route[0] === route[1])) return drawLoop({ fit: false });

  state.busy = true;
  $('edit-status').textContent = 'Snapping to streets…';
  render();
  try {
    let r;
    try {
      r = await post('/api/route', { points: route, roads: false });
    } catch (err) {
      if (err.status !== 429 || err.limit) throw err; // a daily limit won't clear in 20 seconds
      $('edit-status').textContent = 'Busy, trying again in 20 seconds…';
      await new Promise((ok) => setTimeout(ok, 20000));
      r = await post('/api/route', { points: route, roads: false });
    }
    const drawn = densify(straightenHops(trimSpurs(r)));
    const result = from.end === 'pin' ? { state: startWith(drawn) } : connect(state.edit, from, to, drawn);
    if (result.error) {
      $('edit-status').textContent = result.error;
      drawLoop({ fit: false });
    } else {
      $('edit-status').textContent = '';
      state.busy = false;
      applyEdit(result.state);
    }
  } catch (err) {
    $('edit-status').textContent = err.message;
    drawLoop({ fit: false });
  } finally {
    state.busy = false;
    render();
  }
}

// ----- edit buttons -----

$('edit').addEventListener('click', startEditing);
$('draw-own').addEventListener('click', startDrawing);
$('peek-draw').addEventListener('click', startDrawing);

// Finish at start: the way back to the pin that reuses least of what you've
// drawn. Undo takes it back like any other stroke.
$('finish-start').addEventListener('click', async () => {
  const e = state.edit;
  if (!e?.fromScratch || e.closed || e.pieces.length !== 1 || state.busy) return;
  const p = e.pieces[0];
  const from = { piece: 0, end: 'end', point: p.coords.at(-1) };
  const to = { piece: 0, end: 'start', point: p.coords[0] };
  // Every few points is plenty to recognize streets already used.
  const avoid = p.coords.filter((_, i) => i % 3 === 0 || i === p.coords.length - 1).slice(0, 3000);
  state.busy = true;
  $('edit-status').textContent = 'Finding a way back that doesn’t retrace your steps…';
  render();
  try {
    let r;
    try {
      r = await post('/api/route', { points: [from.point, to.point], avoid, roads: false });
    } catch (err) {
      if (err.status !== 429 || err.limit) throw err; // a daily limit won't clear in 20 seconds
      $('edit-status').textContent = 'Busy, trying again in 20 seconds…';
      await new Promise((ok) => setTimeout(ok, 20000));
      r = await post('/api/route', { points: [from.point, to.point], avoid, roads: false });
    }
    const drawn = densify(straightenHops(trimSpurs(r)));
    const result = connect(state.edit, from, to, drawn);
    state.busy = false;
    if (result.error) {
      $('edit-status').textContent = result.error;
      drawLoop({ fit: false });
    } else {
      const back = (r.reusedMeters || 0) > 100
        ? 'No way back without some of the same streets; the loop reuses a little.'
        : '';
      $('edit-status').textContent = back;
      applyEdit(result.state);
    }
  } catch (err) {
    $('edit-status').textContent = err.message;
    drawLoop({ fit: false });
  } finally {
    state.busy = false;
    render();
  }
});
for (const t of ['erase', 'draw', 'move']) $(`tool-${t}`).addEventListener('click', () => { setTool(t); render(); });

$('undo').addEventListener('click', () => {
  if (state.busy || !state.editHistory.length) return;
  const prev = state.editHistory.pop();
  applyEdit(prev);
  state.editHistory.pop(); // applyEdit saved the state we just left; drop it
  render();
});

$('done-edit').addEventListener('click', () => {
  if (!state.edit?.closed) return;
  stopEditing();
  render();
  drawLoop({ fit: false });
});

$('cancel-edit').addEventListener('click', () => {
  if (!state.preEdit) return;
  Object.assign(state, state.preEdit);
  stopEditing();
  render();
  // Cancelling a loop drawn from scratch leaves just the pin.
  if (state.coords) drawLoop({ fit: false });
  else { layer.clearLayers(); drawStart(); }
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
  if (!state.coords || (state.edit && !state.edit.closed)) return;
  // No periods in the name except before .gpx: some importers (RunGo's, it
  // seems) read the file type from the first period, so "3.23" broke uploads.
  const name = `loop-${state.miles.toFixed(2).replace('.', '-')}mi-${direction(state.coords)}`;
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

// Show the error where the person is looking: under the loop if one is
// showing, otherwise on screen 2.
function showError(msg) {
  const el = $(state.coords ? 'again-error' : 'make-error');
  el.textContent = msg;
  el.hidden = false;
}
function hideError() {
  $('make-error').hidden = true;
  $('again-error').hidden = true;
}

function qualityLine(q) {
  if (!q) return '';
  const parts = [`${q.turns} turn${q.turns === 1 ? '' : 's'}`];
  if (q.crossings) {
    const n = q.crossings.length;
    parts.push(n ? `${n} major-road crossing${n === 1 ? '' : 's'} (!)` : 'no major-road crossings');
  } else if (state.checkingRoads && state.checkingRoads === state.route) {
    parts.push('checking for busy roads…');
  }
  if (q.questionableMiles >= 0.05) parts.push(`${q.questionableMiles.toFixed(2)} mi on paths or tracks (dashed orange)`);
  if (q.repeatedMiles >= 0.1) parts.push(`${q.repeatedMiles.toFixed(2)} mi run twice`);
  if (q.noSidewalkMiles >= 0.05) parts.push(`${q.noSidewalkMiles.toFixed(2)} mi on busy roads (red): check for sidewalks`);
  return parts.join(' · ');
}

const LOCK_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="1"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>';

// How the start reads in a sentence: "your pin, Boulder", or the address
// or place picked from search.
function startName() {
  if (!live()) return 'Pearl Street Mall, Boulder';
  const s = state.start;
  if (!s) return 'your pin';
  if (s.label === 'Pin on the map') return state.town ? `your pin, ${state.town}` : 'your pin';
  return s.label.split(',').slice(0, 2).join(',');
}

function render() {
  const live = !!state.password || state.open;
  // Unlocked: a padlock icon to lock again. (Locked, the tour shows instead.)
  // Open to everyone without the password: no button.
  const lockBtn = $('lock-toggle');
  lockBtn.hidden = !state.password && state.open;
  if (lockBtn.dataset.live !== String(live)) {
    lockBtn.dataset.live = String(live);
    lockBtn.classList.toggle('icon', live);
    lockBtn.innerHTML = live ? LOCK_ICON : 'Unlock';
    lockBtn.setAttribute('aria-label', live ? 'Lock' : 'Unlock');
  }
  if (live && !touring()) $('tour').hidden = true;

  const has = !!state.coords;
  // Which screen: 1 where you start, 2 how far and find or draw, or the loop.
  const screen = has ? 'loop' : live && !state.startConfirmed ? 'start' : 'how';
  $('step-start').hidden = screen !== 'start';
  $('step-loop').hidden = screen !== 'how';
  $('confirm-start').disabled = !state.start;
  $('start-hint').classList.toggle('pinned', !!state.start);
  $('start-hint-text').textContent = !state.start
    ? 'Or tap anywhere on the map to drop a pin.'
    : state.start.area
      ? 'Drag the pin to where you’ll start.'
      : 'Drag the pin to adjust. Your loop starts and finishes here.';
  $('start-line-text').textContent = `Starting at ${startName()}`;
  $('change-start').hidden = !live;
  $('draw-own').hidden = !live;
  $('draw-own').disabled = state.busy;
  $('result').hidden = !has;
  map.getContainer().classList.toggle('picking', live && !has);
  if (has) {
    $('result-miles').textContent = state.miles.toFixed(2);
    const dir = direction(state.coords);
    const dirName = dir[0].toUpperCase() + dir.slice(1);
    $('result-dir-text').textContent = dirName;
    $('result-dir').setAttribute('aria-label', `${dirName}. Tap to run it the other way.`);
    $('result-warn').hidden = state.withinTolerance;
    if (!state.withinTolerance && state.requestedMiles) {
      const off = Math.abs(state.miles - state.requestedMiles).toFixed(2);
      const way = state.miles < state.requestedMiles ? 'short' : 'long';
      $('result-warn').textContent = `${off} mi ${way} of ${state.requestedMiles} mi. Try another for a different loop.`;
    }
    const editing = !!state.edit;
    const open = editing && !state.edit.closed;
    if (state.edited && state.requestedMiles && !open) {
      const off = Math.abs(state.miles - state.requestedMiles).toFixed(2);
      const way = state.miles < state.requestedMiles ? 'under' : 'over';
      $('result-warn').textContent = `${off} mi ${way} your ${state.requestedMiles} mi target.`;
    }
    if (open) {
      $('result-dir-text').textContent = 'Not a loop yet';
      $('result-dir').removeAttribute('aria-label');
      $('result-warn').hidden = false;
      $('result-warn').textContent = "The loop isn't complete. Draw from one open end to the other to close it.";
    }
    $('edit').hidden = !live || !state.route || editing;
    $('result-dir').disabled = open;
    $('result-quality').textContent = qualityLine(state.quality);
    $('result-quality').hidden = !state.quality || open;
    $('result-note').textContent = state.note;
    $('result-note').hidden = !state.note;
    $('share').disabled = open;
    $('share').textContent = open ? 'Close the loop to save' : 'Save GPX';
  }

  // Once there's a loop, the setup folds into one line.
  $('setup-summary').hidden = !has;
  if (has) {
    const mi = state.requestedMiles ?? Number($('miles').value);
    $('setup-line').textContent = `${mi}-mile loop from ${startName()}`;
  }

  // Editing: the panel steps aside and the tools float on the map.
  const editing = !!state.edit;
  const open = editing && !state.edit.closed;
  $('panel').hidden = editing || !live;
  $('edit-overlay').hidden = !editing;
  map.getContainer().classList.toggle('editing-map', editing);
  if (editing) {
    const mi = state.miles.toFixed(2);
    const target = state.requestedMiles;
    $('edit-chip').textContent = state.edit.fromScratch && open
      ? `${mi} of ${target} mi · loop open`
      : open ? `Loop open · ${mi} mi · connect the hollow circles` : `${mi} mi · loop closed`;
    $('undo').disabled = state.busy || !state.editHistory.length;
    $('done-edit').disabled = state.busy || open;
    $('done-edit').textContent = open ? 'Close the loop first' : 'Done';
    $('finish-start').hidden = !(state.edit.fromScratch && open && state.edit.pieces.length === 1);
    $('finish-start').disabled = state.busy;
    $('edit-chip').classList.toggle('open', open);
  }

  renderStartChip();

  // Collapsed: just a slim bar, the rest of the screen is map.
  const collapsed = state.collapsed;
  $('panel-body').hidden = collapsed;
  $('peek').hidden = !collapsed;
  $('grab').setAttribute('aria-expanded', String(!collapsed));
  $('grab').setAttribute('aria-label', collapsed ? 'Show the panel' : 'Hide the panel');
  if (collapsed) {
    $('peek-loop').hidden = screen !== 'loop';
    $('peek-confirm').hidden = screen !== 'start';
    $('peek-confirm').disabled = !state.start;
    $('peek-start').hidden = screen !== 'how';
    $('peek-draw').hidden = !live;
    $('peek-draw').disabled = state.busy;
    $('peek-make').disabled = $('make').disabled;
    $('peek-edit').hidden = !live || !state.route;
    $('peek-share').textContent = 'Save GPX';
    if (has) {
      $('peek-line').innerHTML = '';
      const strong = document.createElement('strong');
      strong.textContent = `${state.miles.toFixed(2)} mi`;
      const dir = document.createElement('span');
      dir.textContent = ` · ${direction(state.coords)}`;
      $('peek-line').append(strong, dir);
    } else if (screen === 'start') {
      $('peek-line').textContent = 'Where are you starting?';
    } else {
      $('peek-line').textContent = `${$('miles').value}-mile loop from ${startName()}`;
    }
  }
}

// The prompt on the map while you set a start: find a town, tap the map,
// then fine-tune. Gone once there's a loop (and in the tour, which starts
// in Boulder).
const START_STEPS = {
  1: 'Search or tap map to start',
  2: 'Tap the map where you’ll start',
  3: 'Drag the pin to adjust',
};
function renderStartChip() {
  const show = live() && !touring() && !state.startConfirmed && !state.coords && !state.edit;
  const step = state.start ? 3 : state.townChosen || map.getZoom() >= 12 ? 2 : 1;
  $('start-chip').hidden = !show;
  if (!show) return;
  $('start-step').textContent = step;
  $('start-text').textContent = START_STEPS[step];
}
map.on('zoomend', renderStartChip);

// ----- the panel's grab handle: tap, or swipe down to hide and up to show -----

function setCollapsed(c) {
  if (state.collapsed === c) return;
  state.collapsed = c;
  render();
}
$('grab').addEventListener('click', () => setCollapsed(!state.collapsed));
{
  let startY = null;
  const panel = $('panel');
  let fromHandle = false;
  panel.addEventListener('touchstart', (e) => {
    // Swipes start on the handle or the slim bar anytime, or on the panel's
    // header when it's scrolled to the top.
    fromHandle = !!e.target.closest('#grab, #peek');
    const ok = fromHandle || (e.target.closest('.panel-head') && panel.scrollTop <= 0);
    startY = ok && e.touches.length === 1 ? e.touches[0].clientY : null;
  }, { passive: true });
  panel.addEventListener('touchmove', (e) => {
    if (startY === null) return;
    const dy = e.touches[0].clientY - startY;
    if (dy > 40 && (fromHandle || panel.scrollTop <= 0)) { startY = null; setCollapsed(true); }
    else if (dy < -40) { startY = null; setCollapsed(false); }
  }, { passive: true });
  panel.addEventListener('touchend', () => { startY = null; }, { passive: true });
}
$('peek-flip').addEventListener('click', () => $('result-dir').click());
$('peek-edit').addEventListener('click', () => $('edit').click());
$('peek-share').addEventListener('click', () => $('share').click());
$('peek-make').addEventListener('click', () => $('make').click());

// ---------- the tour, for visitors without the password ----------

// Six screens over a saved loop, then the unlock screen. Each screen sets
// up the map to show what it describes.
const TOUR = [
  {
    title: 'Any distance, from your door',
    text: 'Drop a pin anywhere in the US and type any distance, from half a mile to a marathon.',
    show: 'pin',
  },
  {
    title: 'Loops you can actually run',
    text: 'Quiet streets with sidewalks, few turns, no dead-end out-and-backs. Anything worth checking is marked in red. Not your style? Try another.',
    show: 'loop',
  },
  {
    title: 'Flip it',
    text: 'Tap the direction under the distance to run the same loop the other way. Get the hill early, or save it for the end.',
    show: 'flipped',
  },
  {
    title: 'Fix what you don’t like',
    text: 'Tap Edit route, erase a stretch with your finger, then draw a new path. It snaps to real streets as you go.',
    show: 'erased',
  },
  {
    title: 'Or draw your own',
    text: 'Trace it from the pin a stretch at a time, and Finish at start brings you home without retracing your steps.',
    show: 'half',
  },
  {
    title: 'Take it with you',
    text: 'Save the GPX to use it in your running app.',
    show: 'file',
  },
];

const tour = { at: null, loop: null, loading: null };

for (let i = 0; i < TOUR.length; i++) $('tour-bar').append(document.createElement('span'));

function loadTourLoop() {
  tour.loading ??= fetch(TOUR_LOOP)
    .then((r) => r.json())
    .then((saved) => { tour.loop = saved.variants[0]; })
    .catch(() => {});
  return tour.loading;
}

// `at` is a screen number from 0, or 'unlock'.
async function showTour(at) {
  const first = tour.at === null;
  tour.at = at;
  const unlock = at === 'unlock';
  $('tour').hidden = false;
  document.body.classList.add('touring');
  setMapStill(true);
  $('tour-step').hidden = unlock;
  $('unlock-form').hidden = !unlock;
  if (unlock) {
    try { localStorage.setItem(TOUR_SEEN_KEY, '1'); } catch {}
  } else {
    const step = TOUR[at];
    $('tour-count').textContent = `How it works · ${at + 1} of ${TOUR.length}`;
    [...$('tour-bar').children].forEach((bar, i) => bar.classList.toggle('done', i <= at));
    $('tour-title').textContent = step.title;
    $('tour-text').textContent = step.text;
    $('tour-back').hidden = at === 0;
    $('tour-next').textContent = at === TOUR.length - 1 ? (state.open ? 'Start' : 'Unlock') : 'Next';
    $('tour-skip').textContent = state.open ? 'Skip' : 'Skip to unlock';
  }
  // Move focus to the new screen's title, except on first load.
  if (!first) $(unlock ? 'unlock-title' : 'tour-title').focus({ preventScroll: true });
  await loadTourLoop();
  if (tour.at === at) drawTour();
}

// The tour's map is a picture: no panning or zooming, so nothing looks
// like it should respond to a finger and doesn't.
const MAP_HANDLERS = ['dragging', 'touchZoom', 'doubleClickZoom', 'scrollWheelZoom', 'boxZoom', 'keyboard'];
function setMapStill(still) {
  for (const h of MAP_HANDLERS) map[h]?.[still ? 'disable' : 'enable']();
}

function hideTour() {
  tour.at = null;
  document.body.classList.remove('touring');
  setMapStill(false);
  $('tour').hidden = true;
  $('tour-chip').hidden = true;
  $('tour-card').hidden = true;
}

const TOUR_FILE_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12M7 8l5-5 5 5"/><path d="M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6"/></svg>';

function tourChip(kind, text) {
  const chip = $('tour-chip');
  chip.className = `tour-chip ${kind}`;
  chip.textContent = '';
  if (kind === 'file') chip.insertAdjacentHTML('afterbegin', TOUR_FILE_ICON);
  chip.append(text);
  chip.hidden = false;
}

function drawTour() {
  layer.clearLayers();
  startPin.remove();
  $('tour-chip').hidden = true;
  $('tour-card').hidden = true;
  const loop = tour.loop;
  if (!loop) return;
  const coords = loop.coords;
  const last = coords.length - 1;
  const miles = (c) => (lineLength(c) / 1609.344).toFixed(2);
  const line = (c) => {
    const latlngs = c.map(toLatLng);
    L.polyline(latlngs, { color: '#ffffff', weight: 9, opacity: 0.9, interactive: false }).addTo(layer);
    L.polyline(latlngs, { color: '#5212d6', weight: 5, interactive: false }).addTo(layer);
    for (const a of arrowPoints(c)) {
      L.marker([a.lat, a.lon], { icon: arrowIcon(a.angle), keyboard: false, interactive: false }).addTo(layer);
    }
  };
  const openEnd = (c) => L.marker(toLatLng(c), { icon: openEndIcon, keyboard: false, interactive: false }).addTo(layer);

  const show = tour.at === 'unlock' ? 'loop' : TOUR[tour.at].show;
  if (show === 'pin') {
    // Just the pin.
  } else if (show === 'flipped') {
    const flipped = reverseLoop(coords);
    line(flipped);
    const dir = direction(flipped);
    $('tour-card-dir').textContent = dir[0].toUpperCase() + dir.slice(1);
    $('tour-card').querySelector('.result-miles').textContent = loop.miles.toFixed(2);
    $('tour-card').hidden = false;
  } else if (show === 'erased') {
    // A stretch erased from the far side of the loop, waiting for a new path.
    const a = Math.round(last * 0.42), b = Math.round(last * 0.62);
    const before = coords.slice(0, a + 1), after = coords.slice(b);
    L.polyline([toLatLng(coords[a]), toLatLng(coords[b])], { color: '#5d6474', weight: 3, dashArray: '4 8', interactive: false }).addTo(layer);
    line(before);
    line(after);
    openEnd(coords[a]);
    openEnd(coords[b]);
    const left = (lineLength(before) + lineLength(after)) / 1609.344;
    tourChip('open', `Loop open · ${left.toFixed(2)} mi`);
  } else if (show === 'half') {
    const part = coords.slice(0, Math.round(last * 0.5) + 1);
    line(part);
    openEnd(part.at(-1));
    tourChip('open', `${miles(part)} of 3.5 mi · loop open`);
  } else {
    line(coords);
    if (show === 'file') {
      tourChip('file', `loop-${loop.miles.toFixed(2).replace('.', '-')}mi-${direction(coords)}.gpx`);
    }
  }
  const [lon, lat] = coords[0];
  L.marker([lat, lon], { icon: startIcon, keyboard: false, interactive: false }).addTo(layer);
  // Fill the map above the card with the loop, clearing whatever floats at
  // the top. In-between zoom levels let it fill the frame closely.
  const top = !$('tour-card').hidden ? $('tour-card').getBoundingClientRect().bottom + 16
    : !$('tour-chip').hidden ? $('tour-chip').getBoundingClientRect().bottom + 16
    : 40;
  map.options.zoomSnap = 0;
  map.fitBounds(L.latLngBounds(coords.map(toLatLng)), { ...panelPadding($('tour'), top), animate: false });
  map.options.zoomSnap = 1;
  // Just the pin: same zoom, but the pin in the middle of the open map.
  if (show === 'pin') {
    const size = map.getSize();
    const wide = window.matchMedia('(min-width: 900px)').matches;
    const card = $('tour').getBoundingClientRect();
    const middle = wide
      ? L.point((card.right + size.x) / 2, size.y / 2)
      : L.point(size.x / 2, (top + card.top) / 2);
    map.panBy(map.latLngToContainerPoint([lat, lon]).subtract(middle), { animate: false });
  }
}

// Open to everyone, the tour ends in the app itself.
function enterApp() {
  try { localStorage.setItem(TOUR_SEEN_KEY, '1'); } catch {}
  hideTour();
  state.start = null;
  state.coords = null;
  state.route = null;
  state.townChosen = false;
  state.town = null;
  state.startConfirmed = false;
  layer.clearLayers();
  startPin.remove();
  map.setView([39.5, -98.35], 4);
  render();
  renderStartChip();
}
function tourDone() {
  if (state.open) enterApp();
  else showTour('unlock');
}

$('tour-next').addEventListener('click', () => {
  if (tour.at === TOUR.length - 1) tourDone();
  else showTour(tour.at + 1);
});
$('tour-back').addEventListener('click', () => { if (tour.at > 0) showTour(tour.at - 1); });
$('tour-skip').addEventListener('click', tourDone);
$('tour-again').addEventListener('click', () => showTour(0));

// ---------- About ----------

// Full screen over everything; closing puts you back where you were.
let aboutFrom = null;
function openAbout(e) {
  aboutFrom = e?.currentTarget || document.activeElement;
  $('about').hidden = false;
  $('about').scrollTop = 0;
  $('about-close').focus();
}
function closeAbout() {
  $('about').hidden = true;
  aboutFrom?.focus?.();
}
for (const b of document.querySelectorAll('.about-open')) b.addEventListener('click', openAbout);
$('about-close').addEventListener('click', closeAbout);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$('about').hidden) closeAbout();
});

// The tour for first-time visitors, or the password screen when the site
// isn't open to everyone (or the owner came in through #owner).
function startMode() {
  let seen = false;
  try { seen = localStorage.getItem(TOUR_SEEN_KEY) === '1'; } catch {}
  if (state.password) return;
  if (!state.open) return showTour(seen ? 'unlock' : 0);
  if (ownerLink()) return showTour('unlock');
  if (!seen) return showTour(0);
  if (touring()) enterApp();
}

render();
startMode();

// Ask the server whether it's open to everyone, and switch if that changed
// since last time.
fetch('/api/status', { cache: 'no-store' })
  .then((r) => r.json())
  .then(({ open }) => {
    if (!!open === state.open) return;
    setOpen(!!open);
    if (state.password) return render();
    if (!open) {
      stopEditing();
      state.start = null;
      state.coords = null;
      layer.clearLayers();
      startPin.remove();
    }
    render();
    if (open && typeof tour.at === 'number') showTour(tour.at); // mid-tour: keep your place
    else if (open) enterApp();
    else startMode();
  })
  .catch(() => {});
window.addEventListener('hashchange', () => { render(); startMode(); });

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}
