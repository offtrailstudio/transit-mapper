"use client";

import { useEffect, useRef } from "react";
import { useMap } from "react-map-gl/mapbox";
import { useMapData } from "../../context/MapDataContext";

/** Clear of the pills along the top and the playback bar along the bottom. */
const PADDING_PX = 80;
/** A one-stop or one-street map shouldn't open pressed against the pavement. */
const MAX_ZOOM = 14;

/**
 * Opens each map looking at its own stops. Runs once per map, not on every
 * edit: after that the camera belongs to whoever is panning it. An empty map
 * keeps the default view, and isn't re-framed by its first stop.
 */
export function FrameMap() {
  const { current: map } = useMap();
  const { state, activeProjectId, hydrated } = useMapData();
  const framedId = useRef<string | null>(null);

  useEffect(() => {
    if (!map || !hydrated || framedId.current === activeProjectId) return;
    framedId.current = activeProjectId;
    const { stops } = state.data;
    if (stops.length === 0) return;
    const lngs = stops.map((stop) => stop.lng);
    const lats = stops.map((stop) => stop.lat);
    map.fitBounds(
      [
        [Math.min(...lngs), Math.min(...lats)],
        [Math.max(...lngs), Math.max(...lats)],
      ],
      { padding: PADDING_PX, maxZoom: MAX_ZOOM, duration: 0 }
    );
  }, [map, hydrated, activeProjectId, state.data]);

  return null;
}
