import { parse } from "csv-parse/sync";
import { unzipSync, strFromU8 } from "fflate";
import { routeTypeFromGtfs } from "./routeType";

/**
 * The subset of GTFS tables the catalog transform reads. Each is an array of
 * raw string-keyed rows (GTFS is all-strings on the wire); the transform coerces
 * the few numeric fields it needs. Only files we consume are parsed; a feed's
 * calendar/fares/etc. are ignored.
 */
export type GtfsTables = {
  agency: GtfsRow[];
  routes: GtfsRow[];
  trips: GtfsRow[];
  stops: GtfsRow[];
  stopTimes: GtfsRow[];
  /**
   * Track geometry. Optional in GTFS, and read only for feeds with a route that
   * keeps to a track: bus routes are drawn from live road routing instead, and
   * a big bus agency's shapes are by far the largest thing in its feed.
   */
  shapes?: GtfsRow[];
  /** Which days each service runs. Read only when asked for, and a feed may have either or both. */
  calendar?: GtfsRow[];
  calendarDates?: GtfsRow[];
};

export type GtfsRow = Record<string, string>;

type OptionalTable = "shapes" | "calendar" | "calendarDates";

const FILES: Record<Exclude<keyof GtfsTables, OptionalTable>, string> = {
  agency: "agency.txt",
  routes: "routes.txt",
  trips: "trips.txt",
  stops: "stops.txt",
  stopTimes: "stop_times.txt",
};

const SHAPES_FILE = "shapes.txt";
const CALENDAR_FILE = "calendar.txt";
const CALENDAR_DATES_FILE = "calendar_dates.txt";

/** GTFS allows an optional UTF-8 BOM on any file; strip it so the first header parses. */
function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

export function parseCsv(text: string): GtfsRow[] {
  return parse(stripBom(text), {
    columns: true,
    skip_empty_lines: true,
    relax_column_count: true,
    trim: true,
    bom: true,
  }) as GtfsRow[];
}

/** A zip entry's file name, however it's nested or cased: "Feed/STOPS.TXT" is "stops.txt". */
export const basename = (path: string) => path.split("/").pop()!.toLowerCase();

/**
 * Unzip a GTFS archive (as bytes) and parse the tables the transform needs.
 * Filenames are matched case-insensitively and ignore any folder nesting some
 * publishers add. A missing required file throws; `stop_times.txt` and the rest
 * must be present for a feed to yield routes. `calendar` adds the service days,
 * which `timetableFromGtfs` needs and the route catalog doesn't.
 */
export function parseGtfsZip(zip: Uint8Array, options: { calendar?: boolean } = {}): GtfsTables {
  const entries = unzipSync(zip);
  const byBasename = new Map(Object.entries(entries).map(([path, bytes]) => [basename(path), bytes]));

  const read = (file: string): GtfsRow[] => {
    const bytes = byBasename.get(file.toLowerCase());
    if (!bytes) {
      throw new Error(`GTFS feed is missing ${file}`);
    }
    return parseCsv(strFromU8(bytes));
  };

  const routes = read(FILES.routes);
  const needsShapes =
    byBasename.has(SHAPES_FILE) &&
    routes.some((route) => routeTypeFromGtfs(Number(route.route_type)) !== "bus");

  return {
    agency: read(FILES.agency),
    routes,
    trips: read(FILES.trips),
    stops: read(FILES.stops),
    stopTimes: read(FILES.stopTimes),
    ...(needsShapes ? { shapes: read(SHAPES_FILE) } : {}),
    ...(options.calendar && byBasename.has(CALENDAR_FILE) ? { calendar: read(CALENDAR_FILE) } : {}),
    ...(options.calendar && byBasename.has(CALENDAR_DATES_FILE) ? { calendarDates: read(CALENDAR_DATES_FILE) } : {}),
  };
}
