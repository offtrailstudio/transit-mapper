import { expect, it, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import { MapDataProvider, useMapData } from "../../context/MapDataContext";
import { projectsFileFromSingleMap } from "../../lib/projects";
import { EMPTY_MAP_DATA, TransitMapData } from "../../lib/types";

const fitBounds = vi.fn();
const mapRef = { fitBounds };
vi.mock("react-map-gl/mapbox", () => ({ useMap: () => ({ current: mapRef }) }));
const { FrameMap } = await import("./FrameMap");

const VAN: TransitMapData = {
  ...EMPTY_MAP_DATA,
  stops: [
    { id: "a", name: "Tivoli", lng: -73.91, lat: 42.06 },
    { id: "b", name: "Rhinecliff", lng: -73.95, lat: 41.92 },
  ],
};

function Controls() {
  const { dispatch, newProject } = useMapData();
  return (
    <>
      <button onClick={() => newProject(VAN)}>open van</button>
      <button onClick={() => dispatch({ type: "ADD_STOP", lng: 0, lat: 0 })}>add stop</button>
    </>
  );
}

it("frames a map's stops when it opens, and leaves the camera alone after that", () => {
  render(
    <MapDataProvider loadInitial={projectsFileFromSingleMap}>
      <FrameMap />
      <Controls />
    </MapDataProvider>
  );
  act(() => screen.getByText("add stop").click());
  expect(fitBounds).not.toHaveBeenCalled();

  act(() => screen.getByText("open van").click());
  expect(fitBounds).toHaveBeenCalledTimes(1);
  expect(fitBounds.mock.calls[0][0]).toEqual([
    [-73.95, 41.92],
    [-73.91, 42.06],
  ]);
  act(() => screen.getByText("add stop").click());
  expect(fitBounds).toHaveBeenCalledTimes(1);
});
