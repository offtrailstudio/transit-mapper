import {
  DEFAULT_ROUTE_TYPE,
  defaultHeadwayForRouteType,
  defaultRouteTypes,
} from "./lineKinds";
import {
  Departure,
  DepartureDay,
  LabelOverride,
  RouteType,
  RouteTypeSettings,
  Stop,
  StopPattern,
  TransitMapData,
  Trip,
  TripStopTime,
} from "./types";

/**
 * The shapes older stored maps could have. Before the GTFS rename (#10) the
 * model used `points`/`lines` with `color`/`kind`/`frequencyMin`/`lineTypes`;
 * before #9 a route carried a bare `stopIds` instead of `patterns`. A blob can
 * predate any of these, so we read from both the old and new field names.
 */
type LegacyMapData = TransitMapData & {
  points?: Stop[];
  lines?: LegacyRoute[];
  lineTypes?: Record<string, RouteTypeSettings>;
};

type LegacyRoute = {
  id: string;
  name: string;
  routeColor?: string;
  color?: string;
  routeType?: RouteType;
  kind?: RouteType;
  headwayMin?: number;
  frequencyMin?: number;
  dwellSec?: number;
  hidden?: boolean;
  patterns?: StopPattern[];
  stopIds?: string[];
  trips?: Trip[];
};

/**
 * Brings a parsed map up to the current shape so nothing downstream ever sees a
 * route without a routeType/frequency/pattern or a project without a speed table.
 * Idempotent: current data with everything filled passes through unchanged in
 * value. Tolerates and upgrades every earlier shape.
 *
 * - v2 added the simulation params (`routeType`, `headwayMin`, `routeTypes`).
 * - #9 moved each route's `stopIds` into a `patterns` array (GTFS route ⟶ trip
 *   patterns), so a route can carry more than one stop sequence.
 * - #10 renamed the model to GTFS vocabulary: `points`→`stops`, `lines`→`routes`,
 *   `color`→`routeColor`, `kind`→`routeType`, `frequencyMin`→`headwayMin`,
 *   `lineTypes`→`routeTypes`. A map saved before this has none of the new field
 *   names, so reading `data.routes` directly would throw on `.map`.
 *
 * Each is backfilled the same way `title` was when it was introduced, rather
 * than failing older data.
 */
export function normalizeMapData(data: TransitMapData): TransitMapData {
  const legacy = data as LegacyMapData;
  const seededTypes = defaultRouteTypes();
  const routeTypes = { ...seededTypes, ...(legacy.routeTypes ?? legacy.lineTypes ?? {}) };

  const stops: Stop[] = Array.isArray(legacy.stops)
    ? legacy.stops
    : Array.isArray(legacy.points)
      ? legacy.points
      : [];

  const legacyRoutes: LegacyRoute[] = Array.isArray(legacy.routes)
    ? (legacy.routes as LegacyRoute[])
    : Array.isArray(legacy.lines)
      ? legacy.lines
      : [];

  const routes = legacyRoutes.map((route) => {
    const routeType: RouteType = route.routeType ?? route.kind ?? DEFAULT_ROUTE_TYPE;
    // Keep existing patterns; otherwise wrap the legacy `stopIds` (or nothing)
    // in a single primary pattern. Never emit a route without a pattern.
    const patterns: StopPattern[] =
      Array.isArray(route.patterns) && route.patterns.length > 0
        ? route.patterns
        : [{ id: crypto.randomUUID(), stopIds: Array.isArray(route.stopIds) ? route.stopIds : [] }];
    return {
      id: route.id,
      name: route.name,
      routeColor: route.routeColor ?? route.color ?? "#888888",
      routeType,
      headwayMin:
        typeof route.headwayMin === "number"
          ? route.headwayMin
          : typeof route.frequencyMin === "number"
            ? route.frequencyMin
            : defaultHeadwayForRouteType(routeType),
      ...(typeof route.dwellSec === "number" && route.dwellSec >= 0 ? { dwellSec: route.dwellSec } : {}),
      ...(route.hidden ? { hidden: true } : {}),
      patterns,
      ...(Array.isArray(route.trips) ? { trips: normalizeTrips(route.trips, patterns) } : {}),
    };
  });

  // Label overrides arrived after v3, so older maps simply don't have them —
  // backfilled the same way `title` was, rather than failing the load. Entries
  // for stops that no longer exist are dropped: a deleted stop's override would
  // otherwise linger in the file forever and reattach if the id were reused.
  const stopIds = new Set(stops.map((stop) => stop.id));
  const labelOverrides = normalizeLabelOverrides(legacy.labelOverrides, stopIds);

  return {
    version: 3,
    title: data.title ?? "",
    stops,
    routes,
    routeTypes,
    ...(data.detail === "refined" ? { detail: "refined" as const } : {}),
    ...(isDeparture(data.departure) ? { departure: data.departure } : {}),
    ...(labelOverrides ? { labelOverrides } : {}),
  };
}

const isDay = (raw: unknown): raw is DepartureDay =>
  raw === "weekday" || raw === "saturday" || raw === "sunday";

const isSeconds = (raw: unknown): raw is number => typeof raw === "number" && Number.isFinite(raw) && raw >= 0;

/** Keeps the trips that can be read: a known pattern, a time, and at least one kind of day. */
function normalizeTrips(raw: unknown[], patterns: StopPattern[]): Trip[] {
  const patternIds = new Set(patterns.map((pattern) => pattern.id));
  return raw.flatMap((value) => {
    if (!value || typeof value !== "object") return [];
    const { id, patternId, days, departureSec, stopTimes } = value as Partial<Trip>;
    const kept = Array.isArray(days) ? days.filter(isDay) : [];
    if (typeof id !== "string" || !patternIds.has(patternId ?? "") || !isSeconds(departureSec) || !kept.length) {
      return [];
    }
    return {
      id,
      patternId: patternId!,
      days: kept,
      departureSec,
      ...(Array.isArray(stopTimes) && stopTimes.every(isStopTime) ? { stopTimes } : {}),
    };
  });
}

function isStopTime(raw: unknown): raw is TripStopTime {
  if (!raw || typeof raw !== "object") return false;
  const { stopId, arrivalSec, departureSec } = raw as Partial<TripStopTime>;
  return typeof stopId === "string" && isSeconds(arrivalSec) && isSeconds(departureSec) && departureSec >= arrivalSec;
}

function isDeparture(raw: unknown): raw is Departure {
  if (!raw || typeof raw !== "object") return false;
  const { day, time } = raw as Partial<Departure>;
  return (
    (day === "weekday" || day === "saturday" || day === "sunday") &&
    typeof time === "string" &&
    /^([01]\d|2[0-3]):[0-5]\d$/.test(time)
  );
}

/** Keeps only well-formed overrides for stops that still exist. */
function normalizeLabelOverrides(
  raw: unknown,
  stopIds: Set<string>
): Record<string, LabelOverride> | undefined {
  if (!raw || typeof raw !== "object") return undefined;

  const cleaned: Record<string, LabelOverride> = {};
  for (const [stopId, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!stopIds.has(stopId) || !value || typeof value !== "object") continue;
    const { hidden, angle } = value as LabelOverride;
    const override: LabelOverride = {};
    if (hidden === true) override.hidden = true;
    if (typeof angle === "number" && Number.isFinite(angle)) {
      override.angle = normalizeLabelAngle(angle);
    }
    // An override that says nothing is just noise in the file.
    if (Object.keys(override).length > 0) cleaned[stopId] = override;
  }
  return Object.keys(cleaned).length > 0 ? cleaned : undefined;
}

/** Snaps to one of the eight slots the placer uses, in [0, 360). */
export function normalizeLabelAngle(angle: number): number {
  return ((Math.round(angle / 45) * 45) % 360 + 360) % 360;
}
