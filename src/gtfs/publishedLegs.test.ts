import { describe, expect, it } from "vitest";
import { decodePolyline, LngLatPair } from "../lib/polyline";
import { staticRouteSource, validateRouteCatalog } from "../lib/presets";
import type { GtfsTables } from "./parse";
import { gtfsSeconds, legsFromTrip } from "./publishedLegs";
import { transformGtfs } from "./transform";

describe("gtfsSeconds", () => {
  it("reads times past midnight and rejects blanks", () => {
    expect(gtfsSeconds("25:01:30")).toBe(90090);
    expect(gtfsSeconds("")).toBeNaN();
  });
});

describe("legsFromTrip", () => {
  it("keeps stops in travel order on a line that doubles back past them", () => {
    // Out east and back along almost the same track; the last stop sits beside the first.
    const shape: LngLatPair[] = [
      [0, 0],
      [0.05, 0],
      [0.1, 0],
      [0.05, 0.0001],
      [0, 0.0001],
    ];
    const trip = [0, 600, 1200].map((t, i) => ({ stopId: `s${i}`, arrival: t, departure: t }));
    const legs = legsFromTrip(trip, [[0, 0.00005], [0.1, 0], [0, 0.00005]], shape)!;
    const ends = legs.map((leg) => decodePolyline(leg.path)).map((p) => [p[0][0], p.at(-1)![0]]);
    expect(ends).toEqual([
      [0, 0.1],
      [0.1, 0],
    ]);
  });

  it("refuses a trip with an untimed stop", () => {
    const trip = [0, Number.NaN, 1200].map((t, i) => ({ stopId: `s${i}`, arrival: t, departure: t }));
    expect(legsFromTrip(trip, [[0, 0], [0.1, 0], [0.2, 0]], undefined)).toBeUndefined();
  });
});

function feed(routeType: string): GtfsTables {
  const trip = (id: string, minutes: number) => [
    { trip_id: id, stop_id: "a", stop_sequence: "1", arrival_time: "08:00:00", departure_time: "08:00:00" },
    { trip_id: id, stop_id: "b", stop_sequence: "2", arrival_time: "08:05:00", departure_time: "08:06:00" },
    {
      trip_id: id,
      stop_id: "c",
      stop_sequence: "3",
      arrival_time: `08:${minutes}:00`,
      departure_time: `08:${minutes}:00`,
    },
  ];
  return {
    agency: [{ agency_id: "x", agency_name: "X" }],
    routes: [{ route_id: "r", agency_id: "x", route_long_name: "R", route_type: routeType }],
    trips: ["fast", "typical", "slow"].map((id) => ({ route_id: "r", trip_id: id, shape_id: "s" })),
    stops: ["a", "b", "c"].map((id, i) => ({
      stop_id: id,
      stop_name: id,
      stop_lon: String(i / 10),
      stop_lat: "0",
    })),
    stopTimes: [...trip("slow", 40), ...trip("fast", 12), ...trip("typical", 20)],
    shapes: [
      { shape_id: "s", shape_pt_lon: "0.2", shape_pt_lat: "0", shape_pt_sequence: "4" },
      { shape_id: "s", shape_pt_lon: "0", shape_pt_lat: "0", shape_pt_sequence: "1" },
      { shape_id: "s", shape_pt_lon: "0.05", shape_pt_lat: "0.03", shape_pt_sequence: "2" },
      { shape_id: "s", shape_pt_lon: "0.1", shape_pt_lat: "0", shape_pt_sequence: "3" },
    ],
  };
}

describe("transformGtfs legs", () => {
  it("carries the median trip's times and track all the way to a resolved route", async () => {
    const catalog = validateRouteCatalog({ schemaVersion: 2, ...transformGtfs(feed("2")) });
    const resolved = await staticRouteSource(catalog).resolve("r");
    expect(resolved.legs?.map(({ seconds, dwellSeconds }) => [seconds, dwellSeconds])).toEqual([
      [300, 60],
      [840, 0],
    ]);
    expect(decodePolyline(resolved.legs![0].path)).toEqual([
      [0, 0],
      [0.05, 0.03],
      [0.1, 0],
    ]);
  });

  it("leaves bus routes to live road routing", () => {
    expect(transformGtfs(feed("3")).routes[0].patterns[0].legs).toBeUndefined();
  });
});
