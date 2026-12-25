import { expect, it, vi } from "vitest";
import { encodePolyline } from "./polyline";
import { refineMap } from "./refineMap";
import { buildRouteTimetable } from "./timetable";
import { Route, TransitMapData } from "./types";

const bus = (id: string, stopIds: string[]): Route => ({
  id,
  name: id,
  routeColor: "#0a0",
  routeType: "bus",
  dwellSec: 60,
  patterns: [{ id: `${id}-p`, stopIds }],
});

const DATA: TransitMapData = {
  version: 3,
  title: "Sample",
  stops: ["a", "b", "c"].map((id, i) => ({ id, name: `Stop ${id}`, lng: i / 100, lat: 0 })),
  routes: [bus("van", ["a", "b", "c"]), bus("same", ["a", "b", "c"]), bus("stuck", ["c", "a"])],
};

it("times every route in one call, and one failed road doesn't sink the rest", async () => {
  const fetchImpl = vi.fn<typeof fetch>(async (url) =>
    String(url).includes("0.020000,0.000000;0.000000")
      ? Response.json({ code: "NoRoute" })
      : Response.json({
          code: "Ok",
          routes: [
            {
              geometry: encodePolyline([[0, 0], [0.01, 0], [0.02, 0]]),
              legs: [300, 420].map((duration) => ({ duration, annotation: { distance: [1] } })),
            },
          ],
          waypoints: [{ distance: 1 }, { distance: 200 }, { distance: 1 }],
        })
  );
  const { legs, statuses } = await refineMap(DATA, { token: "pk.test", fetchImpl });

  // 5 + 7 minutes of driving, plus a minute's boarding at the stop on the way.
  expect(buildRouteTimetable(DATA, DATA.routes[0], legs.get("van"))?.tripSeconds).toBe(780);
  expect(statuses.get("van")).toEqual({ kind: "road", farStops: [{ stopId: "b", meters: 200 }] });
  expect(statuses.get("stuck")).toMatchObject({ kind: "error", message: /No road connects/ });
  // Two routes over the same stops are one question.
  expect(fetchImpl).toHaveBeenCalledTimes(2);
});
