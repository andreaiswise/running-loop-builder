// Hops: places where a route sidesteps instead of running straight.
//
// OpenStreetMap often maps each sidewalk as its own path, joined to the
// other side by short crosswalk paths. The walking router doesn't care which
// side of the street you're on, so it switches sides whenever that's a few
// feet shorter, and it jogs through crosswalks that are drawn a little off
// the corner. A runner just goes straight, or turns at the corner, and picks
// a side as they go. Navigation apps see only the shape of the line, so
// every sidestep becomes "turn left, turn right" in your ears.
//
// The rule: a route changes streets only where streets meet (a path meeting
// a street counts). So a short stretch that turns one way and then the other
// is folded away:
//   - If the route carries on in the same direction afterwards, the stretch
//     becomes a straight line.
//   - If the route ends up turning, the stretch becomes one clean turn where
//     the way in and the way out meet.
// A single turn, a smooth bend (all one way) and a real side street are
// left alone.

const MAX_STRETCH = 70; // meters of route a sidestep can take up, at most
const MAX_OFFSET = 25;  // meters a folded line may sit from the original
const SHARP = 25;       // degrees: a direction change that counts as a turn
const SAME_WAY = 35;    // degrees: way in and way out this close = straight on
const LOOK = 15;        // meters of route used to judge a direction

const RAD = Math.PI / 180;
const unnamed = (name) => !name || name === '-' || /^(footway|sidewalk|crossing|path)$/i.test(name);

// Flat meters around a reference latitude, good enough at this scale.
const project = (lat0) => (p) => [p[0] * 111320 * Math.cos(lat0 * RAD), p[1] * 110540];

const heading = (a, b) => Math.atan2(b[0] - a[0], b[1] - a[1]) / RAD;
const turnAngle = (h1, h2) => ((h2 - h1 + 540) % 360) - 180;

function distToSegment(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const len = dx * dx + dy * dy;
  const t = len ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len)) : 0;
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}
const distToLine = (p, line) => Math.min(...line.slice(1).map((b, k) => distToSegment(p, line[k], b)));

// Where the line through a (heading ha) meets the line through b (heading
// hb), as long as it's ahead of a and behind b.
function meet(a, ha, b, hb) {
  // Solve a + t*u = b - s*v for t (ahead of a) and s (behind b).
  const u = [Math.sin(ha * RAD), Math.cos(ha * RAD)];
  const v = [Math.sin(hb * RAD), Math.cos(hb * RAD)];
  const det = u[0] * v[1] - u[1] * v[0];
  if (Math.abs(det) < 1e-9) return null;
  const rx = b[0] - a[0], ry = b[1] - a[1];
  const t = (rx * v[1] - ry * v[0]) / det;
  const s = (u[0] * ry - u[1] * rx) / det;
  if (t <= 0 || s <= 0) return null;
  return [a[0] + t * u[0], a[1] + t * u[1]];
}

// route: { coords, waytypes, steps, crossings }. Returns a new route with
// sidesteps folded away, road types and turns lined up with the new points,
// and `straightened` set to how many sidesteps were removed.
export function straightenHops(route) {
  // Folding one sidestep can change how the next one looks, so repeat
  // until a pass finds nothing.
  let current = { ...route };
  let total = 0;
  for (let pass = 0; pass < 6; pass++) {
    const next = foldOnce(current);
    if (!next.straightened) break;
    total += next.straightened;
    current = next;
  }
  return { ...current, straightened: total };
}

function foldOnce(route) {
  const n = route.coords.length;
  if (n < 5) return { ...route, straightened: 0 };
  const lat0 = route.coords[0][1];
  const xy = route.coords.map(project(lat0));

  const cum = [0];
  for (let k = 1; k < n; k++) cum.push(cum[k - 1] + Math.hypot(xy[k][0] - xy[k - 1][0], xy[k][1] - xy[k - 1][1]));

  // Direction arriving at k (from the point LOOK meters earlier) and leaving k.
  const headingIn = (k) => {
    let a = k - 1;
    while (a > 0 && cum[k] - cum[a] < LOOK) a--;
    return cum[k] - cum[a] > 1 ? heading(xy[a], xy[k]) : null;
  };
  const headingOut = (k) => {
    let b = k + 1;
    while (b < n - 1 && cum[b] - cum[k] < LOOK) b++;
    return cum[b] - cum[k] > 1 ? heading(xy[k], xy[b]) : null;
  };
  // Direction change at each point, between its neighbors.
  const bend = xy.map((p, k) => {
    if (k === 0 || k === n - 1) return 0;
    if (cum[k] - cum[k - 1] < 0.3 || cum[k + 1] - cum[k] < 0.3) return 0;
    return turnAngle(heading(xy[k - 1], p), heading(p, xy[k + 1]));
  });

  // Name of the street the route is on at each point, from the turn list.
  const nameAt = new Array(n).fill(null);
  const named = (route.steps || []).filter((s) => s.way_points && !unnamed(s.name));
  for (const s of named) for (let k = s.way_points[0]; k < Math.min(s.way_points[1], n); k++) nameAt[k] = s.name;
  const lastName = (k) => { for (let m = k; m >= 0; m--) if (nameAt[m]) return nameAt[m]; return null; };
  const nextName = (k) => { for (let m = k; m < n; m++) if (nameAt[m]) return nameAt[m]; return null; };

  // Each fold: from i to j (both kept), plus the corner point if it turns.
  const folds = [];
  let i = 1;
  while (i < n - 2) {
    let found = null;
    // Longest stretch starting at i that folds cleanly.
    let far = i + 2;
    while (far < n - 2 && cum[far + 1] - cum[i] <= MAX_STRETCH) far++;
    for (let j = far; j > i + 1; j--) {
      if (cum[j] - cum[i] > MAX_STRETCH) continue;
      // Start and end on straight ground, so the whole sidestep is inside.
      if (Math.abs(bend[i]) > SHARP || Math.abs(bend[j]) > SHARP) continue;
      const turns = [];
      for (let k = i + 1; k < j; k++) if (Math.abs(bend[k]) > SHARP) turns.push(bend[k]);
      // Needs turns both ways. All one way is a bend or a single turn.
      if (!turns.some((t) => t > 0) || !turns.some((t) => t < 0)) continue;
      const hIn = headingIn(i), hOut = headingOut(j);
      if (hIn === null || hOut === null) continue;
      const net = turnAngle(hIn, hOut);
      if (Math.abs(net) > 150) continue; // turnarounds are spurs, handled elsewhere

      let line, corner = null;
      if (Math.abs(net) < SAME_WAY) {
        line = [xy[i], xy[j]];
        // The straight line must run the way the street runs, not across it.
        const h = heading(xy[i], xy[j]);
        if (Math.abs(turnAngle(hIn, h)) > SAME_WAY || Math.abs(turnAngle(h, hOut)) > SAME_WAY) continue;
        let fits = true;
        for (let k = i + 1; k < j && fits; k++) if (distToLine(xy[k], line) > MAX_OFFSET) fits = false;
        if (!fits) continue;
      } else {
        // One turn: pick the route's own point that works best as the
        // corner, so the line stays on mapped ground. Arriving at it and
        // leaving it must run the way the streets run.
        let bestFit = Infinity;
        for (let c = i + 1; c < j; c++) {
          const h1 = heading(xy[i], xy[c]), h2 = heading(xy[c], xy[j]);
          if (Math.hypot(xy[c][0] - xy[i][0], xy[c][1] - xy[i][1]) > 2 && Math.abs(turnAngle(hIn, h1)) > SAME_WAY) continue;
          if (Math.hypot(xy[j][0] - xy[c][0], xy[j][1] - xy[c][1]) > 2 && Math.abs(turnAngle(h2, hOut)) > SAME_WAY) continue;
          const cand = [xy[i], xy[c], xy[j]];
          let fit = 0;
          for (let k = i + 1; k < j; k++) fit = Math.max(fit, distToLine(xy[k], cand));
          if (fit < bestFit) { bestFit = fit; corner = c; }
        }
        if (corner === null || bestFit > MAX_OFFSET) continue;
      }

      // A named street inside the stretch that isn't the street you're on
      // before or after it is a real turn onto a real street: leave it.
      const before = lastName(i), after = nextName(j + 1) ?? nextName(j);
      let other = false;
      for (let k = i + 1; k < j; k++) if (nameAt[k] && nameAt[k] !== before && nameAt[k] !== after) other = true;
      if (other) continue;
      if (corner === null && before && after && before !== after) continue;

      found = { i, j, corner };
      break;
    }
    if (found) {
      folds.push(found);
      // Leave the next stretch for the next pass, so its directions are
      // judged on the cleaned-up line.
      i = found.j;
      while (i < n - 2 && cum[i] - cum[found.j] < LOOK) i++;
    } else i++;
  }

  if (!folds.length) return { ...route, straightened: 0 };

  // Original indices of the points that stay.
  const kept = [];
  let f = 0;
  for (let k = 0; k < n; k++) {
    const fold = folds[f];
    if (fold && k > fold.i && k < fold.j && k !== fold.corner) continue;
    if (fold && k === fold.j) f++;
    kept.push(k);
  }
  const coords = kept.map((o) => route.coords[o]);

  // Road type of each new stretch: the original stretch arriving at the
  // next kept point.
  const typeAt = (o) => route.waytypes?.find(([a, b]) => o >= a && o < b)?.[2];
  const waytypes = [];
  for (let m = 0; m < kept.length - 1; m++) {
    const t = typeAt(kept[m + 1] - 1);
    if (t === undefined) continue;
    const last = waytypes.at(-1);
    if (last && last[2] === t && last[1] === m) last[1] = m + 1;
    else waytypes.push([m, m + 1, t]);
  }

  // Turn list: an instruction inside a folded stretch moves to its corner
  // (or to where the stretch starts). Unnamed sidestep instructions drop out.
  const foldOf = (o) => folds.find((fold) => o > fold.i && o < fold.j);
  const newIndex = (o) => {
    const fold = foldOf(o);
    if (fold) o = fold.corner ?? fold.i;
    let lo = 0, hi = kept.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (kept[mid] <= o) lo = mid; else hi = mid - 1;
    }
    return lo;
  };
  const steps = (route.steps || [])
    .filter((s) => !s.way_points || !foldOf(s.way_points[0]) || !unnamed(s.name))
    .map((s) => (s.way_points ? { ...s, way_points: s.way_points.map(newIndex) } : s));

  // Crossings that were on a removed sidestep are gone.
  const to = project(lat0);
  const crossings = route.crossings == null
    ? route.crossings
    : route.crossings.filter((c) => coords.slice(1).some((b, k) => distToSegment(to(c), to(coords[k]), to(b)) < 10));

  const out = { ...route, coords, waytypes, steps, crossings, straightened: folds.length };
  if (route.wayPoints) out.wayPoints = route.wayPoints.map(newIndex);
  return out;
}
