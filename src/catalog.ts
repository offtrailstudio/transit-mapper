/**
 * The routes that ship with the package, as their own entry
 * (`@offtrailstudio/transit-mapper/catalog`) so nobody downloads 64 routes to
 * read a timetable. Import it lazily from a client.
 */
import { BUNDLED_ROUTE_CATALOG } from "./lib/presets/bundled";
import { staticRouteSource, type RouteSource } from "./lib/presets/routeSource";

export { BUNDLED_ROUTES, BUNDLED_ROUTE_CATALOG } from "./lib/presets/bundled";
export { BUNDLED_NETWORKS } from "./lib/presets/groups";

/** The bundled catalog as a searchable source. */
export const DEFAULT_ROUTE_SOURCE: RouteSource = staticRouteSource(BUNDLED_ROUTE_CATALOG);
