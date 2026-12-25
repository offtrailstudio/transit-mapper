import { describe, expect, it } from "vitest";
import { encodePolyline, LngLatPair } from "./polyline";
import { buildRouteRuns, refinedRouter } from "./lineGeometry";
import { publishedLegs } from "./refinedLegs";
import { buildRouteScheduleFor } from "./simulation";
import { buildRouteTimetable } from "./timetable";
import { PublishedLeg, Route, Stop, TransitMapData } from "./types";

const STOPS: Stop[] = ["a", "b", "c"].map((id, i) => ({ id, name: id, lng: i / 10, lat: 0 }));

/** A track that bows north between two stops, so it can't be mistaken for the concept line. */
function leg(from: number, to: number, seconds: number, dwellSeconds: number): PublishedLeg {
  const path: LngLatPair[] = [
    [from / 10, 0],
    [(from + to) / 20, 0.02],
    [to / 10, 0],
  ];
  return {
    fromStopId: STOPS[from].id,
    toStopId: STOPS[to].id,
    seconds,
    dwellSeconds,
    path: encodePolyline(path),
  };
}

function route(id: string, stopIds: string[], legs?: PublishedLeg[]): Route {
  return { id, name: id, routeColor: "#f00", routeType: "rail", patterns: [{ id: `${id}-p`, stopIds, legs }] };
}

const LOCAL = route("local", ["a", "b", "c"], [leg(0, 1, 300, 60), leg(1, 2, 420, 0)]);

function map(...routes: Route[]): TransitMapData {
  return { version: 3, title: "", stops: STOPS, routes, detail: "refined" };
}

describe("publishedLegs", () => {
  it("uses the imported track, moving time and hold", () => {
    const legs = publishedLegs(map(LOCAL), LOCAL);
    expect(legs.map((l) => [l?.seconds, l?.dwellSeconds, l?.path?.length])).toEqual([
      [300, 60, 3],
      [420, 0, 3],
    ]);
  });

  it("joins legs over a skipped stop, on the same track", () => {
    const express = route("express", ["a", "c"]);
    const [run] = publishedLegs(map(LOCAL, express), express);
    expect(run?.seconds).toBe(720);
    expect(run?.path).toHaveLength(5);
  });

  it("runs the track backwards for the return direction", () => {
    const back = route("back", ["c", "b", "a"]);
    const legs = publishedLegs(map(LOCAL, back), back);
    expect(legs.map((l) => [l?.seconds, l?.dwellSeconds])).toEqual([
      [420, 60],
      [300, 0],
    ]);
    expect(legs[0]?.path?.[0][0]).toBeCloseTo(0.2);
  });

  it("gives up on a stop dragged away from the track, and on a route with no track", () => {
    const moved = map(LOCAL);
    moved.stops = STOPS.map((stop) => (stop.id === "b" ? { ...stop, lat: 0.05 } : stop));
    expect(publishedLegs(moved, LOCAL)).toEqual([null, null]);
    const sketch = route("sketch", ["a", "b"]);
    expect(publishedLegs(map(sketch), sketch)).toEqual([null]);
  });
});

describe("refined legs through the engine", () => {
  const data = map(LOCAL);
  const legs = new Map([["local", publishedLegs(data, LOCAL)]]);

  it("times the trip by the legs, not by distance over speed", () => {
    expect(buildRouteScheduleFor(data, "local", legs)?.tripSeconds).toBe(300 + 60 + 420);
    expect(buildRouteScheduleFor(data, "local")?.tripSeconds).not.toBe(780);
  });

  it("prints the same times in the timetable", () => {
    const timetable = buildRouteTimetable(data, LOCAL, legs.get("local"));
    expect(timetable?.stops.map((s) => [s.arrivalSec, s.departureSec])).toEqual([
      [0, 0],
      [300, 360],
      [780, 780],
    ]);
  });

  it("draws the real track, and the concept line only where a hop has none", () => {
    const [real] = buildRouteRuns(data, refinedRouter(legs));
    expect(real.coordinates).toHaveLength(5);
    const half = new Map([["local", [legs.get("local")![0], null]]]);
    const [mixed] = buildRouteRuns(data, refinedRouter(half));
    expect(mixed.coordinates).toHaveLength(4);
  });
});
