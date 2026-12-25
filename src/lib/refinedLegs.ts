import { DEFAULT_ROUTE_TYPE, DWELL_SECONDS } from "./lineKinds";
import { primaryStopIds } from "./lines";
import { decodePolyline, encodePolyline, LngLatPair, pathMeters } from "./polyline";
import { approxMetersBetween } from "./stationClusters";
import { MapDetail, PublishedLeg, Route, Stop, TransitMapData } from "./types";

/**
 * One stop-to-stop hop as it really runs, replacing an average-speed guess.
 * `seconds` is moving time only; the hold at the far stop is `dwellSeconds`.
 */
export type RefinedLeg = {
  /** The real road or track. Absent on a concept map, which keeps these times but draws its own lines. */
  path?: LngLatPair[];
  meters: number;
  seconds: number;
  dwellSeconds: number;
  /** Where the leg came from: a road-routing estimate or a published timetable. */
  source: "road" | "published";
};

/**
 * A route's refined legs, index-aligned with its primary pattern's hops
 * (`legs[i]` runs from stop `i` to stop `i + 1`). A null hop has no refined
 * answer (yet, or at all) and falls back to the concept line at an average speed.
 */
export type RefinedLegs = (RefinedLeg | null)[];

export type RefinedLegsByRoute = ReadonlyMap<string, RefinedLegs>;

export const NO_REFINED_LEGS: RefinedLegsByRoute = new Map();

/**
 * How far a stop may sit from the end of a published leg and still use it. Past
 * this the stop has been dragged somewhere the vehicle doesn't go, and keeping
 * the old track and time would be a lie.
 */
const PUBLISHED_STOP_TOLERANCE_METERS = 500;

/** The same legs without their paths: how a concept map is timed. */
export function timesOnly(legs: RefinedLegsByRoute): RefinedLegsByRoute {
  return new Map(
    [...legs].map(([routeId, routeLegs]) => [
      routeId,
      routeLegs.map((leg) => leg && { ...leg, path: undefined }),
    ])
  );
}

export function mapDetail(data: TransitMapData): MapDetail {
  return data.detail ?? "concept";
}

/** Buses (and vans) follow roads; every other type keeps to its published track. */
export function followsRoads(route: Route): boolean {
  return (route.routeType ?? DEFAULT_ROUTE_TYPE) === "bus";
}

/** Seconds a road vehicle holds at each stop: the route's own setting, else the shared default. */
export function routeDwellSeconds(route: Route): number {
  return route.dwellSec ?? DWELL_SECONDS;
}

function isNear(stop: Stop, point: LngLatPair): boolean {
  return (
    approxMetersBetween(stop, { lng: point[0], lat: point[1] }) <= PUBLISHED_STOP_TOLERANCE_METERS
  );
}

/**
 * The published run from `from` to `to` within one pattern's legs, or null. The
 * two needn't be neighbours: skipping the stops in between joins their legs, so
 * removing a stop makes an express over the same track rather than losing it.
 * Joined time is the sum of the moving times, which slightly overstates an
 * express (the timetable's braking and pulling away stay in).
 */
function findRun(legs: PublishedLeg[], from: Stop, to: Stop): RefinedLeg | null {
  const start = legs.findIndex((leg) => leg.fromStopId === from.id);
  if (start === -1) {
    return null;
  }
  const path: LngLatPair[] = [];
  let seconds = 0;
  for (let i = start; i < legs.length; i++) {
    const leg = legs[i];
    // Legs are stored in order; a gap means they no longer describe one run.
    if (i > start && leg.fromStopId !== legs[i - 1].toStopId) {
      return null;
    }
    const piece = decodePolyline(leg.path);
    path.push(...(path.length > 0 ? piece.slice(1) : piece));
    seconds += leg.seconds;
    if (leg.toStopId === to.id) {
      if (path.length < 2 || !isNear(from, path[0]) || !isNear(to, path[path.length - 1])) {
        return null;
      }
      return {
        path,
        meters: pathMeters(path),
        seconds,
        dwellSeconds: leg.dwellSeconds,
        source: "published",
      };
    }
  }
  return null;
}

function reversedLegs(legs: PublishedLeg[]): PublishedLeg[] {
  return legs
    .map((leg, i) => ({
      fromStopId: leg.toStopId,
      toStopId: leg.fromStopId,
      seconds: leg.seconds,
      // Running backwards, the hold at this leg's near stop is the one the
      // previous leg recorded on arrival there.
      dwellSeconds: legs[i - 1]?.dwellSeconds ?? 0,
      path: encodeReversed(leg.path),
    }))
    .reverse();
}

function encodeReversed(path: string): string {
  return encodePolyline(decodePolyline(path).reverse());
}

/**
 * Snap a route to published tracks and times. Its own legs come first; after
 * that any other route on the map that runs between the same two stops lends its
 * track, so a hand-drawn express over an imported line still follows the rails.
 */
export function publishedLegs(data: TransitMapData, route: Route): RefinedLegs {
  const stopsById = new Map(data.stops.map((stop) => [stop.id, stop]));
  const forward = [route, ...data.routes.filter((other) => other.id !== route.id && !followsRoads(other))]
    .flatMap((other) => other.patterns.map((pattern) => pattern.legs ?? []))
    .filter((legs) => legs.length > 0);
  const stopIds = primaryStopIds(route);
  if (forward.length === 0) {
    return stopIds.slice(1).map(() => null);
  }
  const pool = [...forward, ...forward.map(reversedLegs)];

  return stopIds.slice(1).map((toId, i) => {
    const from = stopsById.get(stopIds[i]);
    const to = stopsById.get(toId);
    if (!from || !to) {
      return null;
    }
    for (const legs of pool) {
      const run = findRun(legs, from, to);
      if (run) {
        return run;
      }
    }
    return null;
  });
}
