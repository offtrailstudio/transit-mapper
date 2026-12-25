"use client";

import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import { primaryStopIds } from "../lib/lines";
import {
  followsRoads,
  mapDetail,
  NO_REFINED_LEGS,
  publishedLegs,
  RefinedLegs,
  RefinedLegsByRoute,
  routeDwellSeconds,
  timesOnly,
} from "../lib/refinedLegs";
import { DEFAULT_DEPARTURE, departAt, fetchRoadRoute, RoadRoute, roadRouteKey } from "../lib/roadRouting";
import { Route, Stop, TransitMapData } from "../lib/types";
import { useEditorConfig } from "./ConfigContext";
import { useMapData } from "./MapDataContext";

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

type RefinedRoutesValue = {
  /**
   * Refined legs by route id, whichever way the map is drawn. On a concept map
   * they carry times but no paths, so consumers pass them on without checking.
   */
  legs: RefinedLegsByRoute;
  /** Null when a route has too few stops to run. */
  statusOf: (routeId: string) => RefinedRouteStatus | null;
  /** Ask again after a failed road lookup. */
  retry: () => void;
};

const RefinedRoutesContext = createContext<RefinedRoutesValue>({
  legs: NO_REFINED_LEGS,
  statusOf: () => null,
  retry: () => {},
});

/** Let a drag or a burst of edits settle before spending a routing request on it. */
const LOOKUP_DELAY_MS = 400;
/** A stop further than this from a road is probably misplaced, and is worth saying so. */
const FAR_FROM_ROAD_METERS = 75;

type Lookup = { ok: true; road: RoadRoute } | { ok: false; message: string };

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

/** Every road route worth looking up, with its cache key. */
function roadJobs(data: TransitMapData): { routeId: string; key: string; stops: Stop[] }[] {
  const stopsById = new Map(data.stops.map((stop) => [stop.id, stop]));
  const departure = data.departure ?? DEFAULT_DEPARTURE;
  return data.routes
    .filter((route) => !route.hidden && followsRoads(route))
    .map((route) => ({ routeId: route.id, stops: resolvedStops(route, stopsById) }))
    .filter(({ stops }) => stops.length >= 2)
    .map((job) => ({ ...job, key: roadRouteKey(job.stops, departure) }));
}

/**
 * Works out the refined legs once for everything that draws or times a route —
 * the line, the vehicles, the follow run, the timetable, the printed sheet — so
 * none of them can disagree about where a route goes or how long it takes.
 *
 * Published legs are derived from the map data. Road legs are fetched, and live
 * only in this provider's memory: undoing an edit is instant, but nothing from
 * the routing service is written into the map file or browser storage.
 */
export function RefinedRoutesProvider({ children }: { children: React.ReactNode }) {
  const { state } = useMapData();
  const { mapboxToken } = useEditorConfig();
  const data = state.data;
  const [lookups, setLookups] = useState<ReadonlyMap<string, Lookup>>(new Map());
  const inFlight = useRef(new Set<string>());

  const jobs = useMemo(() => roadJobs(data), [data]);
  const pendingKeys = [...new Set(jobs.map((job) => job.key))].filter((key) => !lookups.has(key));
  const pending = pendingKeys.join("\n");

  // Read through a ref so the effect re-runs only when the set of missing
  // answers changes, not on every unrelated edit (renaming a stop mustn't keep
  // pushing the lookup back).
  const jobsRef = useRef(jobs);
  const departureRef = useRef(data.departure);
  useEffect(() => {
    jobsRef.current = jobs;
    departureRef.current = data.departure;
  });

  useEffect(() => {
    if (!pending) return;
    const settle = (key: string, lookup: Lookup) =>
      setLookups((current) => new Map(current).set(key, lookup));

    const timer = setTimeout(() => {
      for (const key of pending.split("\n")) {
        const job = jobsRef.current.find((candidate) => candidate.key === key);
        if (!job || inFlight.current.has(key)) continue;
        if (!mapboxToken) {
          settle(key, { ok: false, message: "Drive times need a Mapbox token." });
          continue;
        }
        // Never aborted: an answer to a superseded edit is still a right answer
        // for its own key, and undo will want it.
        inFlight.current.add(key);
        fetchRoadRoute(job.stops, {
          token: mapboxToken,
          departAt: departAt(departureRef.current ?? DEFAULT_DEPARTURE, new Date()),
        })
          .then((road) => settle(key, { ok: true, road }))
          .catch((cause) =>
            settle(key, {
              ok: false,
              message: cause instanceof Error ? cause.message : "Road lookup failed.",
            })
          )
          .finally(() => inFlight.current.delete(key));
      }
    }, LOOKUP_DELAY_MS);
    return () => clearTimeout(timer);
  }, [pending, mapboxToken]);

  const value = useMemo<RefinedRoutesValue>(() => {
    const retry = () =>
      setLookups((current) => new Map([...current].filter(([, lookup]) => lookup.ok)));
    const jobsByRoute = new Map(jobs.map((job) => [job.routeId, job]));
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
    return {
      legs: mapDetail(data) === "refined" ? legs : timesOnly(legs),
      statusOf: (routeId) => statuses.get(routeId) ?? null,
      retry,
    };
  }, [data, jobs, lookups]);

  return <RefinedRoutesContext.Provider value={value}>{children}</RefinedRoutesContext.Provider>;
}

export function useRefinedRoutes(): RefinedRoutesValue {
  return useContext(RefinedRoutesContext);
}
