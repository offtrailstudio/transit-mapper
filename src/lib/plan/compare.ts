import { DEFAULT_ROUTE_TYPE, ROUTE_TYPES, speedForRoute } from "../lineKinds";
import { NO_REFINED_LEGS, type RefinedLegsByRoute } from "../refinedLegs";
import { approxMetersBetween } from "../stationClusters";
import { buildRouteTimetable } from "../timetable";
import type { DepartureDay, Route, RouteType, TransitMapData } from "../types";
import {
  DEFAULT_CONNECTION,
  findConnections,
  type ConnectingTrip,
  type Connection,
  type ConnectionRule,
} from "./connections";
import { gapsOn, median, SERVICE_DAYS, tripReader, tripsOn } from "./trips";
import { fewestVehicles, type Run } from "./vehicles";

export type BeforeAfter<T> = { before: T; after: T };

/** One line on one kind of day. A side is null when it doesn't run then. */
export type LineDaySummary = {
  departures: number;
  firstSec: number;
  lastSec: number;
  /** From its first departure to its last arrival, in minutes. A longer one can mean a longer day for a driver. */
  spanMin: number;
  /** The longest anyone waits between two departures in the same direction, in minutes. Null with only one. */
  longestGapMin: number | null;
  /** Hours its vehicles spend carrying people: the least a driver could be paid for. */
  serviceHours: number;
};

export type LineChange = {
  routeId: string;
  name: string;
  kind: "added" | "removed" | "changed";
  /** Minutes for a typical trip, end to end. */
  tripMinutes: BeforeAfter<number | null>;
  /** How often it runs, for a line with no listed departures. */
  headwayMin: BeforeAfter<number | null>;
  /** Only the kinds of day whose timetable changed. */
  days: ({ day: DepartureDay } & BeforeAfter<LineDaySummary | null>)[];
};

/** A stop where a different number of trips call, on one kind of day. */
export type StopChange = { stopId: string; name: string; day: DepartureDay } & BeforeAfter<number>;

export type VehicleChange = { routeType: RouteType; day: DepartureDay } & BeforeAfter<number | null>;

export type ConnectionChange = {
  day: DepartureDay;
  from: string;
  to: string;
  /** Which line's trips are counted: the one with fewer, since each of its trips matters more. */
  counted: "from" | "to";
  before: { made: number; of: number };
  after: { made: number; of: number };
  /** Trips that make the connection now and didn't. */
  gained: ChangedConnection[];
  /** Trips that made it and don't now. */
  lost: ChangedConnection[];
};

/** One trip whose connection changed, where and when it changes now, or did if there's nothing to wait for any more. */
export type ChangedConnection = {
  stop: string;
  timeSec: number;
  /** The wait on each side. Null when there's no trip to wait for, or the trip itself isn't there. */
  waitMin: BeforeAfter<number | null>;
};

export type PlanComparison = {
  lines: LineChange[];
  stops: StopChange[];
  vehicles: VehicleChange[];
  connections: ConnectionChange[];
  /** What this can't tell you about the change, in words. */
  unknown: string[];
};

export type CompareOptions = {
  /** Running times of lines without their own trip times, for each plan. */
  legs?: Partial<BeforeAfter<RefinedLegsByRoute>>;
  connection?: Partial<ConnectionRule>;
  /** Minutes a vehicle needs between trips. 0 gives the true minimum. */
  layoverMinutes?: number;
};

type Side = { plan: TransitMapData; read: ReturnType<typeof tripReader>; legs: RefinedLegsByRoute };

/** What a set of changes costs and gains: only what's different between the two plans. */
export function comparePlans(
  before: TransitMapData,
  after: TransitMapData,
  options: CompareOptions = {}
): PlanComparison {
  const side = (plan: TransitMapData, legs = NO_REFINED_LEGS): Side => ({ plan, legs, read: tripReader(plan, legs) });
  const old = side(before, options.legs?.before);
  const now = side(after, options.legs?.after);
  const rule = { ...DEFAULT_CONNECTION, ...options.connection };

  const lines = lineChanges(old, now);
  // A line that lists its departures on one side only can't be counted: its trips would all look new, or gone.
  const unlisted = lines.filter(({ routeId }) =>
    [routeIn(old, routeId), routeIn(now, routeId)].some((route) => route && !route.trips)
  );
  const skipped = new Set(unlisted.map((line) => line.routeId));
  const counted = (s: Side): Side => ({
    ...s,
    plan: { ...s.plan, routes: s.plan.routes.filter((route) => !skipped.has(route.id)) },
  });
  const [oldCounted, nowCounted] = [counted(old), counted(now)];
  const countable = lines.filter((line) => !skipped.has(line.routeId));
  const touched = new Set(countable.map((line) => line.routeId));
  return {
    lines,
    stops: stopChanges(oldCounted, nowCounted, touched),
    vehicles: vehicleChanges(oldCounted, nowCounted, countable, (options.layoverMinutes ?? 0) * 60),
    connections: connectionChanges(oldCounted, nowCounted, rule, touched),
    unknown: unknowns(lines, unlisted),
  };
}

const routeIn = (side: Side, id: string) => side.plan.routes.find((route) => route.id === id);

// --- Lines ---

function lineChanges(old: Side, now: Side): LineChange[] {
  const ids = new Set([...old.plan.routes, ...now.plan.routes].map((route) => route.id));
  return [...ids].flatMap((id) => {
    const was = routeIn(old, id);
    const is = routeIn(now, id);
    if (was && is && was === is && !stopMoved(old, now, is)) return [];
    const change: LineChange = {
      routeId: id,
      name: (is ?? was)!.name,
      kind: !was ? "added" : !is ? "removed" : "changed",
      tripMinutes: { before: was ? tripMinutes(old, was) : null, after: is ? tripMinutes(now, is) : null },
      headwayMin: {
        before: was && !was.trips ? (was.headwayMin ?? null) : null,
        after: is && !is.trips ? (is.headwayMin ?? null) : null,
      },
      days: SERVICE_DAYS.flatMap((day) => {
        if (timetableOn(old, was, day) === timetableOn(now, is, day)) return [];
        return [{ day, before: was ? summarize(old, was, day) : null, after: is ? summarize(now, is, day) : null }];
      }),
    };
    return [change];
  });
}

/** A day's whole timetable as text, to tell whether anything in it changed. */
const timetableOn = (side: Side, route: Route | undefined, day: DepartureDay) =>
  route ? JSON.stringify(tripsOn(route, day).map((trip) => side.read(route, trip))) : "[]";

function stopMoved(old: Side, now: Side, route: Route): boolean {
  const served = new Set(route.patterns.flatMap((pattern) => pattern.stopIds));
  const places = new Map(old.plan.stops.map((stop) => [stop.id, stop]));
  return now.plan.stops.some((stop) => {
    const was = places.get(stop.id);
    return served.has(stop.id) && was !== undefined && (was.lng !== stop.lng || was.lat !== stop.lat);
  });
}

function tripMinutes(side: Side, route: Route): number | null {
  if (!route.trips) {
    const timetable = buildRouteTimetable(side.plan, route, side.legs.get(route.id));
    return timetable ? Math.round(timetable.tripSeconds / 60) : null;
  }
  const typical = median(
    route.trips.map((trip) => side.read(route, trip)).filter((calls) => calls.length > 1).map(tripSeconds)
  );
  return typical === null ? null : Math.round(typical / 60);
}

const tripSeconds = (calls: { arrivalSec: number; departureSec: number }[]) =>
  calls[calls.length - 1].arrivalSec - calls[0].departureSec;

function summarize(side: Side, route: Route, day: DepartureDay): LineDaySummary | null {
  const trips = tripsOn(route, day);
  if (trips.length === 0) return null;
  const runs = trips.map((trip) => side.read(route, trip)).filter((calls) => calls.length > 1);
  const seconds = runs.map(tripSeconds);
  const ends = Math.max(trips[0].departureSec, ...runs.map((calls) => calls[calls.length - 1].arrivalSec));
  const gaps = gapsOn(route, day);
  return {
    departures: trips.length,
    firstSec: trips[0].departureSec,
    lastSec: trips[trips.length - 1].departureSec,
    spanMin: Math.round((ends - trips[0].departureSec) / 60),
    longestGapMin: gaps.length ? Math.round(Math.max(...gaps) / 60) : null,
    serviceHours: Number((seconds.reduce((sum, s) => sum + s, 0) / 3600).toFixed(1)),
  };
}

// --- Stops ---

function stopChanges(old: Side, now: Side, touched: ReadonlySet<string>): StopChange[] {
  // Counted over every line, so a stop that loses one line but keeps another isn't called abandoned.
  const callsAt = (side: Side, day: DepartureDay) => {
    const calls = new Map<string, number>();
    for (const route of side.plan.routes) {
      for (const trip of tripsOn(route, day)) {
        for (const { stopId } of side.read(route, trip)) calls.set(stopId, (calls.get(stopId) ?? 0) + 1);
      }
    }
    return calls;
  };
  if (touched.size === 0) return [];
  const names = new Map([...old.plan.stops, ...now.plan.stops].map((stop) => [stop.id, stop.name]));
  return SERVICE_DAYS.flatMap((day) => {
    const before = callsAt(old, day);
    const after = callsAt(now, day);
    return [...names].flatMap(([stopId, name]) => {
      const change = { before: before.get(stopId) ?? 0, after: after.get(stopId) ?? 0 };
      return change.before === change.after ? [] : [{ stopId, name, day, ...change }];
    });
  });
}

// --- Vehicles ---

function vehicleChanges(old: Side, now: Side, lines: LineChange[], layoverSec: number): VehicleChange[] {
  const typeOf = (route: Route) => route.routeType ?? DEFAULT_ROUTE_TYPE;
  const daysOf = (type: RouteType) => {
    const changed = lines.filter((line) => typeOf((routeIn(now, line.routeId) ?? routeIn(old, line.routeId))!) === type);
    return SERVICE_DAYS.filter((day) => changed.some((line) => line.days.some((d) => d.day === day)));
  };
  const needed = (side: Side, routeType: RouteType, day: DepartureDay) => {
    const routes = side.plan.routes.filter((route) => typeOf(route) === routeType);
    const stops = new Map(side.plan.stops.map((stop) => [stop.id, stop]));
    const runs = routes.flatMap((route) =>
      tripsOn(route, day).flatMap((trip): Run[] => {
        const calls = side.read(route, trip);
        if (calls.length < 2) return [];
        const first = calls[0];
        const last = calls[calls.length - 1];
        return [
          {
            startStop: stops.get(first.stopId)!,
            startSec: first.departureSec,
            endStop: stops.get(last.stopId)!,
            endSec: last.arrivalSec,
          },
        ];
      })
    );
    if (routes.length === 0 || runs.length === 0) return 0;
    const metersPerSecond = (speedForRoute(side.plan, routes[0]) * 1000) / 3600;
    return fewestVehicles(runs, (a, b) => approxMetersBetween(a, b) / metersPerSecond, layoverSec);
  };
  return ROUTE_TYPES.flatMap((routeType) =>
    daysOf(routeType).map((day) => ({
      routeType,
      day,
      before: needed(old, routeType, day),
      after: needed(now, routeType, day),
    }))
  );
}

// --- Connections ---

/** The trip a split or copied trip came from: "12@saturday" is trip 12 on Saturdays. */
const originalId = (tripId: string) => tripId.replace(/@.*$/, "");

function connectionChanges(
  old: Side,
  now: Side,
  rule: ConnectionRule,
  touched: ReadonlySet<string>
): ConnectionChange[] {
  const key = (c: Connection) => `${c.day}|${c.fromRouteId}|${c.toRouteId}`;
  const before = new Map(findConnections(old.plan, rule, old.read, touched).map((c) => [key(c), c]));
  const after = new Map(findConnections(now.plan, rule, now.read, touched).map((c) => [key(c), c]));
  const name = (id: string) => (routeIn(now, id) ?? routeIn(old, id))!.name;

  return [...new Set([...before.keys(), ...after.keys()])].flatMap((id) => {
    const was = before.get(id);
    const is = after.get(id);
    const either = (was ?? is)!;
    const counted = either.arriving.length < either.leaving.length ? "from" : "to";
    const tripsIn = (c: Connection | undefined) => (counted === "from" ? c?.arriving : c?.leaving) ?? [];
    const trips = { before: tripsIn(was), after: tripsIn(is) };
    const pairs = pairUp(trips.before, trips.after);
    const describe = (side: Side, trip: ConnectingTrip, waitMin: BeforeAfter<number | null>): ChangedConnection => ({
      stop: side.plan.stops.find((stop) => stop.id === trip.stopId)?.name ?? trip.stopId,
      timeSec: trip.timeSec,
      waitMin,
    });
    const gained = pairs.flatMap(([a, b]) =>
      b?.made && !a?.made ? [describe(now, b, { before: a?.waitMin ?? null, after: b.waitMin })] : []
    );
    // With nothing left to wait for, where the change used to be made is the place that means something.
    const lost = pairs.flatMap(([a, b]) => {
      if (!a?.made || b?.made) return [];
      return b && b.waitMin !== null
        ? [describe(now, b, { before: a.waitMin, after: b.waitMin })]
        : [describe(old, a, { before: a.waitMin, after: null })];
    });
    if (gained.length === 0 && lost.length === 0) return [];
    const tally = (side: ConnectingTrip[]) => ({ made: side.filter((trip) => trip.made).length, of: side.length });
    return [
      {
        day: either.day,
        from: name(either.fromRouteId),
        to: name(either.toRouteId),
        counted,
        before: tally(trips.before),
        after: tally(trips.after),
        gained,
        lost,
      },
    ];
  });
}

/** Matches each trip with itself on the other side: by id, or by time where a timetable was written afresh. */
function pairUp(
  before: ConnectingTrip[],
  after: ConnectingTrip[]
): [ConnectingTrip | undefined, ConnectingTrip | undefined][] {
  const left = [...after];
  const take = (matches: (trip: ConnectingTrip) => boolean) => {
    const at = left.findIndex(matches);
    return at === -1 ? undefined : left.splice(at, 1)[0];
  };
  const pairs = before.map((trip): [ConnectingTrip, ConnectingTrip | undefined] => [
    trip,
    take((other) => originalId(other.tripId) === originalId(trip.tripId)) ??
      take((other) => other.timeSec === trip.timeSec && other.stopId === trip.stopId),
  ]);
  return [...pairs, ...left.map((trip): [undefined, ConnectingTrip] => [undefined, trip])];
}

// --- Limits ---

function unknowns(lines: LineChange[], unlisted: LineChange[]): string[] {
  if (lines.length === 0) return [];
  return [
    "How many people ride any of these trips. There are no rider counts in a plan, so a change that looks small here could matter most.",
    "Whether vehicles run to time. Connections are counted from the timetable.",
    "Whether it fits drivers' shifts, or what they're paid. Service hours leave out breaks, set-up and running empty, so the real figure is higher.",
    ...(unlisted.length
      ? [
          `What happens to connections, stops and vehicles on ${unlisted.map((line) => line.name).join(" and ")}. That needs its departures listed both before and after.`,
        ]
      : []),
  ];
}
