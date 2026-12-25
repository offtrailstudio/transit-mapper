import { primaryStopIds } from "./lines";
import { followsRoads, publishedLegs, RefinedLegs, RefinedLegsByRoute, routeDwellSeconds } from "./refinedLegs";
import { DEFAULT_DEPARTURE, departAt, fetchRoadRoute, RoadRoute, roadRouteKey } from "./roadRouting";
import { Route, Stop, TransitMapData } from "./types";

/**
 * Where one route's times come from. `partial` and `missing` are the
 * published-track cases: some or none of its hops have a published time and
 * track, and the rest fall back to an average speed.
 */
export type RefinedRouteStatus =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "road"; farStops: { stopId: string; meters: number }[] }
  | { kind: "published" }
  | { kind: "partial" }
  | { kind: "missing" };

/** The answer to one road lookup, good or bad. */
export type RoadLookup = { ok: true; road: RoadRoute } | { ok: false; message: string };

/** A road route worth looking up. Routes over the same stops share a `key`. */
export type RoadJob = { routeId: string; key: string; stops: Stop[] };

export type RefinedMap = {
  legs: RefinedLegsByRoute;
  /** By route id. A route with too few stops to run has no entry. */
  statuses: ReadonlyMap<string, RefinedRouteStatus>;
};

/** A stop further than this from a road is probably misplaced, and is worth saying so. */
const FAR_FROM_ROAD_METERS = 75;

function resolvedStops(route: Route, stopsById: Map<string, Stop>): Stop[] {
  const stops: Stop[] = [];
  for (const id of primaryStopIds(route)) {
    const stop = stopsById.get(id);
    // Same rule as buildRouteSchedule: a missing stop ends the run.
    if (!stop) break;
    stops.push(stop);
  }
  return stops;
}

/** The road lookups a map needs: one per visible bus route with somewhere to go. */
export function roadJobs(data: TransitMapData): RoadJob[] {
  const stopsById = new Map(data.stops.map((stop) => [stop.id, stop]));
  const departure = data.departure ?? DEFAULT_DEPARTURE;
  return data.routes
    .filter((route) => !route.hidden && followsRoads(route))
    .map((route) => ({ routeId: route.id, stops: resolvedStops(route, stopsById) }))
    .filter(({ stops }) => stops.length >= 2)
    .map((job) => ({ ...job, key: roadRouteKey(job.stops, departure) }));
}

/** Looks one job up. Failures come back as an answer, so one bad route can't sink the rest. */
export async function lookUpRoad(
  data: TransitMapData,
  job: RoadJob,
  options: { token: string; now?: Date; fetchImpl?: typeof fetch }
): Promise<RoadLookup> {
  try {
    const road = await fetchRoadRoute(job.stops, {
      token: options.token,
      departAt: departAt(data.departure ?? DEFAULT_DEPARTURE, options.now ?? new Date()),
      fetchImpl: options.fetchImpl,
    });
    return { ok: true, road };
  } catch (cause) {
    return { ok: false, message: cause instanceof Error ? cause.message : "Road lookup failed." };
  }
}

/**
 * Every route's refined legs, from published times and whichever road lookups
 * have come back. Pure, so a UI can call it again as each answer arrives.
 */
export function refinedLegsFrom(
  data: TransitMapData,
  lookups: ReadonlyMap<string, RoadLookup>
): RefinedMap {
  const jobsByRoute = new Map(roadJobs(data).map((job) => [job.routeId, job]));
  const legs = new Map<string, RefinedLegs>();
  const statuses = new Map<string, RefinedRouteStatus>();
  for (const route of data.routes) {
    const job = jobsByRoute.get(route.id);
    if (job) {
      const lookup = lookups.get(job.key);
      if (!lookup) {
        statuses.set(route.id, { kind: "loading" });
      } else if (!lookup.ok) {
        statuses.set(route.id, { kind: "error", message: lookup.message });
      } else {
        const dwellSeconds = routeDwellSeconds(route);
        legs.set(
          route.id,
          lookup.road.legs.map((leg) => ({ ...leg, dwellSeconds, source: "road" as const }))
        );
        const farStops = lookup.road.snapMeters
          .map((meters, i) => ({ stopId: job.stops[i].id, meters }))
          .filter(({ meters }) => meters > FAR_FROM_ROAD_METERS);
        statuses.set(route.id, { kind: "road", farStops });
      }
    } else if (!followsRoads(route) && primaryStopIds(route).length >= 2) {
      const published = publishedLegs(data, route);
      legs.set(route.id, published);
      const found = published.filter(Boolean).length;
      statuses.set(route.id, {
        kind: found === published.length ? "published" : found > 0 ? "partial" : "missing",
      });
    }
  }
  return { legs, statuses };
}

/** The whole thing in one call, for anything without a screen to update: look every road up, then resolve. */
export async function refineMap(
  data: TransitMapData,
  options: { token: string; now?: Date; fetchImpl?: typeof fetch }
): Promise<RefinedMap> {
  const jobs = new Map(roadJobs(data).map((job) => [job.key, job]));
  const answers = await Promise.all(
    [...jobs].map(async ([key, job]) => [key, await lookUpRoad(data, job, options)] as const)
  );
  return refinedLegsFrom(data, new Map(answers));
}
