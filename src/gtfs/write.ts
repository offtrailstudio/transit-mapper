import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { tripReader, type TripCall } from "../lib/plan/trips";
import type { RefinedLegsByRoute } from "../lib/refinedLegs";
import type { DepartureDay, Route, RouteType, Stop, TransitMapData, Trip } from "../lib/types";
import { FeedFile } from "./feedFile";
import { basename, type GtfsRow } from "./parse";
import { gtfsSeconds } from "./publishedLegs";
import { calendarRows, isDate, serviceCalendar, usualKind } from "./serviceDates";

export type WriteGtfsOptions = {
  /** The plan as `timetableFromGtfs` read it from this feed. */
  before: TransitMapData;
  /** The same plan with its changes made. */
  after: TransitMapData;
  /** The first day of the new timetable, YYYYMMDD. Every earlier day stays as it was. */
  from: string;
  /** The prefix the feed was read with, if any. */
  idPrefix?: string;
  /** What to call this version, for a feed whose `feed_info.txt` says. */
  version?: string;
  /** Running times of lines without their own trip times, from `refineMap`. */
  legs?: RefinedLegsByRoute;
};

/** One of a feed's trips that isn't as it was. */
export type TripEdit = {
  kind: "changed" | "added" | "removed";
  routeId: string;
  /** Its id in the feed as it was. Null for a new trip. */
  tripId: string | null;
  /** Its id from the first changed date. Null when it no longer runs. */
  newTripId: string | null;
  /** Every date this applies to, YYYYMMDD. */
  dates: string[];
  /** Its times at each stop, by the feed's stop ids. */
  before: TripCall[] | null;
  after: TripCall[] | null;
};

export type GtfsExport =
  | {
      ok: true;
      zip: Uint8Array;
      edits: TripEdit[];
      /** The files that differ from the feed's own. */
      files: string[];
      /** What someone still has to do or check, in words. */
      notes: string[];
    }
  /** Nothing was written. Each reason says what stands in the way. */
  | { ok: false; reasons: string[] };

const ROUTE_TYPE_CODES: Record<RouteType, string> = { tram: "0", subway: "1", rail: "2", hsr: "2", bus: "3", ferry: "4" };

const CALENDAR_COLUMNS = [
  "service_id", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday", "start_date", "end_date",
];

/** A trip as it would be printed: enough to tell whether two are the same. */
type Run = { route: Route; trip: Trip; stopIds: string[]; calls: TripCall[] };

class CannotWrite extends Error {}

/**
 * Puts a changed plan back into the feed it came from. The feed is the base and
 * only what the plan changed is written over it, because a plan leaves out most
 * of what a feed holds: holidays, start and end dates, map paths, pickup rules,
 * fares. A trip that changes on some of its dates is split in two, so the old
 * one still runs on the rest.
 */
export function writeGtfs(feed: Uint8Array, options: WriteGtfsOptions): GtfsExport {
  if (!isDate(options.from)) return { ok: false, reasons: [`"${options.from}" isn't a date. Write it as YYYYMMDD.`] };
  try {
    return new FeedWriter(feed, options).write();
  } catch (cause) {
    if (cause instanceof CannotWrite) return { ok: false, reasons: cause.message.split("\n") };
    throw cause;
  }
}

class FeedWriter {
  private readonly entries: Record<string, Uint8Array>;
  private readonly files = new Map<string, FeedFile>();
  private readonly calendar;
  private readonly trips: Map<string, GtfsRow>;
  private readonly calls = new Map<string, GtfsRow[]>();
  private readonly readBefore;
  private readonly readAfter;
  /** Where each of the changed plan's stops is in the feed. */
  private readonly stopIds = new Map<string, string>();
  private readonly movedStops = new Set<string>();
  private readonly services = new Map<string, string>();
  private readonly taken = { trip: new Set<string>(), service: new Set<string>() };
  private readonly edits: TripEdit[] = [];
  private readonly newTrips: GtfsRow[] = [];
  private readonly newCalls: GtfsRow[] = [];
  private readonly reassigned = new Map<string, string | null>();
  private readonly notes = new Set<string>();
  private readonly redraw = new Set<string>();
  private readonly headsigns = new Set<string>();
  private readonly estimated = new Set<string>();
  /** Lines with a change that no date in the feed's calendar would ever see. */
  private readonly idle = new Set<string>();

  constructor(feed: Uint8Array, private readonly options: WriteGtfsOptions) {
    this.entries = unzipSync(feed);
    this.calendar = serviceCalendar({
      calendar: this.file("calendar.txt")?.rows,
      calendarDates: this.file("calendar_dates.txt")?.rows,
    });
    this.trips = new Map(this.need("trips.txt").rows.map((row) => [row.trip_id, row]));
    for (const row of this.need("stop_times.txt").rows) {
      const bucket = this.calls.get(row.trip_id);
      if (bucket) bucket.push(row);
      else this.calls.set(row.trip_id, [row]);
    }
    for (const rows of this.calls.values()) rows.sort((a, b) => Number(a.stop_sequence) - Number(b.stop_sequence));
    this.taken.trip = new Set(this.trips.keys());
    this.taken.service = new Set([...this.trips.values()].map((row) => row.service_id));
    for (const name of ["calendar.txt", "calendar_dates.txt"]) {
      for (const row of this.file(name)?.rows ?? []) this.taken.service.add(row.service_id);
    }
    this.readBefore = tripReader(options.before, options.legs);
    this.readAfter = tripReader(options.after, options.legs);
  }

  write(): GtfsExport {
    const { before, after } = this.options;
    const lines = [...new Set([...before.routes, ...after.routes].map((route) => route.id))]
      .map((id) => ({
        was: before.routes.find((route) => route.id === id),
        is: after.routes.find((route) => route.id === id),
      }))
      .filter(({ was, is }) => JSON.stringify(was) !== JSON.stringify(is) || this.stopMoved(is));
    this.refuseUnwritable(lines);

    this.writeStops();
    for (const { was, is } of lines) {
      if (was) this.changeLine(was, is);
      else this.addLine(is!);
    }
    if (this.idle.size > 0) {
      const { from } = this.options;
      const why = `trips that never run on or after ${dashed(from)}. The feed's calendar may end before then`;
      if (this.edits.length === 0) throw new CannotWrite(`Nothing would change: these are all ${why}.`);
      this.notes.add(`Some changes to ${[...this.idle].join(", ")} have no effect, because they're to ${why}.`);
    }
    this.writeTrips();
    this.writeCalendar();
    this.writeVersion();
    this.describeWork();
    return this.zipped();
  }

  // --- Reading the feed ---

  private pathOf(name: string): string | undefined {
    return Object.keys(this.entries).find((path) => basename(path) === name);
  }

  private file(name: string): FeedFile | undefined {
    const open = this.files.get(name);
    if (open) return open;
    const path = this.pathOf(name);
    if (path === undefined) return undefined;
    const file = new FeedFile(strFromU8(this.entries[path]));
    this.files.set(name, file);
    return file;
  }

  private need(name: string): FeedFile {
    const file = this.file(name);
    if (!file) throw new CannotWrite(`The feed is missing ${name}.`);
    return file;
  }

  /** A plan's id as the feed has it, or null when it came from somewhere else. */
  private raw(id: string): string | null {
    const { idPrefix } = this.options;
    if (!idPrefix) return id;
    return id.startsWith(`${idPrefix}:`) ? id.slice(idPrefix.length + 1) : null;
  }

  private rowOf(trip: Trip): GtfsRow | undefined {
    const id = this.raw(trip.id);
    return id === null ? undefined : this.trips.get(id);
  }

  /** The feed's trip a changed one came from. A split trip's id is the original's, then "@" and its days. */
  private origin(trip: Trip): string | null {
    const id = this.raw(trip.id);
    if (id === null) return null;
    for (let end = id.length; end > 0; end = id.lastIndexOf("@", end - 1)) {
      if (this.trips.has(id.slice(0, end))) return id.slice(0, end);
    }
    return null;
  }

  private stopMoved(route: Route | undefined): boolean {
    const was = new Map(this.options.before.stops.map((stop) => [stop.id, stop]));
    const served = new Set(route?.patterns.flatMap((pattern) => pattern.stopIds));
    return this.options.after.stops.some((stop) => served.has(stop.id) && differs(was.get(stop.id), stop));
  }

  private refuseUnwritable(lines: { was?: Route; is?: Route }[]): void {
    const routeIds = new Set(this.need("routes.txt").rows.map((row) => row.route_id));
    const byFrequency = new Set(this.file("frequencies.txt")?.rows.map((row) => row.trip_id));
    const reasons = lines.flatMap(({ was, is }) => {
      const name = (is ?? was)!.name;
      if (was && !routeIds.has(this.raw(was.id) ?? "")) return [`${name} changed, but it isn't in this feed.`];
      if (was && !was.trips) return [`${name} was read without its departures. Read the feed with timetableFromGtfs.`];
      if (is && !is.trips) return [`${name} has no listed departures, only how often it runs. Give it set hours first.`];
      if (was?.trips!.some((trip) => byFrequency.has(this.raw(trip.id) ?? ""))) {
        return [`${name} runs by frequency in the feed (frequencies.txt), and changing that isn't supported yet.`];
      }
      return [];
    });
    if (reasons.length) throw new CannotWrite(reasons.join("\n"));
  }

  // --- Stops ---

  private writeStops(): void {
    const stops = this.need("stops.txt");
    const rows = new Map(stops.rows.map((row) => [row.stop_id, row]));
    const was = new Map(this.options.before.stops.map((stop) => [stop.id, stop]));
    const taken = new Set(rows.keys());
    const added: GtfsRow[] = [];
    const served = new Set(this.options.after.routes.flatMap((route) => route.patterns.flatMap((p) => p.stopIds)));
    for (const stop of this.options.after.stops) {
      const old = was.get(stop.id);
      const row = rows.get(this.raw(stop.id) ?? "");
      if (old && !differs(old, stop)) {
        this.stopIds.set(stop.id, this.raw(stop.id) ?? stop.id);
        continue;
      }
      if (!served.has(stop.id)) continue;
      // A moved stop is a new one: until the change starts, the old one is still where it was.
      const base = old && row ? row : {};
      const id = freshId(this.raw(stop.id) ?? stop.id, taken);
      added.push({ ...base, stop_id: id, stop_name: stop.name, stop_lat: String(stop.lat), stop_lon: String(stop.lng) });
      this.stopIds.set(stop.id, id);
      if (old) this.movedStops.add(stop.id);
    }
    stops.add(added);
  }

  // --- Lines ---

  private runOf(route: Route, trip: Trip, read: ReturnType<typeof tripReader>): Run {
    const stopIds = route.patterns.find((pattern) => pattern.id === trip.patternId)?.stopIds ?? [];
    return { route, trip, stopIds, calls: read(route, trip) };
  }

  private changeLine(was: Route, is: Route | undefined): void {
    const routeId = this.raw(was.id)!;
    const editsBefore = this.edits.length;
    const later = new Map<string, Trip[]>();
    const fresh: Trip[] = [];
    for (const trip of is?.trips ?? []) {
      const origin = this.origin(trip);
      if (origin === null) fresh.push(trip);
      else later.set(origin, [...(later.get(origin) ?? []), trip]);
    }
    for (const trip of was.trips!) {
      const row = this.rowOf(trip);
      if (row) this.changeTrip(routeId, row, was, trip, is, later.get(row.trip_id) ?? []);
    }
    for (const trip of fresh) this.addTrip(routeId, is!, trip, was);
    if (this.edits.length > editsBefore) this.noteUnseen(routeId, was);
    if (is && (is.name !== was.name || is.routeColor !== was.routeColor || is.routeType !== was.routeType)) {
      this.notes.add(`${was.name}'s new name, colour or type wasn't written. Change it in routes.txt.`);
    }
  }

  /**
   * A plan is read from one date of each kind, so it misses a trip that only runs
   * on, say, Tuesdays. Whoever changes the line should hear that it wasn't touched.
   */
  private noteUnseen(routeId: string, was: Route): void {
    const seen = new Map(was.trips!.map((trip) => [this.raw(trip.id), trip.days]));
    const unseen = [...this.trips.values()].filter(
      (row) =>
        row.route_id === routeId &&
        this.calendar.datesOf(row.service_id).some((date) => {
          const kind = this.calendar.kindOf(date);
          return date >= this.options.from && kind !== null && !seen.get(row.trip_id)?.includes(kind);
        })
    );
    if (unseen.length === 0) return;
    const [n, run, were] = unseen.length === 1 ? ["1 trip", "runs", "was"] : [`${unseen.length} trips`, "run", "were"];
    this.notes.add(`${was.name} has ${n} in the feed that ${run} on days the plan doesn't show, and ${were} left as before there. Check ${unseen.map((row) => row.trip_id).slice(0, 12).join(", ")}.`);
  }

  /** Works out, date by date, which version of a trip runs, then writes each version once. */
  private changeTrip(
    routeId: string,
    row: GtfsRow,
    was: Route,
    trip: Trip,
    is: Route | undefined,
    versions: Trip[]
  ): void {
    const before = this.runOf(was, trip, this.readBefore);
    const runs = versions.map((version) => this.runOf(is!, version, this.readAfter));
    const running = this.calendar.datesOf(row.service_id);
    const kept: string[] = [];
    const removed: string[] = [];
    const changed = new Map<string, { run: Run; dates: string[] }>();
    const assign = (run: Run, date: string) => {
      if (this.isSame(before, run)) return kept.push(date);
      const key = contentOf(run);
      const version = changed.get(key);
      if (version) version.dates.push(date);
      else changed.set(key, { run, dates: [date] });
    };

    for (const date of running) {
      const kind = this.calendar.kindOf(date);
      const run = date >= this.options.from && kind ? runs.find((r) => r.trip.days.includes(kind)) : undefined;
      if (run) assign(run, date);
      // A day the plan never showed this trip on isn't one it can have dropped it from.
      else if (date < this.options.from || !kind || !trip.days.includes(kind)) kept.push(date);
      else removed.push(date);
    }
    for (const run of runs) {
      for (const day of run.trip.days.filter((d) => !trip.days.includes(d))) {
        for (const date of this.datesFor(day, was)) if (!running.includes(date)) assign(run, date);
      }
    }

    const oldCalls = before.calls.map((call) => ({ ...call, stopId: this.raw(call.stopId)! }));
    if (removed.length) {
      this.edits.push({ kind: "removed", routeId, tripId: row.trip_id, newTripId: null, dates: removed, before: oldCalls, after: null });
    }
    const extra = kept.filter((date) => !running.includes(date));
    if (extra.length) {
      this.edits.push({ kind: "added", routeId, tripId: row.trip_id, newTripId: row.trip_id, dates: extra, before: null, after: oldCalls });
    }
    for (const { run, dates } of changed.values()) {
      const newTripId = freshId(row.trip_id, this.taken.trip);
      const after = this.writeTrip(newTripId, routeId, this.serviceFor(dates, row.service_id), run, { row, run: before });
      this.edits.push({ kind: "changed", routeId, tripId: row.trip_id, newTripId, dates: dates.sort(), before: oldCalls, after });
    }
    if (removed.length || extra.length || changed.size) {
      this.reassigned.set(row.trip_id, kept.length ? this.serviceFor(kept, row.service_id) : null);
    } else {
      const days = runs.flatMap((run) => run.trip.days).sort().join();
      const isAsItWas = days === [...trip.days].sort().join() && runs.every((run) => this.isSame(before, run));
      if (!isAsItWas) this.idle.add(was.name);
    }
  }

  private addTrip(routeId: string, route: Route, trip: Trip, was: Route | undefined): void {
    const run = this.runOf(route, trip, this.readAfter);
    const dates = trip.days.flatMap((day) => this.datesFor(day, was)).sort();
    if (dates.length === 0) {
      this.idle.add(route.name);
      return;
    }
    const model = was && this.modelFor(run, was);
    const newTripId = freshId(this.raw(trip.id) ?? trip.id, this.taken.trip);
    const service = this.serviceFor(dates, model?.row.service_id ?? "new");
    const after = this.writeTrip(newTripId, routeId, service, run, model);
    this.edits.push({ kind: "added", routeId, tripId: null, newTripId, dates, before: null, after });
  }

  /** The feed's trip most like a new one, for everything about it a plan doesn't say. */
  private modelFor(run: Run, was: Route): { row: GtfsRow; run: Run } | undefined {
    const models = was.trips!.flatMap((trip) => {
      const row = this.rowOf(trip);
      return row && trip.patternId === run.trip.patternId ? [{ row, run: this.runOf(was, trip, this.readBefore) }] : [];
    });
    const near = ({ run: other }: { run: Run }) => Math.abs(other.trip.departureSec - run.trip.departureSec);
    return models.sort((a, b) => near(a) - near(b))[0];
  }

  private addLine(route: Route): void {
    const routes = this.need("routes.txt");
    const id = freshId(this.raw(route.id) ?? route.id, new Set(routes.rows.map((row) => row.route_id)));
    const color = route.routeColor.replace("#", "").toUpperCase();
    routes.add([
      {
        route_id: id,
        agency_id: routes.rows[0]?.agency_id ?? this.need("agency.txt").rows[0]?.agency_id ?? "",
        // A short name is what fits on the front of a bus.
        [route.name.length <= 12 ? "route_short_name" : "route_long_name"]: route.name,
        route_type: ROUTE_TYPE_CODES[route.routeType ?? "bus"],
        route_color: color,
        route_text_color: isDark(color) ? "FFFFFF" : "000000",
      },
    ]);
    for (const trip of route.trips!) this.addTrip(id, route, trip, undefined);
    this.redraw.add(route.name);
    this.notes.add(`${route.name} is new. Add its description, web page and fares.`);
  }

  /** Whether a trip runs exactly as it did, at the same places. */
  private isSame(before: Run, after: Run): boolean {
    return contentOf(before) === contentOf(after) && !after.stopIds.some((id) => this.movedStops.has(id));
  }

  // --- Trips ---

  /** Writes a trip, taking from its model whatever the plan doesn't say. */
  private writeTrip(id: string, routeId: string, serviceId: string, run: Run, model?: { row: GtfsRow; run: Run }): TripCall[] {
    const calls = run.calls.map((call) => ({ ...call, stopId: this.stopIds.get(call.stopId)! }));
    const old = model ? (this.calls.get(model.row.trip_id) ?? []) : [];
    const oldIds = model?.run.stopIds ?? [];
    const sameStops = this.sameStops(run, oldIds);
    const isCopy = model !== undefined && this.origin(run.trip) === null;
    const lastStop = run.stopIds[run.stopIds.length - 1];

    this.newTrips.push({
      ...model?.row,
      trip_id: id,
      route_id: routeId,
      service_id: serviceId,
      // Another trip's vehicle and number aren't this one's.
      ...(isCopy ? { block_id: "", trip_short_name: "" } : {}),
      ...(sameStops ? {} : { shape_id: "" }),
      ...(model ? {} : { trip_headsign: this.options.after.stops.find((stop) => stop.id === lastStop)?.name ?? "" }),
    });
    if (!sameStops && model?.row.shape_id) this.redraw.add(run.route.name);
    if (!sameStops && model) this.estimated.add(run.route.name);
    if (model?.row.trip_headsign && lastStop !== oldIds[oldIds.length - 1]) this.headsigns.add(run.route.name);
    if (model?.row.block_id && !isCopy) {
      this.notes.add("Changed trips keep their vehicle block. Check that each one still fits before the next trip in its block.");
    }

    let next = 0;
    run.stopIds.forEach((stopId, i) => {
      const at = sameStops ? i : oldIds.indexOf(stopId, next);
      const from = at === -1 ? undefined : old[at];
      if (at !== -1) next = at + 1;
      const was = { wasFirst: at === 0, wasLast: at !== -1 && at === oldIds.length - 1 };
      this.newCalls.push(this.callRow(id, calls, i, sameStops, from, was, !model && run.trip.stopTimes !== undefined));
    });
    return calls;
  }

  private sameStops(run: Run, oldIds: string[]): boolean {
    return (
      run.stopIds.length === oldIds.length &&
      run.stopIds.every((id, i) => id === oldIds[i] && !this.movedStops.has(id))
    );
  }

  private callRow(
    tripId: string,
    calls: TripCall[],
    i: number,
    sameStops: boolean,
    from: GtfsRow | undefined,
    was: { wasFirst: boolean; wasLast: boolean },
    isGiven: boolean
  ): GtfsRow {
    const { stopId, arrivalSec, departureSec } = calls[i];
    const holds = departureSec > arrivalSec;
    if (sameStops && from) {
      // A blank time is one the agency chose not to promise, and stays blank. The first stop's
      // early arrival is a layover the plan leaves out, so it moves with the departure.
      const layover = i === 0 ? gtfsSeconds(from.departure_time) - gtfsSeconds(from.arrival_time) : 0;
      return {
        ...from,
        trip_id: tripId,
        arrival_time: from.arrival_time || holds ? gtfsClock(Math.max(0, arrivalSec - (layover || 0))) : "",
        departure_time: from.departure_time || holds ? gtfsClock(departureSec) : "",
      };
    }
    const isTimed = Boolean(from?.arrival_time || from?.departure_time);
    return {
      ...from,
      trip_id: tripId,
      stop_id: stopId,
      stop_sequence: String(i + 1),
      arrival_time: gtfsClock(arrivalSec),
      departure_time: gtfsClock(departureSec),
      shape_dist_traveled: "",
      // A new stop's time is an estimate, unless it's on a new line that came with its times.
      ...(isTimed ? {} : { timepoint: isGiven ? "1" : "0" }),
      // Rules for the end of the line don't hold for a stop in the middle of it.
      ...(was.wasLast && i < calls.length - 1 ? { pickup_type: "" } : {}),
      ...(was.wasFirst && i > 0 ? { drop_off_type: "" } : {}),
    };
  }

  private writeTrips(): void {
    if (this.edits.length === 0) return;
    const trips = this.need("trips.txt");
    const gone = new Set([...this.reassigned].filter(([, service]) => service === null).map(([id]) => id));
    trips.edit((row) => {
      const service = this.reassigned.get(row.trip_id);
      if (service === null) return null;
      return service === undefined || service === row.service_id ? row : { ...row, service_id: service };
    });
    trips.add(this.newTrips);
    const stopTimes = this.need("stop_times.txt");
    stopTimes.edit((row) => (gone.has(row.trip_id) ? null : row));
    stopTimes.add(this.newCalls);

    const touched = new Set(this.reassigned.keys());
    const columns = ["trip_id", "from_trip_id", "to_trip_id", "record_id"];
    for (const path of Object.keys(this.entries)) {
      const name = basename(path);
      if (!name.endsWith(".txt") || ["trips.txt", "stop_times.txt", "shapes.txt"].includes(name)) continue;
      const file = this.file(name)!;
      const used = columns.filter((column) => file.columns.includes(column));
      const names = (row: GtfsRow, ids: Set<string>) =>
        used.some((column) => ids.has(row[column]) && (column !== "record_id" || /^(trips|stop_times)$/.test(row.table_name)));
      if (!used.length || !file.rows.some((row) => names(row, touched))) continue;
      file.edit((row) => (names(row, gone) ? null : row));
      this.notes.add(`${name} names trips that changed. Its rows still point at the old ones, so add rows for the new trips.`);
    }
  }

  // --- Calendar ---

  /**
   * The dates a trip added to a kind of day runs: those of the service that
   * carries most of its line's trips that day, holidays included, or most of the
   * whole feed's when its line doesn't run then.
   */
  private datesFor(day: DepartureDay, line: Route | undefined): string[] {
    const busiest = (routes: Route[]) => {
      const counts = new Map<string, number>();
      for (const trip of routes.flatMap((route) => route.trips ?? [])) {
        const service = trip.days.includes(day) ? this.rowOf(trip)?.service_id : undefined;
        if (service !== undefined) counts.set(service, (counts.get(service) ?? 0) + 1);
      }
      return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
    };
    const service = (line && busiest([line])) ?? busiest(this.options.before.routes);
    if (service === undefined) {
      throw new CannotWrite(`Nothing in this feed runs on a ${day}, so there's no calendar to add one to.`);
    }
    return this.calendar.datesOf(service).filter((date) => date >= this.options.from && this.calendar.kindOf(date) === day);
  }

  /** A service that runs on exactly these dates: the one given if it does, else a new one, shared by every trip that needs it. */
  private serviceFor(dates: string[], base: string): string {
    const sorted = [...dates].sort();
    const key = sorted.join();
    if (key === this.calendar.datesOf(base).join()) return base;
    const known = this.services.get(key);
    if (known) return known;
    const id = freshId(base, this.taken.service);
    this.services.set(key, id);
    return id;
  }

  private writeCalendar(): void {
    const used = new Set([...this.newTrips.map((row) => row.service_id), ...this.reassigned.values()]);
    const rows = [...this.services].filter(([, id]) => used.has(id)).map(([key, id]) => calendarRows(id, key.split(",")));
    const weekly = rows.flatMap(({ calendar }) => (calendar ? [calendar] : []));
    const dates = rows.flatMap(({ calendarDates }) => calendarDates);
    if (weekly.length) this.fileOrNew("calendar.txt", CALENDAR_COLUMNS).add(weekly);
    if (dates.length) this.fileOrNew("calendar_dates.txt", ["service_id", "date", "exception_type"]).add(dates);
  }

  private fileOrNew(name: string, columns: string[]): FeedFile {
    const file = this.file(name) ?? new FeedFile(null, columns);
    this.files.set(name, file);
    return file;
  }

  // --- What's left ---

  private writeVersion(): void {
    const info = this.file("feed_info.txt");
    if (this.edits.length === 0 || !info?.rows.some((row) => row.feed_version)) return;
    const { version } = this.options;
    if (version) info.edit((row) => ({ ...row, feed_version: version }));
    else this.notes.add("The feed still has its old version number (feed_version). Give it a new one.");
  }

  private describeWork(): void {
    if (this.edits.length === 0) return;
    const names = (lines: Set<string>) => [...lines].join(", ");
    if (this.redraw.size) this.notes.add(`Draw the map path for ${names(this.redraw)}. Until then, apps show straight lines between stops.`);
    if (this.estimated.size) this.notes.add(`Drive the changed stretch of ${names(this.estimated)}. Its new times are estimates.`);
    if (this.headsigns.size) this.notes.add(`Check the destination sign for ${names(this.headsigns)}. Some trips end somewhere new.`);
    const dates = [...new Set(this.edits.flatMap((edit) => edit.dates))].sort();
    const holidays = dates.filter((date) => this.calendar.kindOf(date) !== usualKind(date));
    if (holidays.length) {
      this.notes.add(`Check ${holidays.map(dashed).join(", ")}. The changes apply then too, because the feed runs another day's timetable, but other lines and trains may not.`);
    }
    this.notes.add(`Check the calendar's end. In this feed the changed trips run for the last time on ${dashed(dates[dates.length - 1])}.`);
    if (this.edits.some((edit) => edit.newTripId !== edit.tripId && edit.newTripId !== null)) {
      this.notes.add("Changed trips have new trip ids. Live bus tracking has to use the same ones, or apps can't match a bus to its trip.");
    }
  }

  private zipped(): GtfsExport {
    const files: string[] = [];
    const entries = { ...this.entries };
    const folder = (this.pathOf("trips.txt") ?? "").replace(/[^/]*$/, "");
    for (const [name, file] of this.files) {
      if (!file.changed) continue;
      files.push(name);
      entries[this.pathOf(name) ?? `${folder}${name}`] = strToU8(file.toText());
    }
    return { ok: true, zip: zipSync(entries), edits: this.edits, files: files.sort(), notes: [...this.notes] };
  }
}

const dashed = (date: string) => `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6)}`;

const differs = (was: Stop | undefined, is: Stop) =>
  was === undefined || was.lng !== is.lng || was.lat !== is.lat || was.name !== is.name;

const contentOf = ({ calls }: Run) => calls.map((call) => `${call.stopId} ${call.arrivalSec} ${call.departureSec}`).join();

/** The id itself if it's free, else with a number after it. Takes it either way. */
function freshId(id: string, taken: Set<string>): string {
  let next = id;
  for (let n = 2; taken.has(next); n++) next = `${id}-${n}`;
  taken.add(next);
  return next;
}

/** Seconds after midnight as GTFS writes them, past 24 hours for a trip after midnight. */
function gtfsClock(seconds: number): string {
  const whole = Math.round(seconds);
  return [Math.floor(whole / 3600), Math.floor(whole / 60) % 60, whole % 60].map((n) => String(n).padStart(2, "0")).join(":");
}

function isDark(hex: string): boolean {
  const [r, g, b] = [0, 2, 4].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
  return (r * 299 + g * 587 + b * 114) / 1000 < 150;
}
