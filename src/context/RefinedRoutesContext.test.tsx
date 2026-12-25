import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { DetailToggle } from "../components/sim/DetailToggle";
import { DepartureControl } from "../components/sidebar/DepartureControl";
import { RouteEditor } from "../components/sidebar/LineEditor";
import { encodePolyline } from "../lib/polyline";
import { projectsFileFromSingleMap, ProjectsFile } from "../lib/projects";
import { Route, TransitMapData } from "../lib/types";
import { EditorConfigProvider } from "./ConfigContext";
import { MapDataProvider, useMapData } from "./MapDataContext";
import { useSimMode, SimModeProvider } from "./SimModeContext";
import { PinModeProvider } from "./PinModeContext";
import { RefinedRoutesProvider, useRefinedRoutes } from "./RefinedRoutesContext";

vi.mock("react-map-gl/mapbox", () => ({ useMap: () => ({}) }));

const VAN: Route = {
  id: "van",
  name: "Van",
  routeColor: "#0a0",
  routeType: "bus",
  headwayMin: 60,
  patterns: [{ id: "p", stopIds: ["a", "b", "c"] }],
};

const MAP: TransitMapData = {
  version: 3,
  title: "Sample",
  stops: ["a", "b", "c"].map((id, i) => ({ id, name: `Stop ${id}`, lng: i / 100, lat: 0 })),
  routes: [VAN],
};

function file(data: TransitMapData): ProjectsFile {
  const single = projectsFileFromSingleMap();
  return { ...single, projects: { [single.activeProjectId]: data } };
}

const ok = () =>
  Response.json({
    code: "Ok",
    routes: [
      {
        geometry: encodePolyline([[0, 0], [0.01, 0], [0.02, 0]]),
        legs: [
          { duration: 300, annotation: { distance: [1] } },
          { duration: 420, annotation: { distance: [1] } },
        ],
      },
    ],
    waypoints: [{ distance: 1 }, { distance: 200 }, { distance: 1 }],
  });

/** Whether the van would be drawn on its road, as LinesLayer decides it. */
function Drawn() {
  const leg = useRefinedRoutes().legs.get("van")?.[0];
  const { setViewMode } = useSimMode();
  return (
    <>
      <p>drawn on {leg?.path ? "the road" : "a straight line"}</p>
      <button onClick={() => setViewMode("timetable")}>timetable</button>
    </>
  );
}

function Editor() {
  const { state } = useMapData();
  return state.data.routes[0] ? <RouteEditor route={state.data.routes[0]} /> : null;
}

function setup(persist = vi.fn()) {
  render(
    <EditorConfigProvider config={{ mapboxToken: "pk.test" }}>
      <MapDataProvider loadInitial={() => file(MAP)} persist={persist}>
        <RefinedRoutesProvider>
          <SimModeProvider>
            <PinModeProvider>
              <DetailToggle />
              <DepartureControl />
              <Editor />
              <Drawn />
            </PinModeProvider>
          </SimModeProvider>
        </RefinedRoutesProvider>
      </MapDataProvider>
    </EditorConfigProvider>
  );
  return persist;
}

describe("refined times", () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    fetchMock.mockReset().mockImplementation(async () => ok());
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("times a concept map for real, and the switch only changes the drawing", async () => {
    setup();
    const user = userEvent.setup();
    expect(screen.getByRole("radio", { name: "Concept" })).toBeChecked();
    expect(await screen.findByText(/^13 min ·/)).toBeInTheDocument();
    const total = screen.getByText(/^13 min ·/).textContent;
    expect(screen.getByText("drawn on a straight line")).toBeInTheDocument();

    await user.click(screen.getByRole("radio", { name: "Refined" }));
    expect(screen.getByText("drawn on the road")).toBeInTheDocument();
    expect(screen.getByText(/^13 min ·/).textContent).toBe(total);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await user.click(screen.getByText("timetable"));
    expect(screen.queryByRole("radio", { name: "Refined" })).toBeNull();
  });

  it("shows leg times and a total that includes boarding", async () => {
    const persist = setup();
    const user = userEvent.setup();
    // 5 + 7 min driving, plus the default half minute at the one stop on the way.
    expect(await screen.findByText(/^13 min ·/)).toBeInTheDocument();
    expect(screen.getByText(/^5 min ·/)).toBeInTheDocument();
    expect(screen.getByText(/Stop b is 200 m from the nearest road/)).toBeInTheDocument();

    const boarding = screen.getByLabelText("Minutes at each stop");
    await user.clear(boarding);
    await user.type(boarding, "3");
    expect(await screen.findByText(/^15 min ·/)).toBeInTheDocument();
    // Boarding time is ours to add; it isn't a reason to ask for the road again.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // Routing results stay in memory: nothing saved carries the geometry.
    expect(JSON.stringify(persist.mock.calls.at(-1))).not.toContain("legs");
  });

  it("asks again for a new departure, and says why a lookup failed", async () => {
    setup();
    const user = userEvent.setup();
    await screen.findByText(/^13 min ·/);
    fetchMock.mockImplementation(async () => Response.json({ message: "no" }, { status: 429 }));
    await user.selectOptions(screen.getByLabelText("Departure day"), "saturday");
    expect(await screen.findByRole("alert")).toHaveTextContent(/Too many road lookups/);
    fetchMock.mockImplementation(async () => ok());
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(await screen.findByText(/^13 min ·/)).toBeInTheDocument();
  });
});
