// Editing a loop with an eraser and a pen.
//
// While you edit, the loop is a list of pieces in running order. Erasing
// cuts pieces apart; each cut leaves a gap with two open ends. Drawing from
// an open end adds route there, and drawing from one open end to the next
// joins two pieces. The loop is complete again when it's a single piece
// whose end meets its start.
//
// Each piece uses the route shape from legs.js:
//   { coords, waytypes, steps, crossings }

import { haversine, lineLength } from './geo.js';
import { cutAt, joinLegs, flipRoute } from './legs.js';

export const CLOSE_ENOUGH = 30; // meters: an end this close to a start meets it

// Add points so none are more than `maxMeters` apart, keeping road types
// and turns lined up. The eraser works point by point, so long straight
// stretches need points along them to be erasable in the middle.
export function densify(route, maxMeters = 15) {
  const coords = [route.coords[0]];
  const map = [0];
  for (let i = 1; i < route.coords.length; i++) {
    const a = route.coords[i - 1], b = route.coords[i];
    const n = Math.floor(haversine(a, b) / maxMeters);
    for (let k = 1; k <= n; k++) {
      const t = k / (n + 1);
      coords.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
    coords.push(b);
    map.push(coords.length - 1);
  }
  return {
    ...route,
    coords,
    waytypes: route.waytypes.map(([f, t, type]) => [map[f], map[t], type]),
    steps: route.steps.map((s) => (s.way_points ? { ...s, way_points: s.way_points.map((w) => map[w]) } : s)),
  };
}

const piece = (route, a, b) => cutAt(route, [a, b])[0];

// Remove the erased points (one Set of indices per piece). Returns the new
// edit state { pieces, closed }.
//
// Only the longest remaining piece is kept. Erasing two parts of a loop
// erases everything between them too, so there's always one gap with two
// open ends, and no small orphan stretches hiding on the map.
export function erase({ pieces, closed }, erased) {
  if (!erased.some((set) => set.size)) return { pieces, closed };
  const next = [];
  pieces.forEach((p, i) => {
    const gone = erased[i];
    if (!gone?.size) return next.push(p);
    // Runs of kept points, as [first, last] index pairs.
    const runs = [];
    for (let k = 0; k < p.coords.length; k++) {
      if (gone.has(k)) continue;
      if (runs.length && runs.at(-1)[1] === k - 1) runs.at(-1)[1] = k;
      else runs.push([k, k]);
    }
    let parts = runs.filter(([a, b]) => b > a).map(([a, b]) => piece(p, a, b));
    // A whole loop cut once: the part after the cut runs on into the part
    // before it, through the start, so they're one piece.
    const last = p.coords.length - 1;
    if (closed && parts.length >= 2 && runs[0][0] === 0 && runs.at(-1)[1] === last) {
      parts = [joinLegs([parts.at(-1), parts[0]]), ...parts.slice(1, -1)];
    }
    next.push(...parts);
  });
  if (next.length <= 1) return { pieces: next, closed: false };
  const longest = next.reduce((best, p) => (lineLength(p.coords) > lineLength(best.coords) ? p : best));
  return { pieces: [longest], closed: false };
}

// Open ends a drawing can start or finish at.
export function openEnds({ pieces, closed }) {
  if (closed) return [];
  return pieces.flatMap((p, i) => [
    { piece: i, end: 'start', point: p.coords[0] },
    { piece: i, end: 'end', point: p.coords.at(-1) },
  ]);
}

// Gaps to show as dashed lines: from each piece's end to the next piece's start.
export function gaps({ pieces, closed }) {
  if (closed) return [];
  return pieces.map((p, i) => [p.coords.at(-1), pieces[(i + 1) % pieces.length].coords[0]]);
}

function closeIfMet(state) {
  if (state.pieces.length !== 1) return state;
  const p = state.pieces[0];
  if (haversine(p.coords[0], p.coords.at(-1)) > CLOSE_ENOUGH) return state;
  const coords = [...p.coords];
  coords[coords.length - 1] = coords[0];
  return { pieces: [{ ...p, coords }], closed: true };
}

// Add a drawn route (already snapped to streets) that starts at open end
// `from` and, if `to` is given, finishes at open end `to`.
// Returns { state } or { error } with a message for the runner.
export function connect(state, from, to, drawn) {
  const pieces = [...state.pieces];
  const n = pieces.length;

  // Drawn backwards, from a start toward an end: flip it so routes always
  // run forward, from an end to a start.
  if (from.end === 'start' && (!to || to.end === 'end')) {
    return to
      ? connect(state, to, from, flipRoute(drawn))
      : { state: closeIfMet({ pieces: replace(pieces, from.piece, [joinLegs([flipRoute(drawn), pieces[from.piece]])]), closed: false }) };
  }
  if (from.end === 'start' || (to && to.end === 'end')) {
    return { error: 'Connect an open end to the start of the next piece, or draw out from an end to add on.' };
  }

  // From an end, going nowhere in particular: extend that piece.
  if (!to) {
    return { state: closeIfMet({ pieces: replace(pieces, from.piece, [joinLegs([pieces[from.piece], drawn])]), closed: false }) };
  }

  // From the end of one piece to the start of the next (or its own start).
  const k = from.piece, m = to.piece;
  if (m === k) {
    if (n !== 1) return { error: 'That would leave other pieces stranded. Connect to the next open end instead.' };
    return { state: closeIfMet({ pieces: [joinLegs([pieces[k], drawn])], closed: false }) };
  }
  if (m !== (k + 1) % n) {
    return { error: 'That would leave part of the loop stranded. Connect to the next open end instead.' };
  }
  const merged = joinLegs([pieces[k], drawn, pieces[m]]);
  const rest = pieces.filter((_, i) => i !== k && i !== m);
  // Keep running order: the merged piece takes k's place.
  const at = m === 0 ? k - 1 : k;
  rest.splice(at, 0, merged);
  return { state: closeIfMet({ pieces: rest, closed: false }) };
}

// The first stroke of a loop drawn from scratch, starting at the pin.
export function startWith(drawn) {
  return closeIfMet({ pieces: [drawn], closed: false });
}

function replace(pieces, i, withPieces) {
  return [...pieces.slice(0, i), ...withPieces, ...pieces.slice(i + 1)];
}

export function totalMiles({ pieces }) {
  return pieces.reduce((m, p) => m + lineLength(p.coords), 0) / 1609.344;
}

// The finished loop, starting and finishing at the point nearest `start`.
export function finishedLoop({ pieces, closed }, start) {
  if (!closed) return null;
  const p = pieces[0];
  const last = p.coords.length - 1;
  let m = 0, best = Infinity;
  for (let i = 0; i < last; i++) {
    const d = haversine(p.coords[i], start);
    if (d < best) { best = d; m = i; }
  }
  if (m === 0) return p;
  return joinLegs([piece(p, m, last), piece(p, 0, m)]);
}
