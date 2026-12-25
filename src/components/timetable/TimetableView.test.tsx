import { expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SharedMapProvider } from "../../context/MapDataContext";
import { SimModeProvider, useSimMode } from "../../context/SimModeContext";
import { TransitMapData } from "../../lib/types";

vi.mock("../../context/RefinedRoutesContext", () => ({
  useRefinedRoutes: () => ({ legs: new Map(), statusOf: () => null, retry: () => {} }),
}));
const { TimetableView } = await import("./TimetableView");

const VAN: TransitMapData = {
  version: 3,
  title: "Van",
  departure: { day: "weekday", time: "09:30" },
  stops: [
    { id: "s1", name: "One", lng: 0, lat: 0 },
    { id: "s2", name: "Two", lng: 0.05, lat: 0 },
  ],
  routes: [
    {
      id: "v",
      name: "Van",
      routeColor: "#0f0",
      routeType: "bus",
      headwayMin: 60,
      patterns: [{ id: "vp", stopIds: ["s1", "s2"] }],
    },
  ],
};

function OpenTimetable() {
  const { setViewMode } = useSimMode();
  return <button onClick={() => setViewMode("timetable")}>open</button>;
}

async function firstDeparture(data: TransitMapData) {
  const { unmount } = render(
    <SharedMapProvider id="m1" data={data}>
      <SimModeProvider>
        <OpenTimetable />
        <TimetableView />
      </SimModeProvider>
    </SharedMapProvider>
  );
  await userEvent.click(screen.getByText("open"));
  const value = (screen.getByLabelText("First departure") as HTMLInputElement).value;
  unmount();
  return value;
}

it("starts a road route's timetable at the departure its drive times assume", async () => {
  expect(await firstDeparture(VAN)).toBe("09:30");
  expect(
    await firstDeparture({ ...VAN, routes: [{ ...VAN.routes[0], routeType: "subway" }] })
  ).toBe("00:00");
});
