// Public API for @offtrailstudio/transit-mapper: plan transit maps without a
// screen. Everything here is plain data in, plain data out, and runs the same in
// a browser, on a server, or behind an AI tool. The editor that draws all this
// lives in the app that uses it.

// --- The map: stops, routes, and reading saved ones ---
export type {
  TransitMapData,
  Stop,
  Route,
  StopPattern,
  RouteType,
  RouteTypeSettings,
  MapDetail,
  Departure,
  DepartureDay,
  PublishedLeg,
  LabelOverride,
  Trip,
  TripStopTime,
} from "./lib/types";
export { EMPTY_MAP_DATA } from "./lib/types";
export { normalizeMapData, normalizeLabelAngle } from "./lib/migrate";
export { parseTransitMapData, serializeTransitMapData } from "./lib/transitMapFile";
export { primaryStopIds, routeStopIds, updatePrimaryStopIds } from "./lib/lines";
export { getUnassignedStops, getVisibleStops } from "./lib/selectors";
export { findRouteMergeCandidates } from "./lib/presetMerge";
export type { StationMergeCandidate } from "./lib/presetMerge";
export { nextRouteColor } from "./lib/colors";

// --- Transit modes, with their default speeds and frequencies ---
export {
  ROUTE_TYPES,
  DEFAULT_ROUTE_TYPE,
  ROUTE_TYPE_DEFAULTS,
  defaultRouteTypes,
  defaultHeadwayForRouteType,
  speedForRoute,
} from "./lib/lineKinds";

// --- Finding places to put stops ---
export { findPlaces } from "./lib/places";
export type { Place } from "./lib/places";

// --- Real roads, tracks and times ---
// `refineMap` does it all in one call. A UI that shows each road as it arrives
// uses the three steps under it: `roadJobs`, `lookUpRoad`, `refinedLegsFrom`.
export { refineMap, roadJobs, lookUpRoad, refinedLegsFrom } from "./lib/refineMap";
export type { RefinedMap, RefinedRouteStatus, RoadJob, RoadLookup } from "./lib/refineMap";
export {
  NO_REFINED_LEGS,
  followsRoads,
  mapDetail,
  routeDwellSeconds,
  timesOnly,
} from "./lib/refinedLegs";
export type { RefinedLeg, RefinedLegs, RefinedLegsByRoute } from "./lib/refinedLegs";
export { DEFAULT_DEPARTURE } from "./lib/roadRouting";
export { decodePolyline, encodePolyline } from "./lib/polyline";

// --- Changing a plan, and seeing what a change does ---
// `applyPlanChanges` makes a proposed plan; `comparePlans` says what it costs and
// gains. Neither touches the plan it's given.
export {
  addLine,
  applyPlanChanges,
  comparePlans,
  DEFAULT_CONNECTION,
  needsRunningTime,
  Refusal,
  SERVICE_DAYS,
  tripReader,
  tripsOn,
} from "./lib/plan";
export type {
  AppliedChanges,
  ApplyOptions,
  BeforeAfter,
  CompareOptions,
  ChangedConnection,
  ConnectionChange,
  ConnectionRule,
  LineChange,
  LineDaySummary,
  NewLine,
  NewStop,
  NewTrip,
  PlanChange,
  PlanComparison,
  StopChange,
  TripCall,
  VehicleChange,
} from "./lib/plan";

// --- Timetables and moving vehicles ---
export { buildRouteTimetable, secondsToClock, stopIndexAt, tripDepartures } from "./lib/timetable";
export type { RouteTimetable, TimetableStop } from "./lib/timetable";
export {
  buildRouteSchedule,
  buildRouteScheduleFor,
  buildRouteSchedules,
  vehiclePositions,
} from "./lib/simulation";
export type { RouteSchedule, Vehicle } from "./lib/simulation";
export { buildFollowTimeline, followDwellSeconds, sampleFollow } from "./lib/followAlong";
export type { FollowTimeline } from "./lib/followAlong";

// --- Drawing: line geometry, print layout, SVG ---
export { buildRouteRuns, refinedRouter, LINE_WIDTH_PX } from "./lib/lineGeometry";
export {
  computeExportLayout,
  DEFAULT_PRINT_SIZE_ID,
  EXPORT_DPI,
  LABEL_FONT_SIZE_PX,
  PRINT_SIZES,
  STATION_RADIUS_PX,
} from "./lib/exportGeometry";
export type { ExportLayout, GeoBounds, LayoutMode, PrintSize, PrintSizeId } from "./lib/exportGeometry";
export { buildCardSvg, buildExportSvg, buildPreviewSvg } from "./lib/exportSvg";
// Rivers and shores for a schematic map: fetch what's inside `waterBounds(map)` from
// wherever you keep it, and pass it to `computeExportLayout` as `water`.
export { waterBounds } from "./lib/diagram/water";
export type { WaterFeatures } from "./lib/diagram/water";
// The colours a schematic map can be printed on.
export { GROUNDS } from "./lib/diagram/ground";
export type { Ground, GroundId } from "./lib/diagram/ground";

// --- Real networks: search them, add their routes ---
// A `RouteSource` answers searches from a catalog, or from a live feed index
// through the handler in `/gtfs`. The bundled routes are in `/catalog`.
export {
  staticRouteSource,
  remoteRouteSource,
  mobilityDatabaseRouteSource,
  ROUTE_CATALOG_SCHEMA_VERSION,
  groupRoutesByNetwork,
  resolveCatalogRoute,
  resolveRouteMode,
  validateRouteCatalog,
  fetchRouteCatalog,
  upgradeLegacyCatalog,
} from "./lib/presets";
export type {
  RouteSource,
  RouteSummary,
  CatalogRoute,
  CatalogPattern,
  CatalogLeg,
  RouteNetwork,
  CatalogStop,
  RouteNetworkGroup,
  RouteCatalog,
  RouteCatalogManifest,
  ResolvedRoute,
  LegacyRoute,
  LegacyStop,
  LegacyRouteCatalog,
} from "./lib/presets";
