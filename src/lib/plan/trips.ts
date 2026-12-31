import { NO_REFINED_LEGS, type RefinedLegsByRoute } from "../refinedLegs";
import { buildRouteTimetable } from "../timetable";
import type { DepartureDay, Route, StopPattern, TransitMapData, Trip, TripStopTime } from "../types";

export const SERVICE_DAYS: DepartureDay[] = ["weekday", "saturday", "sunday"];

/** A trip at one stop, in seconds after midnight. */
export type TripCall = TripStopTime;

export function patternOf(route: Route, trip: Trip): StopPattern | undefined {
  return route.patterns.find((pattern) => pattern.id === trip.patternId);
}

/** Whether a trip's own times still describe the stops its pattern makes. */
function hasOwnTimes(trip: Trip, pattern: StopPattern): trip is Trip & { stopTimes: TripStopTime[] } {
  return (
    trip.stopTimes?.length === pattern.stopIds.length &&
    trip.stopTimes.every((time, i) => time.stopId === pattern.stopIds[i])
  );
}

/**
 * Reads clock times off a map's trips: each trip's own where it has them, else
 * the route's running time (`legs` where given, an average speed where not).
 * Running times are worked out once per pattern, so make one reader per map.
 */
export function tripReader(
  data: TransitMapData,
  legs: RefinedLegsByRoute = NO_REFINED_LEGS
): (route: Route, trip: Trip) => TripCall[] {
  const running = new Map<StopPattern, TripStopTime[]>();

  function runningTimes(route: Route, pattern: StopPattern): TripStopTime[] {
    const known = running.get(pattern);
    if (known) return known;
    // Refined legs line up with the primary pattern only.
    const patternLegs = pattern === route.patterns[0] ? legs.get(route.id) : undefined;
    const timetable = buildRouteTimetable(data, { ...route, patterns: [pattern] }, patternLegs);
    const times = (timetable?.stops ?? []).map(({ stopId, arrivalSec, departureSec }) => ({
      stopId,
      arrivalSec,
      departureSec,
    }));
    running.set(pattern, times);
    return times;
  }

  return (route, trip) => {
    const pattern = patternOf(route, trip);
    if (!pattern) return [];
    const times = hasOwnTimes(trip, pattern) ? trip.stopTimes : runningTimes(route, pattern);
    return times.map(({ stopId, arrivalSec, departureSec }) => ({
      stopId,
      arrivalSec: trip.departureSec + arrivalSec,
      departureSec: trip.departureSec + departureSec,
    }));
  };
}

/** True when nothing but a lookup can time this route: it has no trips, or some without their own times. */
export function needsRunningTime(route: Route): boolean {
  if (!route.trips) return true;
  return route.trips.some((trip) => {
    const pattern = patternOf(route, trip);
    return pattern !== undefined && !hasOwnTimes(trip, pattern);
  });
}

/** Trips on one kind of day, in order of departure. */
export function tripsOn(route: Route, day: DepartureDay): Trip[] {
  return (route.trips ?? [])
    .filter((trip) => trip.days.includes(day))
    .sort((a, b) => a.departureSec - b.departureSec);
}

export function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor((sorted.length - 1) / 2)];
}

/**
 * Seconds between one departure and the next on a day, for each first stop. Kept
 * apart by first stop because a route's two directions are two sets of departures.
 */
export function gapsOn(route: Route, day: DepartureDay): number[] {
  const byStart = new Map<string, number[]>();
  for (const trip of tripsOn(route, day)) {
    const start = patternOf(route, trip)?.stopIds[0] ?? "";
    byStart.set(start, [...(byStart.get(start) ?? []), trip.departureSec]);
  }
  return [...byStart.values()].flatMap((times) => times.slice(1).map((time, i) => time - times[i]));
}

/** The usual gap between departures on the first kind of day that has one, in minutes. */
export function typicalHeadwayMin(route: Route): number | null {
  for (const day of SERVICE_DAYS) {
    const gap = median(gapsOn(route, day));
    if (gap) return Math.max(1, Math.round(gap / 60));
  }
  return null;
}
