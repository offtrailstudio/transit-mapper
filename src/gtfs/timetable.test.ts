import { describe, expect, it } from "vitest";
import type { GtfsTables } from "./parse";
import { servicesOn } from "./serviceDates";
import { timetableFromGtfs } from "./timetable";

const call = (trip_id: string, stop_id: string, seq: number, time: string, leaves = time) => ({
  trip_id,
  stop_id,
  stop_sequence: String(seq),
  arrival_time: time,
  departure_time: leaves,
});

function feed(): GtfsTables {
  return {
    agency: [{ agency_id: "1", agency_name: "County" }],
    routes: [
      { route_id: "K", route_short_name: "KPL", route_type: "3", route_color: "0055AA" },
      { route_id: "Z", route_short_name: "Z", route_type: "3" },
    ],
    stops: [
      { stop_id: "a", stop_name: "Plaza", stop_lon: "-74.02", stop_lat: "41.93" },
      { stop_id: "b", stop_name: "Corner", stop_lon: "-74.00", stop_lat: "41.93" },
      { stop_id: "c", stop_name: "Station", stop_lon: "-73.94", stop_lat: "41.93" },
    ],
    trips: [
      { route_id: "K", service_id: "WK", trip_id: "1" },
      { route_id: "K", service_id: "WE", trip_id: "2" },
      { route_id: "K", service_id: "WE", trip_id: "3" },
      { route_id: "Z", service_id: "OLD", trip_id: "4" },
    ],
    stopTimes: [
      call("1", "c", 3, "08:40:00"),
      call("1", "a", 1, "07:55:00", "08:00:00"),
      // A minor stop with no time of its own, a quarter of the way along.
      call("1", "b", 2, ""),
      call("2", "a", 1, "09:00:00"),
      call("2", "c", 2, "09:40:00"),
      call("3", "c", 1, "24:10:00"),
      call("3", "a", 2, "24:50:00"),
      call("4", "a", 1, "09:00:00"),
      call("4", "b", 2, "09:10:00"),
    ],
    calendar: [
      { service_id: "WK", monday: "1", tuesday: "1", wednesday: "1", thursday: "1", friday: "1", saturday: "0", sunday: "0", start_date: "20260901", end_date: "20261231" },
      { service_id: "WE", monday: "0", tuesday: "0", wednesday: "0", thursday: "0", friday: "0", saturday: "1", sunday: "1", start_date: "20260901", end_date: "20261231" },
      { service_id: "OLD", monday: "1", tuesday: "1", wednesday: "1", thursday: "1", friday: "1", saturday: "1", sunday: "1", start_date: "20250901", end_date: "20251231" },
    ],
    calendarDates: [
      { service_id: "WK", date: "20261225", exception_type: "2" },
      { service_id: "WE", date: "20261225", exception_type: "1" },
    ],
  };
}

const DATES = { weekday: "20261202", saturday: "20261205", sunday: "20261206" };

describe("servicesOn", () => {
  it("follows the week, the dates it's valid, and that day's exceptions", () => {
    expect([...servicesOn(feed(), "20261202")]).toEqual(["WK"]);
    expect([...servicesOn(feed(), "20261225")]).toEqual(["WE"]);
    expect([...servicesOn(feed(), "20270106")]).toEqual([]);
  });
});

describe("timetableFromGtfs", () => {
  it("keeps every departure, its days and its own times", () => {
    const plan = timetableFromGtfs(feed(), { title: "County", dates: DATES, idPrefix: "u" });
    // Nothing on the old route runs any more.
    expect(plan.routes.map((route) => route.name)).toEqual(["KPL"]);
    const [route] = plan.routes;
    expect(route).toMatchObject({ id: "u:K", routeColor: "#0055aa", routeType: "bus" });
    expect(route.trips!.map((trip) => [trip.id, trip.days, trip.departureSec / 60])).toEqual([
      ["u:1", ["weekday"], 480],
      ["u:2", ["saturday", "sunday"], 540],
      ["u:3", ["saturday", "sunday"], 1450],
    ]);
    // The wait before it sets off isn't part of the trip, and the untimed stop is filled in by distance.
    expect(route.trips![0].stopTimes).toEqual([
      { stopId: "u:a", arrivalSec: 0, departureSec: 0 },
      { stopId: "u:b", arrivalSec: 600, departureSec: 600 },
      { stopId: "u:c", arrivalSec: 2400, departureSec: 2400 },
    ]);
    // Two directions are two patterns, because which way a trip goes decides what it meets.
    expect(route.patterns.map((pattern) => pattern.stopIds.join(" "))).toContain("u:c u:a");
  });

  it("takes only the routes and kinds of day asked for", () => {
    const options = { title: "x", dates: { sunday: DATES.sunday } };
    expect(timetableFromGtfs(feed(), options).routes[0].trips).toHaveLength(2);
    expect(timetableFromGtfs(feed(), { ...options, routes: (row) => row.route_id === "Z" }).routes).toEqual([]);
  });
});
