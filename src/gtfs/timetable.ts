import { nextRouteColor } from "../lib/colors";
import { normalizeMapData } from "../lib/migrate";
import { SERVICE_DAYS, typicalHeadwayMin } from "../lib/plan/trips";
import { approxMetersBetween } from "../lib/stationClusters";
import type { DepartureDay, Route, Stop, StopPattern, TransitMapData, Trip, TripStopTime } from "../lib/types";
import type { GtfsRow, GtfsTables } from "./parse";
import { gtfsSeconds } from "./publishedLegs";
import { routeTypeFromGtfs } from "./routeType";
import { normalizeColor, toNumber } from "./transform";

export type TimetableOptions = {
  title: string;
  /** The real date, as YYYYMMDD, that stands for each kind of day. Kinds left out aren't imported. */
  dates: Partial<Record<DepartureDay, string>>;
  /** Which routes to take. All of them when absent. */
  routes?: (route: GtfsRow) => boolean;
  /** Goes before every id, so two feeds can share a plan. */
  idPrefix?: string;
};

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

/** The services running on a date: the weekly calendar, then that date's own exceptions. */
export function servicesOn(tables: GtfsTables, date: string): Set<string> {
  const weekday =
    WEEKDAYS[new Date(Date.UTC(+date.slice(0, 4), +date.slice(4, 6) - 1, +date.slice(6, 8))).getUTCDay()];
  const running = new Set(
    (tables.calendar ?? [])
      .filter((row) => row[weekday] === "1" && row.start_date <= date && date <= row.end_date)
      .map((row) => row.service_id)
  );
  for (const row of tables.calendarDates ?? []) {
    if (row.date !== date) continue;
    if (row.exception_type === "1") running.add(row.service_id);
    else running.delete(row.service_id);
  }
  return running;
}

/**
 * A feed's real departures as a plan that can be changed: every trip on the
 * chosen dates, with its own time at every stop. Both directions stay, as
 * patterns of one route, because a connection depends on which way a trip goes.
 * Trips a feed gives only as a frequency (`frequencies.txt`) come in once.
 */
export function timetableFromGtfs(tables: GtfsTables, options: TimetableOptions): TransitMapData {
  const id = (raw: string) => (options.idPrefix ? `${options.idPrefix}:${raw}` : raw);
  const days = SERVICE_DAYS.filter((day) => options.dates[day]);
  const services = new Map(days.map((day) => [day, servicesOn(tables, options.dates[day]!)]));

  const stops = new Map<string, Stop>();
  for (const row of tables.stops) {
    const lng = toNumber(row.stop_lon);
    const lat = toNumber(row.stop_lat);
    if (Number.isFinite(lng) && Number.isFinite(lat)) {
      stops.set(row.stop_id, { id: id(row.stop_id), name: row.stop_name ?? row.stop_id, lng, lat });
    }
  }

  const wanted = new Map<string, { row: GtfsRow; days: DepartureDay[] }[]>();
  const wantedTrips = new Set<string>();
  const taken = new Set(tables.routes.filter((row) => options.routes?.(row) ?? true).map((row) => row.route_id));
  for (const row of tables.trips) {
    const running = days.filter((day) => services.get(day)!.has(row.service_id));
    if (!running.length || !taken.has(row.route_id)) continue;
    wanted.set(row.route_id, [...(wanted.get(row.route_id) ?? []), { row, days: running }]);
    wantedTrips.add(row.trip_id);
  }

  const calls = new Map<string, GtfsRow[]>();
  for (const row of tables.stopTimes) {
    if (!wantedTrips.has(row.trip_id) || !stops.has(row.stop_id)) continue;
    const bucket = calls.get(row.trip_id);
    if (bucket) bucket.push(row);
    else calls.set(row.trip_id, [row]);
  }

  const used = new Set<string>();
  const routes: Route[] = [];
  for (const row of tables.routes) {
    const routeType = routeTypeFromGtfs(toNumber(row.route_type));
    if (routeType === null || !wanted.has(row.route_id)) continue;
    const patterns = new Map<string, StopPattern & { count: number }>();
    const trips: Trip[] = [];
    for (const { row: tripRow, days: running } of wanted.get(row.route_id)!) {
      const rows = (calls.get(tripRow.trip_id) ?? []).sort((a, b) => toNumber(a.stop_sequence) - toNumber(b.stop_sequence));
      const times = timesOf(rows, stops);
      if (!times) continue;
      const key = rows.map((call) => call.stop_id).join(">");
      let pattern = patterns.get(key);
      if (!pattern) {
        pattern = {
          id: id(`${row.route_id}:p${patterns.size}`),
          ...(tripRow.trip_headsign ? { name: tripRow.trip_headsign } : {}),
          stopIds: rows.map((call) => id(call.stop_id)),
          count: 0,
        };
        patterns.set(key, pattern);
      }
      pattern.count += 1;
      for (const call of rows) used.add(call.stop_id);
      trips.push({
        id: id(tripRow.trip_id),
        patternId: pattern.id,
        days: running,
        departureSec: times[0].departureSec,
        stopTimes: times.map((time, i) => ({
          stopId: pattern.stopIds[i],
          // The first stop's early arrival is a layover, not part of the trip.
          arrivalSec: i === 0 ? 0 : time.arrivalSec - times[0].departureSec,
          departureSec: time.departureSec - times[0].departureSec,
        })),
      });
    }
    if (trips.length === 0) continue;
    const route: Route = {
      id: id(row.route_id),
      name: row.route_short_name || row.route_long_name || row.route_id,
      routeColor: normalizeColor(row.route_color) ?? nextRouteColor(routes.length),
      routeType,
      patterns: [...patterns.values()].sort((a, b) => b.count - a.count).map(({ count: _count, ...pattern }) => pattern),
      trips: trips.sort((a, b) => a.departureSec - b.departureSec),
    };
    routes.push({ ...route, headwayMin: typicalHeadwayMin(route) ?? 60 });
  }

  return normalizeMapData({
    version: 3,
    title: options.title,
    stops: [...stops].filter(([raw]) => used.has(raw)).map(([, stop]) => stop),
    routes,
  });
}

/**
 * A trip's clock times. GTFS may leave a minor stop's time blank; those are
 * filled in by distance between the timed stops either side. Null when the trip
 * has fewer than two stops, no time at an end, or runs backwards.
 */
function timesOf(rows: GtfsRow[], stops: Map<string, Stop>): Omit<TripStopTime, "stopId">[] | null {
  if (rows.length < 2) return null;
  const times = rows.map((row) => {
    const arrival = gtfsSeconds(row.arrival_time);
    const departure = gtfsSeconds(row.departure_time);
    return {
      arrivalSec: Number.isNaN(arrival) ? departure : arrival,
      departureSec: Number.isNaN(departure) ? arrival : departure,
    };
  });
  const isTimed = (i: number) => !Number.isNaN(times[i].arrivalSec);
  if (!isTimed(0) || !isTimed(times.length - 1)) return null;
  const along = [0];
  for (let i = 1; i < rows.length; i++) {
    along.push(along[i - 1] + approxMetersBetween(stops.get(rows[i - 1].stop_id)!, stops.get(rows[i].stop_id)!));
  }
  let last = 0;
  for (let i = 1; i < times.length; i++) {
    if (!isTimed(i)) continue;
    for (let j = last + 1; j < i; j++) {
      const share = along[i] > along[last] ? (along[j] - along[last]) / (along[i] - along[last]) : 0;
      const at = Math.round(times[last].departureSec + share * (times[i].arrivalSec - times[last].departureSec));
      times[j] = { arrivalSec: at, departureSec: at };
    }
    last = i;
  }
  const runsForward = times.every(
    (time, i) => time.departureSec >= time.arrivalSec && (i === 0 || time.arrivalSec >= times[i - 1].departureSec)
  );
  return runsForward ? times : null;
}
