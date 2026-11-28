// Small geometry helpers. Coordinates are [lon, lat] pairs, the order GeoJSON uses.

const EARTH_RADIUS_M = 6371008.8;
export const METERS_PER_MILE = 1609.344;

const toRad = (deg) => (deg * Math.PI) / 180;

// Straight-line distance between two points, in meters.
export function haversine([lon1, lat1], [lon2, lat2]) {
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(a));
}

// Total length of a line, in meters.
export function lineLength(coords) {
  let total = 0;
  for (let i = 1; i < coords.length; i++) total += haversine(coords[i - 1], coords[i]);
  return total;
}

// Run the loop the other way around. Start and end stay at home.
export function reverseLoop(coords) {
  return [...coords].reverse();
}

// Signed area of the loop (shoelace formula on lon/lat).
// Positive means counterclockwise, negative means clockwise.
export function signedArea(coords) {
  let sum = 0;
  for (let i = 0; i < coords.length - 1; i++) {
    const [x1, y1] = coords[i];
    const [x2, y2] = coords[i + 1];
    sum += x1 * y2 - x2 * y1;
  }
  return sum / 2;
}

export function direction(coords) {
  return signedArea(coords) < 0 ? 'clockwise' : 'counterclockwise';
}
