import { decodePolyline, LngLatPair, pathMeters } from "./polyline";
import { Departure, DepartureDay, Stop } from "./types";

/** One driven hop, before the route's own stop time is added. */
export type RoadLeg = { path: LngLatPair[]; meters: number; seconds: number };

export type RoadRoute = {
  legs: RoadLeg[];
  /** Metres from each stop to the road it was snapped to, in stop order. */
  snapMeters: number[];
};

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

/** The Directions API takes at most this many coordinates per driving request. */
export const MAX_ROAD_STOPS = 25;

export const DEFAULT_DEPARTURE: Departure = { day: "weekday", time: "10:00" };

const ENDPOINT = "https://api.mapbox.com/directions/v5/mapbox/driving";

/** Wednesday stands in for "a weekday": furthest from Monday-holiday and Friday-getaway traffic. */
const DAY_INDEX: Record<DepartureDay, number> = { sunday: 0, weekday: 3, saturday: 6 };

/**
 * The next matching day at the chosen time, as the zone-less local timestamp the
 * API reads in the *route's* time zone. Always at least a day ahead, so the
 * answer reflects typical traffic for that hour rather than whatever is
 * happening on the road right now.
 */
export function departAt(departure: Departure, now: Date): string {
  const date = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const ahead = (DAY_INDEX[departure.day] - date.getDay() + 7) % 7 || 7;
  date.setDate(date.getDate() + ahead);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${departure.time}`;
}

type DirectionsResponse = {
  code?: string;
  message?: string;
  routes?: {
    geometry: string;
    legs: { duration: number; annotation?: { distance?: number[] } }[];
  }[];
  waypoints?: { distance?: number }[];
};

function explain(status: number, body: DirectionsResponse): string {
  if (body.code === "NoRoute" || body.code === "NoSegment") {
    return "No road connects these stops. Check that each one is near a road.";
  }
  if (status === 401 || status === 403) {
    return "The Mapbox token isn't allowed to look up directions.";
  }
  if (status === 429) {
    return "Too many road lookups at once. Try again in a minute.";
  }
  return body.message ?? `Road lookup failed (${status}).`;
}

async function fetchChunk(
  stops: Stop[],
  options: { token: string; departAt: string; signal?: AbortSignal; fetchImpl: FetchLike }
): Promise<RoadRoute> {
  const coords = stops.map((stop) => `${stop.lng.toFixed(6)},${stop.lat.toFixed(6)}`).join(";");
  const params = new URLSearchParams({
    access_token: options.token,
    depart_at: options.departAt,
    geometries: "polyline",
    overview: "full",
    // One distance per geometry segment, grouped by leg: their counts are what
    // cut the single returned line back into stop-to-stop pieces.
    annotations: "distance",
  });
  const res = await options.fetchImpl(`${ENDPOINT}/${coords}?${params}`, { signal: options.signal });
  const body = (await res.json().catch(() => ({}))) as DirectionsResponse;
  const route = body.routes?.[0];
  if (!res.ok || body.code !== "Ok" || !route) {
    throw new Error(explain(res.status, body));
  }

  const line = decodePolyline(route.geometry);
  let cursor = 0;
  const legs = route.legs.map((leg, i): RoadLeg => {
    const segments = leg.annotation?.distance?.length ?? 0;
    const isLast = i === route.legs.length - 1;
    const end = isLast ? line.length - 1 : Math.min(line.length - 1, cursor + segments);
    let path = line.slice(cursor, end + 1);
    if (path.length === 1) {
      path = [path[0], path[0]];
    }
    cursor = end;
    return { path, meters: pathMeters(path), seconds: leg.duration };
  });
  return { legs, snapMeters: stops.map((_, i) => body.waypoints?.[i]?.distance ?? 0) };
}

/**
 * Drive `stops` in order along real roads. The whole route goes in one request
 * where it fits (longer ones split, sharing the stop at each seam), so a vehicle
 * leaves each stop the way it was already facing instead of making a U-turn at
 * every one.
 *
 * Results are for display in the current session: callers keep them in memory
 * and don't write them into the map file.
 */
export async function fetchRoadRoute(
  stops: Stop[],
  options: { token: string; departAt: string; signal?: AbortSignal; fetchImpl?: FetchLike }
): Promise<RoadRoute> {
  const fetchImpl = options.fetchImpl ?? ((url, init) => fetch(url, init));
  const chunks: Stop[][] = [];
  for (let i = 0; i < stops.length - 1; i += MAX_ROAD_STOPS - 1) {
    chunks.push(stops.slice(i, i + MAX_ROAD_STOPS));
  }
  const parts = await Promise.all(chunks.map((chunk) => fetchChunk(chunk, { ...options, fetchImpl })));
  return {
    legs: parts.flatMap((part) => part.legs),
    snapMeters: parts.flatMap((part, i) => (i === 0 ? part.snapMeters : part.snapMeters.slice(1))),
  };
}

/** Same stops, same places, same departure → same answer: the in-memory cache key. */
export function roadRouteKey(stops: Stop[], departure: Departure): string {
  const coords = stops.map((stop) => `${stop.lng.toFixed(5)},${stop.lat.toFixed(5)}`).join(";");
  return `${departure.day}@${departure.time}|${coords}`;
}
