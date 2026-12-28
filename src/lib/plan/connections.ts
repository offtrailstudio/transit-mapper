import { routeStopIds } from "../lines";
import { approxMetersBetween } from "../stationClusters";
import type { DepartureDay, Route, Stop, TransitMapData, Trip } from "../types";
import { SERVICE_DAYS, tripReader, tripsOn, type TripCall } from "./trips";

/** What counts as making a connection: a wait in this range, between stops this close. */
export type ConnectionRule = {
  minMinutes: number;
  maxMinutes: number;
  /** How far apart, in a straight line, two stops can be and still be one place to change. */
  walkMeters: number;
};

/** Enough time to walk from the platform, and not long enough to give up. */
export const DEFAULT_CONNECTION: ConnectionRule = { minMinutes: 5, maxMinutes: 20, walkMeters: 250 };

type Reader = ReturnType<typeof tripReader>;

/** Every arrival of a line near a stop on one kind of day, in order. Trips that start there don't arrive. */
export function arrivalsAt(
  plan: TransitMapData,
  line: Route,
  day: DepartureDay,
  stop: Stop,
  walkMeters: number,
  read: Reader
): number[] {
  const near = new Set(plan.stops.filter((other) => approxMetersBetween(other, stop) <= walkMeters).map((s) => s.id));
  return tripsOn(line, day)
    .flatMap((trip) => read(line, trip).slice(1).filter((call) => near.has(call.stopId)).slice(0, 1))
    .map((call) => call.arrivalSec)
    .sort((a, b) => a - b);
}

/** One trip that people change to or from, and the best wait it gets. */
export type ConnectingTrip = {
  tripId: string;
  /** Where the change is made: the stop of the line being counted. */
  stopId: string;
  /** When the counted trip arrives there or leaves, in seconds after midnight. */
  timeSec: number;
  /** Minutes to or from the nearest trip of the other line that leaves time to change. Null when there isn't one. */
  waitMin: number | null;
  /** Whether that wait is short enough to count. */
  made: boolean;
};

/** Changing from one line to another on one kind of day, counted from both sides. */
export type Connection = {
  day: DepartureDay;
  fromRouteId: string;
  toRouteId: string;
  /** Trips that arrive, and the wait for the next useful trip of the other line. */
  arriving: ConnectingTrip[];
  /** Trips that leave, and the wait since the last useful arrival of the other line. */
  leaving: ConnectingTrip[];
};

type LineDay = { route: Route; stopIds: string[]; trips: { trip: Trip; calls: TripCall[] }[] };
type IsNear = (a: string, b: string) => boolean;

/** Lines sharing more of their stops than this run the same way, or back again, so nobody changes between them. */
const SAME_CORRIDOR = 0.6;

/**
 * Every change between two timetabled lines, and which trips make it. It leaves
 * out changes nobody would make: back the way they came, or to a line that only
 * goes where the first one does.
 */
export function findConnections(
  plan: TransitMapData,
  rule: ConnectionRule,
  read: Reader,
  involving?: ReadonlySet<string>
): Connection[] {
  const near = nearbyStops(plan.stops, rule.walkMeters);
  const isNear: IsNear = (a, b) => near.get(a)?.has(b) ?? false;
  return SERVICE_DAYS.flatMap((day) => {
    const lines = plan.routes
      .map((route): LineDay => ({
        route,
        stopIds: routeStopIds(route),
        trips: tripsOn(route, day).map((trip) => ({ trip, calls: read(route, trip) })),
      }))
      .filter((line) => line.trips.length > 0);
    return lines.flatMap((from) =>
      lines.flatMap((to) => {
        if (from.route.id === to.route.id) return [];
        if (involving && !involving.has(from.route.id) && !involving.has(to.route.id)) return [];
        return connect(from, to, day, isNear, rule) ?? [];
      })
    );
  });
}

/** Keeps the best wait a trip has found so far. */
function note(all: Map<string, ConnectingTrip>, trip: ConnectingTrip): void {
  const known = all.get(trip.tripId);
  if (!known || (trip.waitMin !== null && (known.waitMin === null || trip.waitMin < known.waitMin))) {
    all.set(trip.tripId, trip);
  }
}

const inOrder = (trips: Map<string, ConnectingTrip>) => [...trips.values()].sort((a, b) => a.timeSec - b.timeSec);

function connect(from: LineDay, to: LineDay, day: DepartureDay, isNear: IsNear, rule: ConnectionRule): Connection | null {
  // Worth changing only if it leads somewhere new, from somewhere the other line doesn't go.
  const onlyFrom = new Set(from.stopIds.filter((id) => !to.stopIds.some((other) => isNear(id, other))));
  const onlyTo = new Set(to.stopIds.filter((id) => !from.stopIds.some((other) => isNear(id, other))));
  const shared = Math.max(1 - onlyFrom.size / from.stopIds.length, 1 - onlyTo.size / to.stopIds.length);
  if (shared > SAME_CORRIDOR) return null;
  const arriving = new Map<string, ConnectingTrip>();
  const leaving = new Map<string, ConnectingTrip>();
  const arrivals = from.trips.flatMap(({ trip, calls }) =>
    calls.flatMap((call, i) => (calls.slice(0, i).some((c) => onlyFrom.has(c.stopId)) ? [{ trip, call }] : []))
  );
  const departures = to.trips.flatMap(({ trip, calls }) =>
    calls.flatMap((call, i) => (calls.slice(i + 1).some((c) => onlyTo.has(c.stopId)) ? [{ trip, call }] : []))
  );
  for (const a of arrivals) {
    for (const b of departures) {
      if (!isNear(a.call.stopId, b.call.stopId)) continue;
      const wait = (b.call.departureSec - a.call.arrivalSec) / 60;
      const waitMin = wait >= rule.minMinutes ? Math.round(wait) : null;
      const made = waitMin !== null && wait <= rule.maxMinutes;
      note(arriving, { tripId: a.trip.id, stopId: a.call.stopId, timeSec: a.call.arrivalSec, waitMin, made });
      note(leaving, { tripId: b.trip.id, stopId: b.call.stopId, timeSec: b.call.departureSec, waitMin, made });
    }
  }
  if (arriving.size === 0) return null;
  return {
    day,
    fromRouteId: from.route.id,
    toRouteId: to.route.id,
    arriving: inOrder(arriving),
    leaving: inOrder(leaving),
  };
}

function nearbyStops(stops: Stop[], meters: number): Map<string, Set<string>> {
  const near = new Map(stops.map((stop) => [stop.id, new Set([stop.id])]));
  for (let i = 0; i < stops.length; i++) {
    for (let j = i + 1; j < stops.length; j++) {
      if (approxMetersBetween(stops[i], stops[j]) <= meters) {
        near.get(stops[i].id)!.add(stops[j].id);
        near.get(stops[j].id)!.add(stops[i].id);
      }
    }
  }
  return near;
}
