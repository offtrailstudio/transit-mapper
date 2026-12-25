import { nextRouteColor } from "./colors";
import { DEFAULT_ROUTE_TYPE, defaultHeadwayForRouteType, defaultRouteTypes } from "./lineKinds";
import { primaryStopIds, updatePrimaryStopIds } from "./lines";
import { normalizeMapData } from "./migrate";
import { ResolvedRoute } from "./presets/catalog";
import {
  Departure,
  EMPTY_MAP_DATA,
  LabelOverride,
  MapDetail,
  PublishedLeg,
  Route,
  RouteType,
  Stop,
  TransitMapData,
} from "./types";

export type EditorState = {
  data: TransitMapData;
  activeRouteId: string | null;
};

export const initialEditorState: EditorState = {
  data: EMPTY_MAP_DATA,
  activeRouteId: null,
};

export type Action =
  | { type: "LOAD"; data: TransitMapData }
  | { type: "ADD_ROUTE" }
  | { type: "ADD_CATALOG_ROUTE"; route: ResolvedRoute; merges?: Record<number, string> }
  | { type: "ADD_STOP"; lng: number; lat: number; name?: string; routeId?: string }
  | { type: "ADD_STOP_TO_ROUTE"; routeId: string; stopId: string }
  | { type: "REORDER_STOP"; routeId: string; index: number; direction: "up" | "down" }
  | { type: "REMOVE_STOP"; routeId: string; stopId: string }
  | { type: "DELETE_STOP"; stopId: string }
  | { type: "DELETE_ROUTE"; routeId: string }
  | { type: "SET_ACTIVE_ROUTE"; routeId: string | null }
  | { type: "RENAME_ROUTE"; routeId: string; name: string }
  | { type: "SET_ROUTE_COLOR"; routeId: string; routeColor: string }
  | { type: "TOGGLE_ROUTE_VISIBILITY"; routeId: string }
  | { type: "RENAME_STOP"; stopId: string; name: string }
  | { type: "MOVE_STOP"; stopId: string; lng: number; lat: number }
  | { type: "SET_TITLE"; title: string }
  | { type: "SET_ROUTE_TYPE"; routeId: string; routeType: RouteType }
  | { type: "SET_ROUTE_HEADWAY"; routeId: string; headwayMin: number }
  | { type: "SET_ROUTE_TYPE_SPEED"; routeType: RouteType; speedKmh: number }
  | { type: "SET_ROUTE_DWELL"; routeId: string; dwellSec: number }
  | { type: "SET_DETAIL"; detail: MapDetail }
  | { type: "SET_DEPARTURE"; departure: Departure }
  | { type: "SET_LABEL_OVERRIDE"; stopId: string; override: LabelOverride }
  | { type: "CLEAR_LABEL_OVERRIDE"; stopId: string }
  | { type: "CLEAR_ALL_LABEL_OVERRIDES" };

function createId(): string {
  return crypto.randomUUID();
}

/** Puts the override table back on the map, dropping it entirely when empty. */
function withLabelOverrides(
  state: EditorState,
  overrides: Record<string, LabelOverride>
): EditorState {
  const data = { ...state.data };
  if (Object.keys(overrides).length > 0) {
    data.labelOverrides = overrides;
  } else {
    delete data.labelOverrides;
  }
  return { ...state, data };
}

function updateRoute(routes: Route[], routeId: string, update: (route: Route) => Route): Route[] {
  return routes.map((route) => (route.id === routeId ? update(route) : route));
}

function updateStop(stops: Stop[], stopId: string, update: (stop: Stop) => Stop): Stop[] {
  return stops.map((stop) => (stop.id === stopId ? update(stop) : stop));
}

export function mapReducer(state: EditorState, action: Action): EditorState {
  switch (action.type) {
    case "LOAD": {
      // Defensive: keeps in-memory state honest even if data arrived from a path
      // that skipped normalization.
      return { ...state, data: normalizeMapData(action.data) };
    }

    case "ADD_ROUTE": {
      const newRoute: Route = {
        id: createId(),
        name: `Route ${state.data.routes.length + 1}`,
        routeColor: nextRouteColor(state.data.routes.length),
        routeType: DEFAULT_ROUTE_TYPE,
        headwayMin: defaultHeadwayForRouteType(DEFAULT_ROUTE_TYPE),
        patterns: [{ id: createId(), stopIds: [] }],
      };
      return {
        data: { ...state.data, routes: [...state.data.routes, newRoute] },
        activeRouteId: newRoute.id,
      };
    }

    case "ADD_CATALOG_ROUTE": {
      const merges = action.merges ?? {};
      const existingIds = new Set(state.data.stops.map((p) => p.id));
      // A stop with a valid merge target reuses that station's id instead of
      // minting a duplicate; every other stop becomes a fresh stop.
      const newStops: Stop[] = [];
      const stopIds = action.route.stops.map((stop, index) => {
        const mergeId = merges[index];
        if (mergeId && existingIds.has(mergeId)) {
          return mergeId;
        }
        const newStop: Stop = { id: createId(), name: stop.name, lng: stop.lng, lat: stop.lat };
        newStops.push(newStop);
        return newStop.id;
      });
      const legs = action.route.legs?.map(
        (leg, i): PublishedLeg => ({ ...leg, fromStopId: stopIds[i], toStopId: stopIds[i + 1] })
      );
      const routeType = action.route.routeType ?? DEFAULT_ROUTE_TYPE;
      const newRoute: Route = {
        id: createId(),
        name: action.route.name,
        routeColor: action.route.color ?? nextRouteColor(state.data.routes.length),
        routeType,
        headwayMin: defaultHeadwayForRouteType(routeType),
        patterns: [{ id: createId(), stopIds, ...(legs ? { legs } : {}) }],
      };
      return {
        data: {
          ...state.data,
          stops: [...state.data.stops, ...newStops],
          routes: [...state.data.routes, newRoute],
        },
        activeRouteId: newRoute.id,
      };
    }

    case "ADD_STOP": {
      const newStop: Stop = {
        id: createId(),
        name: action.name ?? `Station ${state.data.stops.length + 1}`,
        lng: action.lng,
        lat: action.lat,
      };
      const stops = [...state.data.stops, newStop];
      // An explicit routeId wins over the expanded route: stops added from a route's
      // own "Add stop" modal must land on that route even if another is expanded.
      const targetRouteId = action.routeId ?? state.activeRouteId;
      const routes = targetRouteId
        ? updateRoute(state.data.routes, targetRouteId, (route) =>
            updatePrimaryStopIds(route, (stopIds) => [...stopIds, newStop.id])
          )
        : state.data.routes;
      return { ...state, data: { ...state.data, stops, routes } };
    }

    case "ADD_STOP_TO_ROUTE": {
      const routes = updateRoute(state.data.routes, action.routeId, (route) =>
        primaryStopIds(route).includes(action.stopId)
          ? route
          : updatePrimaryStopIds(route, (stopIds) => [...stopIds, action.stopId])
      );
      return { ...state, data: { ...state.data, routes } };
    }

    case "REORDER_STOP": {
      const routes = updateRoute(state.data.routes, action.routeId, (route) => {
        const ids = primaryStopIds(route);
        const targetIndex = action.direction === "up" ? action.index - 1 : action.index + 1;
        if (targetIndex < 0 || targetIndex >= ids.length) {
          return route;
        }
        const stopIds = [...ids];
        [stopIds[action.index], stopIds[targetIndex]] = [stopIds[targetIndex], stopIds[action.index]];
        return updatePrimaryStopIds(route, () => stopIds);
      });
      return { ...state, data: { ...state.data, routes } };
    }

    case "REMOVE_STOP": {
      const routes = updateRoute(state.data.routes, action.routeId, (route) =>
        updatePrimaryStopIds(route, (stopIds) => stopIds.filter((id) => id !== action.stopId))
      );
      return { ...state, data: { ...state.data, routes } };
    }

    case "DELETE_STOP": {
      const stops = state.data.stops.filter((stop) => stop.id !== action.stopId);
      // A deleted station leaves *every* pattern of every route — not just the primary.
      const routes = state.data.routes.map((route) => ({
        ...route,
        patterns: route.patterns.map((pattern) => ({
          ...pattern,
          stopIds: pattern.stopIds.filter((id) => id !== action.stopId),
        })),
      }));
      // The stop's label override goes with it, or it lingers in the file
      // forever and would reattach if the id were ever reused.
      const overrides = { ...(state.data.labelOverrides ?? {}) };
      delete overrides[action.stopId];
      return withLabelOverrides({ ...state, data: { ...state.data, stops, routes } }, overrides);
    }

    case "DELETE_ROUTE": {
      const routes = state.data.routes.filter((route) => route.id !== action.routeId);
      return {
        data: { ...state.data, routes },
        activeRouteId: state.activeRouteId === action.routeId ? null : state.activeRouteId,
      };
    }

    case "SET_ACTIVE_ROUTE": {
      return { ...state, activeRouteId: action.routeId };
    }

    case "RENAME_ROUTE": {
      const routes = updateRoute(state.data.routes, action.routeId, (route) => ({
        ...route,
        name: action.name,
      }));
      return { ...state, data: { ...state.data, routes } };
    }

    case "SET_ROUTE_COLOR": {
      const routes = updateRoute(state.data.routes, action.routeId, (route) => ({
        ...route,
        routeColor: action.routeColor,
      }));
      return { ...state, data: { ...state.data, routes } };
    }

    case "TOGGLE_ROUTE_VISIBILITY": {
      const routes = updateRoute(state.data.routes, action.routeId, (route) => ({
        ...route,
        hidden: !route.hidden,
      }));
      return { ...state, data: { ...state.data, routes } };
    }

    case "SET_LABEL_OVERRIDE": {
      const next = { ...(state.data.labelOverrides ?? {}) };
      const merged = { ...next[action.stopId], ...action.override };
      // An override equal to the default is an absence, not an entry — leaving
      // empty objects behind would grow the file and defeat `labelOverrides`
      // being undefined on a map nobody has touched.
      if (!merged.hidden && merged.angle === undefined) {
        delete next[action.stopId];
      } else {
        next[action.stopId] = merged;
      }
      return withLabelOverrides(state, next);
    }

    case "CLEAR_LABEL_OVERRIDE": {
      const next = { ...(state.data.labelOverrides ?? {}) };
      delete next[action.stopId];
      return withLabelOverrides(state, next);
    }

    case "CLEAR_ALL_LABEL_OVERRIDES":
      return withLabelOverrides(state, {});

    case "RENAME_STOP": {
      const stops = updateStop(state.data.stops, action.stopId, (stop) => ({
        ...stop,
        name: action.name,
      }));
      return { ...state, data: { ...state.data, stops } };
    }

    case "MOVE_STOP": {
      const stops = updateStop(state.data.stops, action.stopId, (stop) => ({
        ...stop,
        lng: action.lng,
        lat: action.lat,
      }));
      return { ...state, data: { ...state.data, stops } };
    }

    case "SET_TITLE": {
      return { ...state, data: { ...state.data, title: action.title } };
    }

    case "SET_ROUTE_TYPE": {
      // Switching type re-seeds the headway to that type's default, so a route
      // moved to "ferry" spaces out like a ferry unless the user then tweaks it.
      const routes = updateRoute(state.data.routes, action.routeId, (route) => ({
        ...route,
        routeType: action.routeType,
        headwayMin: defaultHeadwayForRouteType(action.routeType),
      }));
      return { ...state, data: { ...state.data, routes } };
    }

    case "SET_ROUTE_HEADWAY": {
      const routes = updateRoute(state.data.routes, action.routeId, (route) => ({
        ...route,
        headwayMin: action.headwayMin,
      }));
      return { ...state, data: { ...state.data, routes } };
    }

    case "SET_ROUTE_DWELL": {
      const routes = updateRoute(state.data.routes, action.routeId, (route) => ({
        ...route,
        dwellSec: action.dwellSec,
      }));
      return { ...state, data: { ...state.data, routes } };
    }

    case "SET_DETAIL": {
      return { ...state, data: { ...state.data, detail: action.detail } };
    }

    case "SET_DEPARTURE": {
      return { ...state, data: { ...state.data, departure: action.departure } };
    }

    case "SET_ROUTE_TYPE_SPEED": {
      const routeTypes = {
        ...defaultRouteTypes(),
        ...state.data.routeTypes,
        [action.routeType]: { speedKmh: action.speedKmh },
      };
      return { ...state, data: { ...state.data, routeTypes } };
    }

    default:
      return state;
  }
}
