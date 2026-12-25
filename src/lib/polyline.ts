import { approxMetersBetween } from "./stationClusters";

export type LngLatPair = [number, number];

/**
 * Google's encoded-polyline format at five decimal places (about a metre) — what
 * the Mapbox Directions API returns and a compact way to keep published track
 * geometry inside a map file. The format stores lat before lng; this module's
 * callers only ever see the editor's `[lng, lat]` order.
 */
const PRECISION = 1e5;

export function encodePolyline(path: LngLatPair[]): string {
  let out = "";
  let prevLat = 0;
  let prevLng = 0;
  const write = (delta: number) => {
    let value = delta < 0 ? ~(delta << 1) : delta << 1;
    while (value >= 0x20) {
      out += String.fromCharCode((0x20 | (value & 0x1f)) + 63);
      value >>= 5;
    }
    out += String.fromCharCode(value + 63);
  };
  for (const [lng, lat] of path) {
    const latE5 = Math.round(lat * PRECISION);
    const lngE5 = Math.round(lng * PRECISION);
    write(latE5 - prevLat);
    write(lngE5 - prevLng);
    prevLat = latE5;
    prevLng = lngE5;
  }
  return out;
}

export function decodePolyline(encoded: string): LngLatPair[] {
  const path: LngLatPair[] = [];
  let index = 0;
  let lat = 0;
  let lng = 0;
  const read = (): number => {
    let shift = 0;
    let value = 0;
    let byte = 0;
    do {
      byte = encoded.charCodeAt(index++) - 63;
      value |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20 && index < encoded.length);
    return value & 1 ? ~(value >> 1) : value >> 1;
  };
  while (index < encoded.length) {
    lat += read();
    lng += read();
    path.push([lng / PRECISION, lat / PRECISION]);
  }
  return path;
}

/** Metres along a path, end to end. */
export function pathMeters(path: LngLatPair[]): number {
  let total = 0;
  for (let i = 1; i < path.length; i++) {
    total += approxMetersBetween(
      { lng: path[i - 1][0], lat: path[i - 1][1] },
      { lng: path[i][0], lat: path[i][1] }
    );
  }
  return total;
}

/**
 * Nearest point to `p` on the segment `a`→`b`, on a local flat plane: metres
 * away, and how far along the segment (0–1) it falls.
 */
export function nearestOnSegment(
  p: LngLatPair,
  a: LngLatPair,
  b: LngLatPair
): { meters: number; fraction: number } {
  const kx = 111_320 * Math.cos((p[1] * Math.PI) / 180);
  const ky = 111_320;
  const ax = (a[0] - p[0]) * kx;
  const ay = (a[1] - p[1]) * ky;
  const dx = (b[0] - a[0]) * kx;
  const dy = (b[1] - a[1]) * ky;
  const len2 = dx * dx + dy * dy;
  const fraction = len2 === 0 ? 0 : Math.min(1, Math.max(0, -(ax * dx + ay * dy) / len2));
  return { meters: Math.hypot(ax + fraction * dx, ay + fraction * dy), fraction };
}

/**
 * Douglas–Peucker: drops points that sit within `toleranceMeters` of the line
 * through their neighbours. Iterative, because a published shape can run to tens
 * of thousands of points. Endpoints always survive.
 */
export function simplifyPath(path: LngLatPair[], toleranceMeters: number): LngLatPair[] {
  if (path.length <= 2) {
    return path;
  }
  const keep = new Uint8Array(path.length);
  keep[0] = 1;
  keep[path.length - 1] = 1;
  const stack: [number, number][] = [[0, path.length - 1]];
  while (stack.length > 0) {
    const [start, end] = stack.pop()!;
    let worst = -1;
    let worstMeters = toleranceMeters;
    for (let i = start + 1; i < end; i++) {
      const { meters } = nearestOnSegment(path[i], path[start], path[end]);
      if (meters > worstMeters) {
        worst = i;
        worstMeters = meters;
      }
    }
    if (worst !== -1) {
      keep[worst] = 1;
      stack.push([start, worst], [worst, end]);
    }
  }
  return path.filter((_, i) => keep[i] === 1);
}
