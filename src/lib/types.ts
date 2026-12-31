import { defaultRouteTypes } from "./lineKinds";

export type Stop = {
  id: string;
  name: string;
  lng: number;
  lat: number;
};

/** The transit modes a route can be, used to look up its travel speed. */
export type RouteType = "bus" | "tram" | "subway" | "ferry" | "rail" | "hsr";

/** Per-type simulation settings, edited once per project and shared by every route of that routeType. */
export type RouteTypeSettings = {
  /** Average travel speed in km/h, including cruising between stops. */
  speedKmh: number;
};

/**
 * How literally the map is drawn. `concept` is the sketch: straight schematic
 * lines. `refined` follows real roads or published tracks. Drawing only: times
 * are the refined ones either way.
 */
export type MapDetail = "concept" | "refined";

export type DepartureDay = "weekday" | "saturday" | "sunday";

/** When a map's road routes set off, which decides the traffic they meet. */
export type Departure = {
  day: DepartureDay;
  /** Local time at the route, "HH:MM". */
  time: string;
};

/**
 * One stop-to-stop hop of a real, published trip (GTFS `shapes.txt` +
 * `stop_times.txt`), kept with the pattern it was imported on. It names both
 * stops rather than relying on position, so reordering or removing stops can
 * never attach a track or a time to the wrong pair.
 */
export type PublishedLeg = {
  fromStopId: string;
  toStopId: string;
  /** Moving time: arrival at `toStopId` minus departure from `fromStopId`. */
  seconds: number;
  /** Scheduled hold at `toStopId` before the next leg; 0 at the terminus. */
  dwellSeconds: number;
  /** Encoded polyline (see `polyline.ts`) of the track between the two. */
  path: string;
};

/**
 * One ordered stop sequence a route runs — the GTFS "trip pattern" (a stop_times
 * ordering) concept. A route (GTFS route) owns at least one; more than one models
 * branches, short-turns, or direction variants. Editing targets the first.
 */
export type StopPattern = {
  id: string;
  /** Optional human label for the variant (GTFS trip_headsign-ish), e.g. "via Airport". */
  name?: string;
  /** Ordered stop IDs — the sequence of stops along this pattern. */
  stopIds: string[];
  /** The published trip this pattern was imported from. Absent on hand-drawn patterns. */
  legs?: PublishedLeg[];
};

/** One stop of a {@link Trip}, in seconds after the trip sets off (GTFS `stop_times`). */
export type TripStopTime = { stopId: string; arrivalSec: number; departureSec: number };

/**
 * One scheduled departure (GTFS `trip`), with `service_id` reduced to the kinds
 * of day it runs on.
 */
export type Trip = {
  id: string;
  /** Which of the route's patterns it runs. */
  patternId: string;
  days: DepartureDay[];
  /** When it leaves its first stop, in seconds after midnight. Past 86400 for a trip after midnight. */
  departureSec: number;
  /**
   * Its own time at every stop of its pattern, in order. Absent = the route's own
   * running time. It names the stops, so if the pattern has since been edited the
   * two no longer match and the route's running time is used instead.
   */
  stopTimes?: TripStopTime[];
};

/**
 * A branded transit route — GTFS `route`. `routeType` maps to GTFS `route_type`,
 * `routeColor` to `route_color`, `headwayMin` to a `frequencies.txt` headway. The
 * ordered stop sequences live in `patterns` (GTFS trips/patterns), never on the
 * route directly — resolve them via `primaryStopIds`/`routeStopIds` in `lines.ts`.
 */
export type Route = {
  id: string;
  name: string;
  routeColor: string;
  /** Which transit type this route is; its speed lives in `TransitMapData.routeTypes`, not here. */
  routeType?: RouteType;
  /** Minutes between departures. Per-route (the density dial), seeded from the type on adoption. */
  headwayMin?: number;
  /** Seconds a refined road route holds at each stop for boarding. Absent = `DWELL_SECONDS`. */
  dwellSec?: number;
  /** When true, the route is temporarily hidden from the live map (and simulation). Absent = visible. */
  hidden?: boolean;
  /** The route's stop sequences (GTFS route ⟶ trip patterns). Always ≥ 1 after `normalizeMapData`. */
  patterns: StopPattern[];
  /**
   * Its departures, when each one is known. Absent = no set times: it runs every
   * `headwayMin`. Empty = it has a timetable with nothing left on it.
   */
  trips?: Trip[];
};

/**
 * A hand-made decision about one stop's printed label, overriding the automatic
 * placer. Kept on the map (not in print settings) because it has to survive a
 * reload, sync to the cloud, and sit under undo/redo — someone who hand-placed
 * forty labels and lost them on refresh would not come back.
 */
export type LabelOverride = {
  /** Print the dot but not the name. The stop is still drawn — just smaller. */
  hidden?: boolean;
  /**
   * Which way round the dot the name sits, as a compass bearing: 0 is straight
   * up, 90 due right, clockwise, snapped to 45°. The text rotates with it so it
   * reads radially out of the stop — see `placeAtAngle`.
   */
  angle?: number;
};

export type TransitMapData = {
  version: 3;
  title: string;
  stops: Stop[];
  routes: Route[];
  /** Editable speed table shared across the project. `normalizeMapData` guarantees it's present. */
  routeTypes?: Record<RouteType, RouteTypeSettings>;
  /** Absent = `concept`, which is every map saved before the refined mode existed. */
  detail?: MapDetail;
  /** Absent = `DEFAULT_DEPARTURE`. Only read by road routes. */
  departure?: Departure;
  /** Per-stop print-label overrides, keyed by stop id. Absent until someone edits one. */
  labelOverrides?: Record<string, LabelOverride>;
};

export const EMPTY_MAP_DATA: TransitMapData = {
  version: 3,
  title: "",
  stops: [],
  routes: [],
  routeTypes: defaultRouteTypes(),
};
