"use client";

import { useMapData } from "../../context/MapDataContext";
import { followsRoads } from "../../lib/refinedLegs";
import { DEFAULT_DEPARTURE } from "../../lib/roadRouting";
import { DepartureDay } from "../../lib/types";

const DAYS: { id: DepartureDay; label: string }[] = [
  { id: "weekday", label: "Weekday" },
  { id: "saturday", label: "Saturday" },
  { id: "sunday", label: "Sunday" },
];

const FIELD =
  "rounded-md border border-neutral-300 bg-white px-2 py-1.5 text-base text-neutral-900 disabled:cursor-not-allowed disabled:opacity-60 dark:border-neutral-700 dark:bg-neutral-900 dark:text-white";

/** When road routes set off, which decides the traffic their drive times assume. */
export function DepartureControl() {
  const { state, dispatch, readOnly } = useMapData();
  if (!state.data.routes.some(followsRoads)) {
    return null;
  }
  const departure = state.data.departure ?? DEFAULT_DEPARTURE;

  return (
    <div>
      <h2 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-neutral-500">
        Departure
      </h2>
      <div className="flex gap-2">
        <select
          aria-label="Departure day"
          value={departure.day}
          disabled={readOnly}
          onChange={(e) =>
            dispatch({
              type: "SET_DEPARTURE",
              departure: { ...departure, day: e.target.value as DepartureDay },
            })
          }
          className={`${FIELD} min-w-0 flex-1`}
        >
          {DAYS.map(({ id, label }) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
        <input
          type="time"
          aria-label="Departure time"
          value={departure.time}
          disabled={readOnly}
          // A cleared time input reports "", which isn't a departure.
          onChange={(e) =>
            e.target.value &&
            dispatch({ type: "SET_DEPARTURE", departure: { ...departure, time: e.target.value } })
          }
          className={FIELD}
        />
      </div>
      <p className="mt-1.5 text-xs text-neutral-500">
        Drive times assume typical traffic for a car leaving then.
      </p>
    </div>
  );
}
