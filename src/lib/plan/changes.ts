import { nextRouteColor } from "../colors";
import { defaultHeadwayForRouteType, speedForRoute } from "../lineKinds";
import { primaryStopIds } from "../lines";
import { findRouteMergeCandidates } from "../presetMerge";
import { NO_REFINED_LEGS, routeDwellSeconds, type RefinedLegsByRoute } from "../refinedLegs";
import { approxMetersBetween } from "../stationClusters";
import { secondsToClock, tripDepartures } from "../timetable";
import type { DepartureDay, Route, RouteType, Stop, StopPattern, TransitMapData, Trip } from "../types";
import { arrivalsAt, DEFAULT_CONNECTION, type ConnectionRule } from "./connections";
import { clockSeconds, findLine, findStop, findStopOn, freshId, listed, refuse, Refusal } from "./refs";
import { retimeTrip, type TravelTime } from "./retime";
import { gapsOn, median, patternOf, SERVICE_DAYS, tripReader, tripsOn, typicalHeadwayMin } from "./trips";

export type NewStop = { name: string; lng: number; lat: number };

/** A departure as someone would read it off a timetable: one time per stop, or just the first. "HH:MM". */
export type NewTrip = { days?: DepartureDay[]; times: string[] };

export type NewLine = {
  name: string;
  routeType?: RouteType;
  routeColor?: string;
  headwayMin?: number;
  dwellSec?: number;
  /** In travel order. */
  stops: NewStop[];
  /** Its departures. Absent = it runs every `headwayMin`, with no set times. */
  trips?: NewTrip[];
};

/**
 * Which departures of a line a change is about. Times are "HH:MM" at the stop
 * `from`, which is the line's first stop unless given. Days are every day the
 * departure runs unless given.
 */
type Departures = { from?: string; days?: DepartureDay[] };

/**
 * One change to a plan. Lines and stops are named by their name or id. Each is
 * something a planner would propose as one item, so a list of them reads as the
 * proposal itself.
 */
export type PlanChange =
  // --- Stops ---
  | { change: "add_stop"; line: string; stop: NewStop; after?: string; before?: string }
  | { change: "remove_stop"; line: string; stop: string }
  | { change: "move_stop"; stop: string; to: { lng: number; lat: number }; name?: string }
  // --- Lines ---
  | { change: "add_line"; line: NewLine }
  | { change: "remove_line"; line: string }
  | { change: "reroute_line"; line: string; stops: (string | NewStop)[] }
  | { change: "extend_line"; line: string; from: string; stops: (string | NewStop)[] }
  | { change: "shorten_line"; line: string; from: string; to: string }
  // --- Times ---
  | ({ change: "move_departure"; line: string; departure: string; to: string } & Departures)
  | ({ change: "shift_departures"; line: string; minutes: number; start?: string; end?: string } & Departures)
  | ({ change: "add_departure"; line: string; departure: string } & Departures)
  | ({ change: "remove_departure"; line: string; departure: string } & Departures)
  | ({ change: "set_frequency"; line: string; minutes: number; start?: string; end?: string } & Departures)
  | ({ change: "set_hours"; line: string; first?: string; last?: string } & Departures)
  | { change: "set_days"; line: string; days: DepartureDay[]; like?: DepartureDay }
  // --- Trains ---
  | ({
      change: "hold_for_connection";
      line: string;
      departure: string;
      /** Where it waits. */
      stop: string;
      /** The line it waits for. */
      meet: string;
      /** The longest acceptable wait, in minutes. */
      limit?: number;
    } & Departures);

export type ApplyOptions = {
  /** Running times of lines without their own trip times, from `refineMap`. */
  legs?: RefinedLegsByRoute;
  /**
   * Moving seconds between two stops, for estimating a new stretch of a
   * timetabled line. Undefined falls back to a straight line at the line's
   * average speed.
   */
  travelSeconds?: (from: Stop, to: Stop, route: Route) => number | undefined;
  /** What counts as making a connection. */
  connection?: Partial<ConnectionRule>;
};

export type AppliedChanges =
  /** The changed plan, and what each change did, in words, in order. */
  | { ok: true; plan: TransitMapData; done: string[] }
  /** Nothing was changed. `index` is the change that couldn't be made. */
  | { ok: false; index: number; reason: string };

type Context = {
  original: TransitMapData;
  legs: RefinedLegsByRoute;
  travelSeconds: NonNullable<ApplyOptions["travelSeconds"]>;
  connection: ConnectionRule;
};

type Step = { plan: TransitMapData; said: string };

/**
 * Applies changes in order, or none of them: a list is one proposal, and half
 * of it could be worse than nothing. The plan passed in is left as it was.
 */
export function applyPlanChanges(
  plan: TransitMapData,
  changes: PlanChange[],
  options: ApplyOptions = {}
): AppliedChanges {
  const context: Context = {
    original: plan,
    legs: options.legs ?? NO_REFINED_LEGS,
    travelSeconds: options.travelSeconds ?? (() => undefined),
    connection: { ...DEFAULT_CONNECTION, ...options.connection },
  };
  let current = plan;
  const done: string[] = [];
  for (const [index, change] of changes.entries()) {
    try {
      const step = applyOne(current, change, context);
      current = step.plan;
      done.push(step.said);
    } catch (cause) {
      if (cause instanceof Refusal) return { ok: false, index, reason: cause.message };
      throw cause;
    }
  }
  return { ok: true, plan: current, done };
}

function applyOne(plan: TransitMapData, change: PlanChange, context: Context): Step {
  switch (change.change) {
    case "add_stop":
      return addStop(plan, change, context);
    case "remove_stop":
      return removeStop(plan, change, context);
    case "move_stop":
      return moveStop(plan, change, context);
    case "add_line":
      return addLineStep(plan, change.line);
    case "remove_line":
      return removeLine(plan, change.line);
    case "reroute_line":
      return rerouteLine(plan, change, context);
    case "extend_line":
      return extendLine(plan, change, context);
    case "shorten_line":
      return shortenLine(plan, change, context);
    case "move_departure":
      return moveDeparture(plan, change, context);
    case "shift_departures":
      return shiftDepartures(plan, change, context);
    case "add_departure":
      return addDeparture(plan, change, context);
    case "remove_departure":
      return removeDeparture(plan, change, context);
    case "set_frequency":
      return setFrequency(plan, change, context);
    case "set_hours":
      return setHours(plan, change, context);
    case "set_days":
      return setDays(plan, change);
    case "hold_for_connection":
      return holdForConnection(plan, change, context);
  }
}

// --- Shared pieces ---

const minutesOf = (seconds: number) => Math.round(seconds / 60);
const clockMinute = (seconds: number) => Math.floor(seconds / 60);
const count = (n: number, thing: string) => `${n} ${thing}${n === 1 ? "" : "s"}`;
const DAY_NAMES: Record<DepartureDay, string> = { weekday: "weekdays", saturday: "Saturdays", sunday: "Sundays" };
const onDays = (days: DepartureDay[]) =>
  SERVICE_DAYS.filter((day) => days.includes(day)).map((day) => DAY_NAMES[day]).join(" and ");

function replaceRoute(plan: TransitMapData, route: Route): TransitMapData {
  return { ...plan, routes: plan.routes.map((other) => (other.id === route.id ? route : other)) };
}

/** A line with new departures: in order, and with its usual gap kept in step. */
function withTrips(route: Route, trips: Trip[]): Route {
  const next = { ...route, trips: [...trips].sort((a, b) => a.departureSec - b.departureSec) };
  return { ...next, headwayMin: typicalHeadwayMin(next) ?? route.headwayMin };
}

/** Drops stops no line serves any more, except ones no line served before either. */
function withoutOrphans(plan: TransitMapData, candidates: string[]): TransitMapData {
  const served = new Set(plan.routes.flatMap((route) => route.patterns.flatMap((pattern) => pattern.stopIds)));
  const gone = new Set(candidates.filter((id) => !served.has(id)));
  return gone.size ? { ...plan, stops: plan.stops.filter((stop) => !gone.has(stop.id)) } : plan;
}

/** Puts new stops in the plan, reusing one that's already there when it's the same place. */
function placeStops(plan: TransitMapData, stops: NewStop[]): { plan: TransitMapData; ids: string[] } {
  const all = [...plan.stops];
  const taken = new Set(all.map((stop) => stop.id));
  const used = new Set<string>();
  const near = new Map(
    findRouteMergeCandidates(all, stops).map(({ stopIndex, existingStop }) => [stopIndex, existingStop.id])
  );
  const ids = stops.map((stop, i) => {
    const existing = near.get(i);
    // A route's drawn line can't visit one stop twice, so a loop's second visit is a new one.
    if (existing && !used.has(existing)) {
      used.add(existing);
      return existing;
    }
    const id = freshId("s", taken, all.length + 1);
    taken.add(id);
    all.push({ id, name: stop.name, lng: Number(stop.lng.toFixed(5)), lat: Number(stop.lat.toFixed(5)) });
    return id;
  });
  return { plan: { ...plan, stops: all }, ids };
}

/** Stops given as names of ones in the plan, or as new places. */
function resolveStops(plan: TransitMapData, refs: (string | NewStop)[]): { plan: TransitMapData; ids: string[] } {
  let current = plan;
  const ids = refs.map((ref) => {
    if (typeof ref === "string") return findStop(current, ref).id;
    const placed = placeStops(current, [ref]);
    current = placed.plan;
    return placed.ids[0];
  });
  const repeated = ids.find((id, i) => ids.indexOf(id) !== i);
  if (repeated) {
    refuse(`${nameOf(current, repeated)} is in the list twice. A line can stop at each place once.`);
  }
  return { plan: current, ids };
}

const nameOf = (plan: TransitMapData, id: string) => plan.stops.find((stop) => stop.id === id)?.name ?? id;

function travelFor(plan: TransitMapData, route: Route, context: Context): TravelTime {
  const metersPerSecond = (speedForRoute(plan, route) * 1000) / 3600;
  return (from, to) =>
    context.travelSeconds(from, to, route) ??
    (metersPerSecond > 0 ? approxMetersBetween(from, to) / metersPerSecond : 0);
}

const stopsOf = (plan: TransitMapData, ids: string[]): Stop[] => {
  const byId = new Map(plan.stops.map((stop) => [stop.id, stop]));
  return ids.flatMap((id) => byId.get(id) ?? []);
};

/**
 * Changes a line's stop sequences and re-times the departures that ran them.
 * `edit` returns a pattern's new stops, or null to leave that pattern alone.
 * `before` and `after` differ in their stops too when one has moved.
 */
function editPatterns(
  before: TransitMapData,
  after: TransitMapData,
  route: Route,
  context: Context,
  edit: (stopIds: string[]) => string[] | null
): { route: Route; edited: Set<string>; delays: number[] } {
  const travel = travelFor(after, route, context);
  const edited = new Map<string, StopPattern>();
  const patterns = route.patterns.map((pattern) => {
    const stopIds = edit(pattern.stopIds);
    if (!stopIds) return pattern;
    const next = { ...pattern, stopIds };
    edited.set(pattern.id, pattern);
    return next;
  });
  const delays: number[] = [];
  const trips = route.trips?.map((trip) => {
    const old = edited.get(trip.patternId);
    if (!old) return trip;
    const next = retimeTrip(
      trip,
      stopsOf(before, old.stopIds),
      stopsOf(after, patterns.find((pattern) => pattern.id === old.id)!.stopIds),
      travel,
      routeDwellSeconds(route)
    );
    if (next.stopTimes && trip.stopTimes) {
      delays.push(next.stopTimes[next.stopTimes.length - 1].arrivalSec - trip.stopTimes[trip.stopTimes.length - 1].arrivalSec);
    }
    return next;
  });
  const changed = { ...route, patterns };
  return { route: trips ? withTrips(changed, trips) : changed, edited: new Set(edited.keys()), delays };
}

/** "about 4 min longer", for the trips whose timetable a change to the stops altered. */
function longer(delays: number[]): string {
  const typical = minutesOf(median(delays) ?? 0);
  if (typical === 0) return "";
  return ` Those trips take about ${count(Math.abs(typical), "minute")} ${typical > 0 ? "longer" : "less"}, by estimate.`;
}

/** "on 12 of 14 departures", or nothing when the change reached them all. */
function reach(route: Route, edited: Set<string>): string {
  const total = route.trips?.length ?? 0;
  const reached = route.trips?.filter((trip) => edited.has(trip.patternId)).length ?? 0;
  return reached < total ? ` on ${reached} of ${total} departures; the rest don't run that stretch` : "";
}

// --- Stops ---

function addStop(plan: TransitMapData, change: Extract<PlanChange, { change: "add_stop" }>, context: Context): Step {
  const line = findLine(plan, change.line);
  if ((change.after === undefined) === (change.before === undefined)) {
    refuse("Say where the new stop goes: after one stop, or before one.");
  }
  const anchor = findStopOn(plan, line, (change.after ?? change.before)!);
  const placed = placeStops(plan, [change.stop]);
  const [id] = placed.ids;
  const step = change.after !== undefined ? 1 : -1;
  const home = line.patterns.find((pattern) => pattern.stopIds.includes(anchor.id))!.stopIds;
  const neighbor: string | undefined = home[home.indexOf(anchor.id) + step];

  const { route, edited, delays } = editPatterns(plan, placed.plan, line, context, (ids) => {
    if (ids.includes(id)) return null;
    if (neighbor === undefined) {
      // Past the end of the line, in whichever direction a pattern runs it.
      const atEnd = ids[step === 1 ? ids.length - 1 : 0] === anchor.id;
      const atStart = ids[step === 1 ? 0 : ids.length - 1] === anchor.id;
      if (atEnd) return step === 1 ? [...ids, id] : [id, ...ids];
      return atStart ? (step === 1 ? [id, ...ids] : [...ids, id]) : null;
    }
    const at = ids.findIndex(
      (stop, i) =>
        (stop === anchor.id && ids[i + 1] === neighbor) || (stop === neighbor && ids[i + 1] === anchor.id)
    );
    return at === -1 ? null : [...ids.slice(0, at + 1), id, ...ids.slice(at + 1)];
  });
  if (edited.size === 0) refuse(`${line.name} already stops at ${nameOf(placed.plan, id)}, within 100 m of there.`);
  const where = neighbor === undefined ? `beyond ${anchor.name}` : `between ${(step === 1 ? [anchor.id, neighbor] : [neighbor, anchor.id]).map((stop) => nameOf(plan, stop)).join(" and ")}`;
  return {
    plan: replaceRoute(placed.plan, route),
    said: `${line.name} now stops at ${nameOf(placed.plan, id)}, ${where}${reach(line, edited)}.${longer(delays)}`,
  };
}

function removeStop(plan: TransitMapData, change: Extract<PlanChange, { change: "remove_stop" }>, context: Context): Step {
  const line = findLine(plan, change.line);
  const stop = findStopOn(plan, line, change.stop);
  if (line.patterns.some((pattern) => pattern.stopIds.includes(stop.id) && new Set(pattern.stopIds).size <= 2)) {
    refuse(`Without ${stop.name}, ${line.name} would have trips with only one stop. Remove the line instead.`);
  }
  const { route, edited, delays } = editPatterns(plan, plan, line, context, (ids) =>
    ids.includes(stop.id) ? ids.filter((id) => id !== stop.id) : null
  );
  return {
    plan: withoutOrphans(replaceRoute(plan, route), [stop.id]),
    said: `${line.name} no longer stops at ${stop.name}${reach(line, edited)}.${longer(delays)}`,
  };
}

function moveStop(plan: TransitMapData, change: Extract<PlanChange, { change: "move_stop" }>, context: Context): Step {
  const stop = findStop(plan, change.stop);
  const moved = {
    ...stop,
    name: change.name ?? stop.name,
    lng: Number(change.to.lng.toFixed(5)),
    lat: Number(change.to.lat.toFixed(5)),
  };
  const meters = approxMetersBetween(stop, moved);
  const next = { ...plan, stops: plan.stops.map((other) => (other.id === stop.id ? moved : other)) };
  const delays: number[] = [];
  const routes = plan.routes.map((line) => {
    if (!line.patterns.some((pattern) => pattern.stopIds.includes(stop.id))) return line;
    const edit = editPatterns(plan, next, line, context, (ids) => (ids.includes(stop.id) ? ids : null));
    delays.push(...edit.delays);
    return edit.route;
  });
  const serving = plan.routes.filter((line) => line.patterns.some((p) => p.stopIds.includes(stop.id)));
  const renamed = moved.name === stop.name ? "" : ` and is now called ${moved.name}`;
  return {
    plan: { ...next, routes },
    said: `${stop.name} moves ${Math.round(meters / 10) * 10} m${renamed}, for ${listed(serving.map((line) => line.name))}.${longer(delays)}`,
  };
}

// --- Lines ---

/** Adds a line to a plan, meeting the lines it shares a stop with. Throws a `Refusal` if it can't be drawn. */
export function addLine(plan: TransitMapData, line: NewLine): { plan: TransitMapData; route: Route } {
  if (line.stops.length < 2) refuse(`${line.name} needs at least two stops.`);
  const placed = placeStops(plan, line.stops);
  const taken = new Set(plan.routes.map((route) => route.id));
  const id = freshId("r", taken, plan.routes.length + 1);
  const pattern: StopPattern = { id: id.replace(/^r/, "p"), stopIds: placed.ids };
  const routeType = line.routeType ?? "bus";
  const base: Route = {
    id,
    name: line.name,
    routeColor: line.routeColor ?? nextRouteColor(plan.routes.length),
    routeType,
    headwayMin: line.headwayMin ?? defaultHeadwayForRouteType(routeType),
    ...(line.dwellSec !== undefined ? { dwellSec: line.dwellSec } : {}),
    patterns: [pattern],
  };
  const route = line.trips
    ? withTrips(base, line.trips.map((trip, i) => readTrip(line, trip, pattern, `${id}t${i + 1}`)))
    : base;
  return { plan: { ...placed.plan, routes: [...plan.routes, route] }, route };
}

function readTrip(line: NewLine, trip: NewTrip, pattern: StopPattern, id: string): Trip {
  const times = trip.times.map(clockSeconds);
  const base = { id, patternId: pattern.id, days: trip.days ?? SERVICE_DAYS, departureSec: times[0] };
  if (times.length === 1) return base;
  if (times.length !== pattern.stopIds.length) {
    refuse(
      `${line.name}'s ${trip.times[0]} trip has ${times.length} times for ${pattern.stopIds.length} stops. Give one for every stop, or only the first.`
    );
  }
  if (times.some((time, i) => i > 0 && time < times[i - 1])) {
    refuse(`${line.name}'s ${trip.times[0]} trip goes back in time. Write times after midnight as 24:00 and later.`);
  }
  return {
    ...base,
    stopTimes: times.map((time, i) => ({
      stopId: pattern.stopIds[i],
      arrivalSec: time - times[0],
      departureSec: time - times[0],
    })),
  };
}

function addLineStep(plan: TransitMapData, line: NewLine): Step {
  if (plan.routes.some((route) => route.name.trim().toLowerCase() === line.name.trim().toLowerCase())) {
    refuse(`There's already a line called ${line.name}.`);
  }
  const added = addLine(plan, line);
  const departures = added.route.trips
    ? count(added.route.trips.length, "departure")
    : `a trip every ${count(added.route.headwayMin ?? 0, "minute")}`;
  return { plan: added.plan, said: `New line ${line.name}, with ${count(line.stops.length, "stop")} and ${departures}.` };
}

function removeLine(plan: TransitMapData, ref: string): Step {
  const line = findLine(plan, ref);
  const without = { ...plan, routes: plan.routes.filter((route) => route.id !== line.id) };
  return {
    plan: withoutOrphans(without, line.patterns.flatMap((pattern) => pattern.stopIds)),
    said: `${line.name} is gone.`,
  };
}

function rerouteLine(plan: TransitMapData, change: Extract<PlanChange, { change: "reroute_line" }>, context: Context): Step {
  const line = findLine(plan, change.line);
  if (change.stops.length < 2) refuse(`${line.name} needs at least two stops.`);
  const resolved = resolveStops(plan, change.stops);
  const old = primaryStopIds(line);
  const backward = [...old].reverse().join(">");
  const { route, edited, delays } = editPatterns(plan, resolved.plan, line, context, (ids) => {
    const key = ids.join(">");
    if (key === old.join(">")) return resolved.ids;
    return key === backward ? [...resolved.ids].reverse() : null;
  });
  return {
    plan: withoutOrphans(replaceRoute(resolved.plan, route), old),
    said: `${line.name} now runs ${resolved.ids.map((id) => nameOf(resolved.plan, id)).join(" – ")}${reach(line, edited)}.${longer(delays)}`,
  };
}

function extendLine(plan: TransitMapData, change: Extract<PlanChange, { change: "extend_line" }>, context: Context): Step {
  const line = findLine(plan, change.line);
  const end = findStopOn(plan, line, change.from);
  if (change.stops.length === 0) refuse("Say which stops the line is extended to, in order going outward.");
  const resolved = resolveStops(plan, change.stops);
  const { route, edited, delays } = editPatterns(plan, resolved.plan, line, context, (ids) => {
    const isLast = ids[ids.length - 1] === end.id;
    if (!isLast && ids[0] !== end.id) return null;
    const again = resolved.ids.find((id) => ids.includes(id));
    if (again) refuse(`${line.name} already stops at ${nameOf(resolved.plan, again)}.`);
    return isLast ? [...ids, ...resolved.ids] : [...[...resolved.ids].reverse(), ...ids];
  });
  if (edited.size === 0) refuse(`No ${line.name} trip starts or ends at ${end.name}, so it can't be extended from there.`);
  const names = resolved.ids.map((id) => nameOf(resolved.plan, id));
  return {
    plan: replaceRoute(resolved.plan, route),
    said: `${line.name} runs past ${end.name} to ${listed(names)}${reach(line, edited)}.${longer(delays)}`,
  };
}

function shortenLine(plan: TransitMapData, change: Extract<PlanChange, { change: "shorten_line" }>, context: Context): Step {
  const line = findLine(plan, change.line);
  const end = findStopOn(plan, line, change.from);
  const to = findStopOn(plan, line, change.to);
  const cut = new Set<string>();
  const { route, edited, delays } = editPatterns(plan, plan, line, context, (ids) => {
    const at = ids.indexOf(to.id);
    if (at === -1 || (ids[ids.length - 1] !== end.id && ids[0] !== end.id)) return null;
    const kept = ids[ids.length - 1] === end.id ? ids.slice(0, at + 1) : ids.slice(at);
    if (kept.length < 2) refuse(`Cut back to ${to.name}, ${line.name} would have only one stop. Remove the line instead.`);
    for (const id of ids) if (!kept.includes(id)) cut.add(id);
    return kept;
  });
  if (cut.size === 0) refuse(`No ${line.name} trip runs from ${to.name} out to an end at ${end.name}, so there's nothing to cut.`);
  const names = [...cut].map((id) => nameOf(plan, id));
  return {
    plan: withoutOrphans(replaceRoute(plan, route), [...cut]),
    said: `${line.name} now ends at ${to.name}, and no longer runs to ${listed(names)}${reach(line, edited)}.${longer(delays)}`,
  };
}

// --- Times ---

/** A line's departures, or a refusal saying how to get some. */
function tripsOf(line: Route): Trip[] {
  return (
    line.trips ??
    refuse(
      `${line.name} runs every ${count(line.headwayMin ?? 0, "minute")} with no listed departures, so there isn't a single one to change. Use set_hours to list them first, or set_frequency to change how often it runs.`
    )
  );
}

/** Reads a plan's clock times. Lookups made for the original plan only fit lines whose stops haven't changed. */
function readerFor(plan: TransitMapData, context: Context) {
  const same = plan.routes.filter((route) => {
    const old = context.original.routes.find((other) => other.id === route.id);
    return old && primaryStopIds(old).join(">") === primaryStopIds(route).join(">");
  });
  return tripReader(plan, new Map(same.flatMap((route) => {
    const legs = context.legs.get(route.id);
    return legs ? [[route.id, legs] as const] : [];
  })));
}

type Timed = { trip: Trip; at: number };

/** Every trip that calls at `from` (its own first stop, by default), with its time there. */
function timedTrips(plan: TransitMapData, line: Route, from: string | undefined, context: Context): Timed[] {
  const trips = tripsOf(line);
  if (from === undefined) return trips.map((trip) => ({ trip, at: trip.departureSec }));
  const stop = findStopOn(plan, line, from);
  const read = readerFor(plan, context);
  return trips.flatMap((trip) => {
    const call = read(line, trip).find((c) => c.stopId === stop.id);
    return call ? [{ trip, at: call.departureSec }] : [];
  });
}

const overlap = (trip: Trip, days: DepartureDay[] | undefined) =>
  days ? trip.days.filter((day) => days.includes(day)) : trip.days;

/** The departure someone means by a time: one trip, or one a day where days have their own. */
function findDeparture(
  plan: TransitMapData,
  line: Route,
  change: { departure: string } & Departures,
  context: Context
): Timed[] {
  const wanted = clockSeconds(change.departure);
  const running = timedTrips(plan, line, change.from, context).filter(({ trip }) => overlap(trip, change.days).length > 0);
  const found = running.filter(({ at }) => clockMinute(at) === clockMinute(wanted));
  const place = change.from ? ` from ${findStopOn(plan, line, change.from).name}` : "";
  const when = change.days ? ` on ${onDays(change.days)}` : "";
  if (found.length === 0) {
    const times = [...new Set(running.map(({ at }) => at))].sort((a, b) => a - b).map(secondsToClock);
    refuse(
      times.length
        ? `${line.name} has no ${change.departure} departure${place}${when}. It leaves at ${listed(times, 40)}.`
        : `${line.name} doesn't run${place}${when}.`
    );
  }
  for (const day of SERVICE_DAYS) {
    const clash = found.filter(({ trip }) => overlap(trip, change.days).includes(day));
    if (clash.length > 1) {
      const starts = new Set(clash.map(({ trip }) => patternOf(line, trip)?.stopIds[0] ?? ""));
      refuse(
        `${line.name} has ${clash.length} departures at ${change.departure}${place} on ${DAY_NAMES[day]}. ` +
          (starts.size > 1
            ? `Say which stop they leave from: ${listed([...starts].map((id) => nameOf(plan, id)))}.`
            : "Give each its own time first, or change them all with shift_departures.")
      );
    }
  }
  return found;
}

/** Changes some trips on some days. A trip that also runs on other days keeps running there as it was. */
function editTrips(line: Route, chosen: Set<string>, days: DepartureDay[] | undefined, edit: (trip: Trip) => Trip | null): Route {
  const trips = tripsOf(line).flatMap((trip) => {
    const hit = overlap(trip, days);
    if (!chosen.has(trip.id) || hit.length === 0) return [trip];
    const rest = trip.days.filter((day) => !hit.includes(day));
    const id = rest.length ? `${trip.id}@${hit.join("+")}` : trip.id;
    const next = edit({ ...trip, id, days: hit });
    return [...(rest.length ? [{ ...trip, days: rest }] : []), ...(next ? [next] : [])];
  });
  return withTrips(line, trips);
}

/** Refuses a change that would have a line leave one place twice at once. */
function refuseTwice(plan: TransitMapData, line: Route): Route {
  for (const day of SERVICE_DAYS) {
    const seen = new Set<string>();
    for (const trip of tripsOn(line, day)) {
      const key = `${trip.patternId}@${clockMinute(trip.departureSec)}`;
      if (seen.has(key)) {
        const start = patternOf(line, trip)?.stopIds[0] ?? "";
        refuse(
          `${line.name} would leave ${nameOf(plan, start)} twice at ${secondsToClock(trip.departureSec)} on ${DAY_NAMES[day]}.`
        );
      }
      seen.add(key);
    }
  }
  return line;
}

function shifted(trip: Trip, seconds: number): Trip {
  const departureSec = trip.departureSec + seconds;
  if (departureSec < 0) refuse(`That would have the ${secondsToClock(trip.departureSec)} leave the day before.`);
  return { ...trip, departureSec };
}

const earlierLater = (seconds: number) =>
  `${count(Math.abs(minutesOf(seconds)), "minute")} ${seconds < 0 ? "earlier" : "later"}`;

function moveDeparture(plan: TransitMapData, change: Extract<PlanChange, { change: "move_departure" }>, context: Context): Step {
  const line = findLine(plan, change.line);
  const found = findDeparture(plan, line, change, context);
  const by = clockSeconds(change.to) - clockSeconds(change.departure);
  if (by === 0) refuse(`The ${change.departure} already leaves at ${change.to}.`);
  const route = editTrips(line, new Set(found.map(({ trip }) => trip.id)), change.days, (trip) => shifted(trip, by));
  const place = change.from ? ` from ${findStopOn(plan, line, change.from).name}` : "";
  const days = SERVICE_DAYS.filter((day) => found.some(({ trip }) => overlap(trip, change.days).includes(day)));
  return {
    plan: replaceRoute(plan, refuseTwice(plan, route)),
    said: `${line.name}'s ${change.departure}${place} leaves at ${change.to} instead, ${earlierLater(by)}, on ${onDays(days)}.`,
  };
}

/** Trips on the chosen days whose time falls in a window, both ends included. */
function inWindow(trips: Timed[], change: { start?: string; end?: string; days?: DepartureDay[] }): Timed[] {
  const start = change.start === undefined ? 0 : clockSeconds(change.start);
  const end = change.end === undefined ? Number.POSITIVE_INFINITY : clockSeconds(change.end);
  if (end < start) refuse(`The window ends (${change.end}) before it starts (${change.start}).`);
  return trips.filter(({ trip, at }) => at >= start && at <= end && overlap(trip, change.days).length > 0);
}

function shiftDepartures(plan: TransitMapData, change: Extract<PlanChange, { change: "shift_departures" }>, context: Context): Step {
  const line = findLine(plan, change.line);
  if (minutesOf(change.minutes * 60) === 0) refuse("Shift by at least a minute, earlier (negative) or later.");
  const chosen = inWindow(timedTrips(plan, line, change.from, context), change);
  if (chosen.length === 0) refuse(`${line.name} has no departures then.`);
  const by = change.minutes * 60;
  const route = editTrips(line, new Set(chosen.map(({ trip }) => trip.id)), change.days, (trip) => shifted(trip, by));
  return {
    plan: replaceRoute(plan, refuseTwice(plan, route)),
    said: `${count(chosen.length, `${line.name} departure`)} ${chosen.length === 1 ? "leaves" : "leave"} ${earlierLater(by)}.`,
  };
}

/** Trips to copy times from: those leaving `from`, or the only place the line starts. */
function templates(plan: TransitMapData, line: Route, from: string | undefined): Trip[] {
  const trips = tripsOf(line);
  const startOf = (trip: Trip) => patternOf(line, trip)?.stopIds[0] ?? "";
  if (from !== undefined) {
    const stop = findStopOn(plan, line, from);
    const starting = trips.filter((trip) => startOf(trip) === stop.id);
    return starting.length ? starting : refuse(`No ${line.name} trip starts at ${stop.name}, so there's none to copy.`);
  }
  const starts = [...new Set(trips.map(startOf))];
  if (starts.length > 1) {
    refuse(`${line.name} starts from more than one stop. Say which with from: ${listed(starts.map((id) => nameOf(plan, id)))}.`);
  }
  // A line whose departures are all gone can still be given new ones.
  return trips.length ? trips : [{ id: "", patternId: line.patterns[0].id, days: SERVICE_DAYS, departureSec: 0 }];
}

/** A copy of whichever trip leaves nearest that time, preferring one on the same days. */
function copyNearest(from: Trip[], id: string, departureSec: number, days: DepartureDay[]): Trip {
  const sameDays = from.filter((trip) => days.every((day) => trip.days.includes(day)));
  const pool = sameDays.length ? sameDays : from;
  const nearest = pool.reduce((best, trip) =>
    Math.abs(trip.departureSec - departureSec) < Math.abs(best.departureSec - departureSec) ? trip : best
  );
  return { ...nearest, id, days, departureSec };
}

function newTripIds(line: Route): () => string {
  const taken = new Set((line.trips ?? []).map((trip) => trip.id));
  return () => {
    const id = freshId("new", taken);
    taken.add(id);
    return id;
  };
}

const daysRun = (line: Route) => SERVICE_DAYS.filter((day) => tripsOn(line, day).length > 0);

function addDeparture(plan: TransitMapData, change: Extract<PlanChange, { change: "add_departure" }>, _context: Context): Step {
  const line = findLine(plan, change.line);
  const from = templates(plan, line, change.from);
  const days = change.days ?? (daysRun(line).length ? daysRun(line) : SERVICE_DAYS);
  const trip = copyNearest(from, newTripIds(line)(), clockSeconds(change.departure), days);
  const start = patternOf(line, trip)?.stopIds[0] ?? "";
  return {
    plan: replaceRoute(plan, refuseTwice(plan, withTrips(line, [...tripsOf(line), trip]))),
    said: `${line.name} has a new ${change.departure} from ${nameOf(plan, start)} on ${onDays(days)}.`,
  };
}

function removeDeparture(plan: TransitMapData, change: Extract<PlanChange, { change: "remove_departure" }>, context: Context): Step {
  const line = findLine(plan, change.line);
  const found = findDeparture(plan, line, change, context);
  const days = SERVICE_DAYS.filter((day) => found.some(({ trip }) => overlap(trip, change.days).includes(day)));
  const route = editTrips(line, new Set(found.map(({ trip }) => trip.id)), change.days, () => null);
  const last = days.filter((day) => tripsOn(route, day).length === 0);
  return {
    plan: replaceRoute(plan, route),
    said:
      `${line.name}'s ${change.departure} no longer runs on ${onDays(days)}.` +
      (last.length ? ` That was its last departure on ${onDays(last)}.` : ""),
  };
}

/** Departures for a line that only said how often it runs, so its hours can be changed. */
function listDepartures(line: Route, first: number, last: number, days: DepartureDay[]): Route {
  const next = newTripIds(line);
  const trips = tripDepartures(first, (line.headwayMin ?? 0) * 60, last).map(
    (departureSec): Trip => ({ id: next(), patternId: line.patterns[0].id, days, departureSec })
  );
  return withTrips(line, trips);
}

function setFrequency(plan: TransitMapData, change: Extract<PlanChange, { change: "set_frequency" }>, _context: Context): Step {
  const line = findLine(plan, change.line);
  if (!(change.minutes >= 1)) refuse("A line can run every minute at most.");
  const every = `every ${count(change.minutes, "minute")}`;
  if (!line.trips) {
    if (change.start === undefined && change.end === undefined && !change.days) {
      if (line.headwayMin === change.minutes) refuse(`${line.name} already runs ${every}.`);
      return { plan: replaceRoute(plan, { ...line, headwayMin: change.minutes }), said: `${line.name} runs ${every}.` };
    }
    if (change.start === undefined || change.end === undefined) {
      refuse(`${line.name} has no listed departures. Give both a start and an end to list them.`);
    }
    const days = change.days ?? SERVICE_DAYS;
    const route = listDepartures({ ...line, headwayMin: change.minutes }, clockSeconds(change.start), clockSeconds(change.end), days);
    return {
      plan: replaceRoute(plan, route),
      said: `${line.name} runs ${every} from ${change.start} to ${change.end} on ${onDays(days)}.`,
    };
  }

  const days = change.days ?? daysRun(line);
  const step = change.minutes * 60;
  const next = newTripIds(line);
  const startOf = (trip: Trip) => patternOf(line, trip)?.stopIds[0] ?? "";
  const starts = change.from
    ? [findStopOn(plan, line, change.from).id]
    : [...new Set(line.trips.map(startOf))];
  let route = line;
  const added: Trip[] = [];
  for (const start of starts) {
    for (const day of days) {
      const running = tripsOn(line, day).filter((trip) => startOf(trip) === start);
      if (running.length === 0) continue;
      const replaced = inWindow(running.map((trip) => ({ trip, at: trip.departureSec })), { ...change, days: [day] });
      const first = change.start === undefined ? running[0].departureSec : clockSeconds(change.start);
      const last = change.end === undefined ? running[running.length - 1].departureSec : clockSeconds(change.end);
      route = editTrips(route, new Set(replaced.flatMap(({ trip }) => [trip.id, ...splitsOf(route, trip.id)])), [day], () => null);
      added.push(...tripDepartures(first, step, last).map((at) => copyNearest(running, next(), at, [day])));
    }
  }
  if (added.length === 0) refuse(`${line.name} doesn't run then, so there's nothing to space out.`);
  const window = change.start || change.end ? ` from ${change.start ?? "its first trip"} to ${change.end ?? "its last"}` : "";
  return {
    plan: replaceRoute(plan, refuseTwice(plan, withTrips(route, [...tripsOf(route), ...added]))),
    said: `${line.name} runs ${every}${window} on ${onDays(days)}: ${count(added.length, "departure")} in place of ${removedCount(line, route)}.`,
  };
}

const splitsOf = (route: Route, id: string) =>
  tripsOf(route).filter((trip) => trip.id.startsWith(`${id}@`)).map((trip) => trip.id);

/** Departures counted once per kind of day, as a timetable prints them. */
const dailyTrips = (route: Route) => tripsOf(route).reduce((sum, trip) => sum + trip.days.length, 0);
const removedCount = (before: Route, after: Route) => dailyTrips(before) - dailyTrips(after);

function setHours(plan: TransitMapData, change: Extract<PlanChange, { change: "set_hours" }>, _context: Context): Step {
  const line = findLine(plan, change.line);
  if (change.first === undefined && change.last === undefined) refuse("Give a new first departure, a new last one, or both.");
  const first = change.first === undefined ? null : clockSeconds(change.first);
  const last = change.last === undefined ? null : clockSeconds(change.last);
  if (first !== null && last !== null && last < first) refuse("The last departure comes before the first.");
  if (!line.trips) {
    if (first === null || last === null) {
      return refuse(`${line.name} has no listed departures. Give both a first and a last to list them.`);
    }
    const days = change.days ?? SERVICE_DAYS;
    const route = listDepartures(line, first, last, days);
    return {
      plan: replaceRoute(plan, route),
      said: `${line.name} runs from ${change.first} to ${change.last}, every ${count(line.headwayMin ?? 0, "minute")}, on ${onDays(days)}.`,
    };
  }

  const from = templates(plan, line, change.from);
  const start = patternOf(line, from[0])?.stopIds[0] ?? "";
  const days = (change.days ?? daysRun(line)).filter((day) => from.some((trip) => trip.days.includes(day)));
  if (days.length === 0) refuse(`${line.name} doesn't run then. Use set_days to add a day.`);
  const next = newTripIds(line);
  let route = line;
  const added: Trip[] = [];
  for (const day of days) {
    const running = tripsOn(line, day).filter((trip) => patternOf(line, trip)?.stopIds[0] === start);
    const gap = Math.max(60, median(gapsOn({ ...line, trips: running }, day)) ?? (line.headwayMin ?? 60) * 60);
    const cut = running.filter(
      (trip) => (first !== null && trip.departureSec < first) || (last !== null && trip.departureSec > last)
    );
    route = editTrips(route, new Set(cut.flatMap((trip) => [trip.id, ...splitsOf(route, trip.id)])), [day], () => null);
    const kept = running.filter((trip) => !cut.includes(trip)).map((trip) => trip.departureSec);
    // Fill in from the new first or last trip at the usual gap, up to half a gap short of a trip that's there.
    const times: number[] = [];
    if (first !== null) {
      const until = kept[0] ?? last ?? first;
      for (let at = first; at < until - gap / 2 || at === first; at += gap) if (!kept.includes(at)) times.push(at);
    }
    if (last !== null) {
      const until = kept[kept.length - 1] ?? times[times.length - 1] ?? last;
      for (let at = last; at > until + gap / 2 || at === last; at -= gap) {
        if (!kept.includes(at) && !times.includes(at)) times.push(at);
      }
    }
    added.push(...times.map((at) => copyNearest(running, next(), at, [day])));
  }
  const removed = removedCount(line, route);
  if (added.length === 0 && removed === 0) refuse(`${line.name} already runs those hours.`);
  const hours = [change.first && `starts at ${change.first}`, change.last && `finishes with the ${change.last}`]
    .filter(Boolean)
    .join(" and ");
  return {
    plan: replaceRoute(plan, refuseTwice(plan, withTrips(route, [...tripsOf(route), ...added]))),
    said: `${line.name} ${hours} from ${nameOf(plan, start)} on ${onDays(days)}: ${count(added.length, "departure")} added, ${removed} removed.`,
  };
}

function setDays(plan: TransitMapData, change: Extract<PlanChange, { change: "set_days" }>): Step {
  const line = findLine(plan, change.line);
  const trips = tripsOf(line);
  const now = daysRun(line);
  const added = change.days.filter((day) => !now.includes(day));
  const dropped = now.filter((day) => !change.days.includes(day));
  if (change.days.length === 0) refuse("A line has to run on some day. Use remove_line to end it.");
  if (added.length === 0 && dropped.length === 0) refuse(`${line.name} already runs on ${onDays(now)}.`);
  if (now.length === 0) refuse(`${line.name} has no departures to copy. Use add_departure.`);
  if (change.like && !now.includes(change.like)) refuse(`${line.name} doesn't run on ${DAY_NAMES[change.like]}, so there's nothing to copy.`);
  // Weekends copy each other first: they're the more alike.
  const likeFor = (day: DepartureDay): DepartureDay =>
    change.like ?? [day === "sunday" ? "saturday" : "sunday", "weekday" as const].find((d) => d !== day && now.includes(d as DepartureDay)) as DepartureDay ?? now[0];
  const next = trips.flatMap((trip) => {
    const days = SERVICE_DAYS.filter((day) =>
      added.includes(day) ? trip.days.includes(likeFor(day)) : trip.days.includes(day) && !dropped.includes(day)
    );
    return days.length ? [{ ...trip, days }] : [];
  });
  return {
    plan: replaceRoute(plan, withTrips(line, next)),
    said: [
      ...added.map((day) => `${line.name} now runs on ${DAY_NAMES[day]}, with the ${DAY_NAMES[likeFor(day)].replace(/s$/, "")} timetable.`),
      ...(dropped.length ? [`${line.name} no longer runs on ${onDays(dropped)}.`] : []),
    ].join(" "),
  };
}

// --- Trains ---

function holdForConnection(plan: TransitMapData, change: Extract<PlanChange, { change: "hold_for_connection" }>, context: Context): Step {
  const line = findLine(plan, change.line);
  const meet = findLine(plan, change.meet);
  if (meet.id === line.id) refuse("A line can't wait for itself.");
  tripsOf(meet);
  const stop = findStopOn(plan, line, change.stop);
  const found = findDeparture(plan, line, change, context);
  const read = readerFor(plan, context);
  const { minMinutes, walkMeters } = context.connection;
  const limit = change.limit ?? 15;
  let route = line;
  const said: string[] = [];
  for (const { trip } of found) {
    for (const day of overlap(trip, change.days)) {
      const calls = read(line, trip);
      const at = calls.findIndex((call) => call.stopId === stop.id);
      if (at === -1) return refuse(`The ${change.departure} doesn't stop at ${stop.name}.`);
      if (at === calls.length - 1) refuse(`The ${change.departure} ends at ${stop.name}, so there's nothing to hold.`);
      const leaves = calls[at].departureSec;
      const arrivals = arrivalsAt(plan, meet, day, stop, walkMeters, read);
      if (arrivals.length === 0) refuse(`No ${meet.name} arrives within ${walkMeters} m of ${stop.name} on ${DAY_NAMES[day]}.`);
      const arrival = arrivals.find((time) => time + minMinutes * 60 > leaves);
      const wait = arrival === undefined ? null : arrival + minMinutes * 60 - leaves;
      if (arrival === undefined || wait! > limit * 60) {
        const after = arrival === undefined ? "none arrives after it" : `the next arrives at ${secondsToClock(arrival)}`;
        return refuse(
          `Meeting ${meet.name} would hold the ${secondsToClock(leaves)} from ${stop.name} for more than ${count(limit, "minute")}: ${after}.`
        );
      }
      const chosen = new Set([trip.id, ...splitsOf(route, trip.id)]);
      route = editTrips(route, chosen, [day], (old) => {
        if (at === 0) return shifted(old, wait!);
        const start = calls[0].departureSec;
        return {
          ...old,
          stopTimes: calls.map((call, i) => ({
            stopId: call.stopId,
            arrivalSec: call.arrivalSec - start + (i > at ? wait! : 0),
            departureSec: call.departureSec - start + (i >= at ? wait! : 0),
          })),
        };
      });
      said.push(
        `${line.name}'s ${secondsToClock(leaves)} from ${stop.name} waits ${count(minutesOf(wait!), "minute")} for the ${secondsToClock(arrival)} ${meet.name} and leaves at ${secondsToClock(leaves + wait!)} on ${DAY_NAMES[day]}.`
      );
    }
  }
  return { plan: replaceRoute(plan, refuseTwice(plan, route)), said: said.join(" ") };
}
