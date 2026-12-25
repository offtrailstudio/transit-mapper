"use client";

import { useMapData } from "../../context/MapDataContext";
import { useSimMode } from "../../context/SimModeContext";
import { mapDetail } from "../../lib/refinedLegs";
import { MapDetail } from "../../lib/types";

const DETAILS: { id: MapDetail; label: string; title: string }[] = [
  { id: "concept", label: "Concept", title: "Draw the map with straight schematic lines" },
  { id: "refined", label: "Refined", title: "Draw the map on real roads and tracks" },
];

/**
 * Switches how the map is drawn: a sketch, or real roads and tracks. Drawing
 * only, since times are the refined ones either way, so it's hidden on the
 * timetable, where it would change nothing.
 */
export function DetailToggle() {
  const { state, dispatch } = useMapData();
  const { viewMode } = useSimMode();
  const detail = mapDetail(state.data);
  if (viewMode === "timetable") {
    return null;
  }

  return (
    <div
      role="radiogroup"
      aria-label="Map drawing"
      className="flex h-8 items-center gap-0.5 rounded-full bg-neutral-900/90 p-1 shadow-lg backdrop-blur"
    >
      {DETAILS.map(({ id, label, title }) => (
        <button
          key={id}
          type="button"
          role="radio"
          aria-checked={detail === id}
          title={title}
          onClick={() => dispatch({ type: "SET_DETAIL", detail: id })}
          className={`flex h-6 items-center rounded-full px-2.5 text-sm font-medium transition ${
            detail === id ? "bg-white text-neutral-900" : "text-white hover:bg-white/20"
          }`}
        >
          {label}
        </button>
      ))}
    </div>
  );
}
