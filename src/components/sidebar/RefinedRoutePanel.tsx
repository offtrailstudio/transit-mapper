"use client";

import { useState } from "react";
import { useMapData } from "../../context/MapDataContext";
import { RefinedRouteStatus, useRefinedRoutes } from "../../context/RefinedRoutesContext";
import { DEFAULT_ROUTE_TYPE, ROUTE_TYPE_DEFAULTS, ROUTE_TYPES, speedForRoute } from "../../lib/lineKinds";
import { followsRoads, routeDwellSeconds } from "../../lib/refinedLegs";
import { buildRouteSchedule } from "../../lib/simulation";
import { Route, RouteType } from "../../lib/types";

const METERS_PER_MILE = 1609.344;
const FIELD =
  "rounded-md border border-neutral-300 bg-white px-2 py-1 text-base text-neutral-900 disabled:cursor-not-allowed disabled:opacity-60 dark:border-neutral-700 dark:bg-neutral-900 dark:text-white";
const LABEL = "text-xs font-semibold uppercase tracking-wide text-neutral-500";
const NOTE = "text-xs text-neutral-500";

/** "6 min", "1 hr 5 min" — never "0 min" for a hop that takes some time. */
export function minutesLabel(seconds: number): string {
  const minutes = Math.max(seconds > 0 ? 1 : 0, Math.round(seconds / 60));
  if (minutes < 60) return `${minutes} min`;
  const rest = minutes % 60;
  return `${Math.floor(minutes / 60)} hr${rest ? ` ${rest} min` : ""}`;
}

export function milesLabel(meters: number): string {
  return `${(meters / METERS_PER_MILE).toFixed(1)} mi`;
}

/**
 * The route's running time and what it rests on, above its stop list. Says where
 * the numbers come from every time, because a drive estimate, a timetable and a
 * fallback guess all look alike once they're minutes.
 */
export function RefinedRoutePanel({ route }: { route: Route }) {
  const { state, dispatch, readOnly } = useMapData();
  const { legs, statusOf, retry } = useRefinedRoutes();

  const status = statusOf(route.id);
  const routeLegs = legs.get(route.id);
  const stopsById = new Map(state.data.stops.map((stop) => [stop.id, stop]));
  // The same engine the vehicles and timetable run on, so the total can't differ.
  const schedule = routeLegs
    ? buildRouteSchedule(route, stopsById, speedForRoute(state.data, route), [], routeLegs)
    : null;
  // Measured along the real road or track. The schedule's own length is the
  // drawn line's, which on a concept map is a sketch.
  const meters = routeLegs?.every((leg) => leg !== null)
    ? routeLegs.reduce((sum, leg) => sum + (leg?.meters ?? 0), 0)
    : null;

  return (
    <div className="space-y-3">
      <div className="flex gap-3">
        <label className="flex min-w-0 flex-1 flex-col gap-1">
          <span className={LABEL}>Type</span>
          <select
            value={route.routeType ?? DEFAULT_ROUTE_TYPE}
            disabled={readOnly}
            onChange={(e) =>
              dispatch({
                type: "SET_ROUTE_TYPE",
                routeId: route.id,
                routeType: e.target.value as RouteType,
              })
            }
            className={FIELD}
          >
            {ROUTE_TYPES.map((routeType) => (
              <option key={routeType} value={routeType}>
                {ROUTE_TYPE_DEFAULTS[routeType].label}
              </option>
            ))}
          </select>
        </label>
        {followsRoads(route) && (
          <label className="flex flex-col gap-1">
            <span className={LABEL}>Boarding</span>
            <span className="flex items-center gap-1.5">
              <BoardingField
                key={route.id}
                seconds={routeDwellSeconds(route)}
                disabled={readOnly}
                onCommit={(dwellSec) => dispatch({ type: "SET_ROUTE_DWELL", routeId: route.id, dwellSec })}
              />
              <span className="text-sm text-neutral-500">min</span>
            </span>
          </label>
        )}
      </div>

      {schedule && status?.kind !== "missing" && (
        <p className="text-base font-medium text-neutral-900 dark:text-white">
          {minutesLabel(schedule.tripSeconds)}
          {meters !== null && ` · ${milesLabel(meters)}`}
        </p>
      )}
      {status && (
        <StatusNote
          status={status}
          stopName={(id) => stopsById.get(id)?.name || "A stop"}
          onRetry={retry}
        />
      )}
    </div>
  );
}

function StatusNote({
  status,
  stopName,
  onRetry,
}: {
  status: RefinedRouteStatus;
  stopName: (id: string) => string;
  onRetry: () => void;
}) {
  switch (status.kind) {
    case "loading":
      return <p className={NOTE}>Finding the roads…</p>;
    case "error":
      return (
        <p role="alert" className="text-xs text-red-600 dark:text-red-400">
          {status.message}{" "}
          <button type="button" onClick={onRetry} className="font-medium underline">
            Try again
          </button>
        </p>
      );
    case "road":
      return (
        <>
          <p className={NOTE}>One way, driving estimate plus boarding at each stop along the way.</p>
          {status.farStops.map(({ stopId, meters }) => (
            <p key={stopId} className="text-xs text-amber-700 dark:text-amber-400">
              {stopName(stopId)} is {Math.round(meters / 10) * 10} m from the nearest road.
            </p>
          ))}
        </>
      );
    case "published":
      return <p className={NOTE}>One way, from the published timetable.</p>;
    case "partial":
      return (
        <p className={NOTE}>
          Some hops have no published time, so those use an average speed and are drawn straight.
        </p>
      );
    case "missing":
      return (
        <p className={NOTE}>
          No published times for this route, so it runs at an average speed. Add it from a real
          network to get its track and timetable, or set its type to Bus to follow roads.
        </p>
      );
  }
}

/** Minutes with halves, holding its own text while it's being retyped. */
function BoardingField({
  seconds,
  disabled,
  onCommit,
}: {
  seconds: number;
  disabled: boolean;
  onCommit: (seconds: number) => void;
}) {
  const [text, setText] = useState(String(seconds / 60));
  const [lastSeconds, setLastSeconds] = useState(seconds);
  if (seconds !== lastSeconds) {
    setLastSeconds(seconds);
    // Undo, or another copy of this field: follow it unless it's what we typed.
    if (Number(text) * 60 !== seconds) setText(String(seconds / 60));
  }
  const parse = (value: string) => {
    const minutes = Number(value);
    return value.trim() !== "" && Number.isFinite(minutes) && minutes >= 0 ? minutes * 60 : null;
  };

  return (
    <input
      type="number"
      min={0}
      step={0.5}
      value={text}
      disabled={disabled}
      aria-label="Minutes at each stop"
      className={`${FIELD} w-16`}
      onChange={(e) => {
        setText(e.target.value);
        const next = parse(e.target.value);
        if (next !== null) onCommit(next);
      }}
      onBlur={() => {
        if (parse(text) === null) setText(String(seconds / 60));
      }}
    />
  );
}
