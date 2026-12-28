import { describe, expect, it } from "vitest";
import { normalizeMapData } from "../migrate";
import { secondsToClock } from "../timetable";
import type { DepartureDay, TransitMapData } from "../types";
import { addLine, applyPlanChanges, type PlanChange } from "./changes";
import { tripReader, tripsOn } from "./trips";

const EMPTY: TransitMapData = { version: 3, title: "T", stops: [], routes: [] };
const at = (name: string, lng: number) => ({ name, lng, lat: 42 });
// A kilometre is about 0.0121 degrees of longitude here, or 72 seconds at a bus's 50 km/h.
const HALL = at("Hall", 0);
const LIBRARY = at("Library", 0.05);
const STATION = at("Station", 0.1);

/** A bus with its own times, and a train that meets it (or not) at the station. */
function town(): TransitMapData {
  const bus = addLine(EMPTY, {
    name: "Bus",
    stops: [HALL, LIBRARY, STATION],
    trips: [
      { days: ["weekday", "saturday"], times: ["08:00", "08:10", "08:20"] },
      { days: ["weekday"], times: ["09:00", "09:10", "09:20"] },
      { days: ["weekday"], times: ["10:00", "10:10", "10:20"] },
    ],
  });
  const back = addLine(bus.plan, {
    name: "Bus back",
    stops: [STATION, LIBRARY, HALL],
    trips: [{ days: ["weekday"], times: ["08:31", "08:41", "08:51"] }],
  });
  return addLine(back.plan, {
    name: "Train",
    routeType: "rail",
    stops: [at("City", 1), at("Platform", 0.1005)],
    trips: [{ days: ["weekday"], times: ["07:30", "08:30"] }],
  }).plan;
}

function change(plan: TransitMapData, ...changes: PlanChange[]) {
  const result = applyPlanChanges(plan, changes);
  if (!result.ok) throw new Error(result.reason);
  return result;
}

function refusal(plan: TransitMapData, ...changes: PlanChange[]): string {
  const result = applyPlanChanges(plan, changes);
  return result.ok ? "allowed" : `${result.index}: ${result.reason}`;
}

/** Each departure on a day, as its clock times. */
function timetable(plan: TransitMapData, name: string, day: DepartureDay = "weekday"): string[] {
  const route = plan.routes.find((r) => r.name === name)!;
  const read = tripReader(plan);
  return tripsOn(route, day).map((trip) => read(route, trip).map((call) => secondsToClock(call.departureSec)).join(" "));
}

const stopsOn = (plan: TransitMapData, name: string) => {
  const ids = plan.routes.find((r) => r.name === name)!.patterns[0].stopIds;
  return ids.map((id) => plan.stops.find((stop) => stop.id === id)!.name);
};

describe("stops", () => {
  const PARK = { name: "Park", lng: 0.075, lat: 42.02 };

  it("adds one, and runs later only from there on", () => {
    const { plan, done } = change(town(), { change: "add_stop", line: "bus", stop: PARK, after: "library" });
    expect(stopsOn(plan, "Bus")).toEqual(["Hall", "Library", "Park", "Station"]);
    // 4.1 km straight becomes 6 km by way of the park, plus half a minute to board: three minutes more.
    expect(timetable(plan, "Bus")[0]).toBe("08:00 08:10 08:16 08:23");
    expect(done[0]).toMatch(/now stops at Park, between Library and Station.*about 3 minutes longer, by estimate/);
  });

  it("uses a better estimate of the drive when it's given one", () => {
    const result = applyPlanChanges(town(), [{ change: "add_stop", line: "Bus", stop: PARK, after: "Library" }], {
      travelSeconds: (a, b) => (a.name === "Park" || b.name === "Park" ? 600 : 300),
    });
    // Two ten-minute drives in place of one of five: fifteen more, and boarding.
    expect(result.ok && timetable(result.plan, "Bus")[0]).toMatch(/^08:00 08:10 .* 08:3[56]$/);
  });

  it("adds past the end of the line, and before its start", () => {
    const { plan } = change(
      town(),
      { change: "add_stop", line: "Bus", stop: at("Pier", 0.12), after: "Station" },
      { change: "add_stop", line: "Bus", stop: at("Depot", -0.05), before: "Hall" }
    );
    expect(stopsOn(plan, "Bus")).toEqual(["Depot", "Hall", "Library", "Station", "Pier"]);
    // Everyone already riding keeps their time, so it sets off earlier.
    expect(timetable(plan, "Bus")[0]).toBe("07:55 08:00 08:10 08:20 08:22");
  });

  it("removes one, and forgets it when nothing else calls there", () => {
    const { plan } = change(
      town(),
      { change: "remove_stop", line: "Bus", stop: "Library" },
      { change: "remove_stop", line: "Bus back", stop: "Library" }
    );
    expect(plan.stops.map((stop) => stop.name)).not.toContain("Library");
    // The same road, less the half minute at the stop.
    expect(timetable(plan, "Bus")[0]).toBe("08:00 08:19");
  });

  it("moves one for every line that serves it", () => {
    const { plan, done } = change(town(), { change: "move_stop", stop: "Library", to: { lng: 0.05, lat: 42.05 } });
    expect(done[0]).toMatch(/^Library moves 5570 m, for Bus, Bus back/);
    expect(timetable(plan, "Bus")[0]).not.toBe(timetable(town(), "Bus")[0]);
    expect(timetable(plan, "Bus back")[0]).not.toBe(timetable(town(), "Bus back")[0]);
  });

  it("refuses what can't be done, and says what could", () => {
    expect(refusal(town(), { change: "remove_stop", line: "Bus", stop: "Pier" })).toBe(
      `0: Bus doesn't stop at "Pier". It serves: Hall, Library, Station.`
    );
    expect(refusal(town(), { change: "remove_stop", line: "Tram", stop: "Hall" })).toMatch(/no line called "Tram".*Bus, Bus back, Train/);
    expect(refusal(town(), { change: "remove_stop", line: "Train", stop: "City" })).toMatch(/only one stop. Remove the line/);
    expect(refusal(town(), { change: "add_stop", line: "Bus", stop: HALL, after: "Library" })).toMatch(/already stops at Hall/);
    expect(refusal(town(), { change: "add_stop", line: "Bus", stop: PARK })).toMatch(/after one stop, or before one/);
  });
});

describe("lines", () => {
  it("adds one that meets the others, and removes one", () => {
    const { plan } = change(
      town(),
      { change: "add_line", line: { name: "Ferry", routeType: "ferry", stops: [STATION, at("Island", 0.2)], headwayMin: 30 } },
      { change: "remove_line", line: "Train" }
    );
    expect(plan.routes.map((route) => route.name)).toEqual(["Bus", "Bus back", "Ferry"]);
    expect(plan.stops.map((stop) => stop.name)).toEqual(["Hall", "Library", "Station", "Island"]);
  });

  it("reroutes one, keeping the times of the stops it still makes", () => {
    const { plan } = change(town(), {
      change: "reroute_line",
      line: "Bus",
      stops: ["Hall", { name: "School", lng: 0.05, lat: 42.03 }, "Station"],
    });
    expect(stopsOn(plan, "Bus")).toEqual(["Hall", "School", "Station"]);
    expect(timetable(plan, "Bus")[0]).toMatch(/^08:00 08:1\d 08:2\d$/);
  });

  it("extends and shortens one", () => {
    const longer = change(town(), { change: "extend_line", line: "Bus", from: "Station", stops: [at("Pier", 0.12), at("Beach", 0.15)] });
    expect(stopsOn(longer.plan, "Bus")).toEqual(["Hall", "Library", "Station", "Pier", "Beach"]);
    const shorter = change(town(), { change: "shorten_line", line: "Bus", from: "Hall", to: "Library" });
    // Cut at the start, so it leaves the library when it always did.
    expect(timetable(shorter.plan, "Bus")[0]).toBe("08:10 08:20");
  });

  it("refuses to extend from the middle, repeat a stop, or cut to nothing", () => {
    expect(refusal(town(), { change: "extend_line", line: "Bus", from: "Library", stops: [at("Pier", 0.12)] })).toMatch(/starts or ends at Library/);
    expect(refusal(town(), { change: "extend_line", line: "Bus", from: "Station", stops: ["Hall"] })).toMatch(/already stops at Hall/);
    expect(refusal(town(), { change: "shorten_line", line: "Bus", from: "Station", to: "Hall" })).toMatch(/only one stop/);
    expect(refusal(town(), { change: "add_line", line: { name: "bus", stops: [HALL, STATION] } })).toMatch(/already a line called bus/);
  });
});

describe("times", () => {
  it("moves one departure on one kind of day, and leaves the others", () => {
    const { plan, done } = change(town(), { change: "move_departure", line: "Bus", departure: "08:00", to: "08:07", days: ["saturday"] });
    expect(timetable(plan, "Bus", "saturday")).toEqual(["08:07 08:17 08:27"]);
    expect(timetable(plan, "Bus")[0]).toBe("08:00 08:10 08:20");
    expect(done[0]).toBe("Bus's 08:00 leaves at 08:07 instead, 7 minutes later, on Saturdays.");
  });

  it("finds a departure by its time at any stop", () => {
    const { plan } = change(town(), { change: "move_departure", line: "Bus", departure: "09:10", from: "Library", to: "09:00" });
    expect(timetable(plan, "Bus")[1]).toBe("08:50 09:00 09:10");
  });

  it("shifts several", () => {
    const { plan } = change(town(), { change: "shift_departures", line: "Bus", minutes: -5, start: "08:30" });
    expect(timetable(plan, "Bus").map((trip) => trip.slice(0, 5))).toEqual(["08:00", "08:55", "09:55"]);
  });

  it("adds and removes one", () => {
    const { plan, done } = change(
      town(),
      { change: "add_departure", line: "Bus", departure: "11:00", days: ["weekday"] },
      { change: "remove_departure", line: "Bus", departure: "08:00", days: ["saturday"] }
    );
    expect(timetable(plan, "Bus").at(-1)).toBe("11:00 11:10 11:20");
    expect(timetable(plan, "Bus", "saturday")).toEqual([]);
    expect(done[1]).toBe("Bus's 08:00 no longer runs on Saturdays. That was its last departure on Saturdays.");
  });

  it("changes how often it runs, for all day or part of it", () => {
    const allDay = change(town(), { change: "set_frequency", line: "Bus", minutes: 30, days: ["weekday"] });
    expect(timetable(allDay.plan, "Bus").map((t) => t.slice(0, 5))).toEqual(["08:00", "08:30", "09:00", "09:30", "10:00"]);
    expect(timetable(allDay.plan, "Bus", "saturday")).toHaveLength(1);
    const part = change(town(), { change: "set_frequency", line: "Bus", minutes: 15, start: "08:30", end: "09:00", days: ["weekday"] });
    expect(timetable(part.plan, "Bus").map((t) => t.slice(0, 5))).toEqual(["08:00", "08:30", "08:45", "09:00", "10:00"]);
  });

  it("changes the first and last trip, at the gap it already runs at", () => {
    const { plan } = change(town(), { change: "set_hours", line: "Bus", first: "09:00", last: "12:00", days: ["weekday"] });
    expect(timetable(plan, "Bus").map((t) => t.slice(0, 5))).toEqual(["09:00", "10:00", "11:00", "12:00"]);
  });

  it("changes the days it runs, copying the weekend from itself first", () => {
    const { plan, done } = change(town(), { change: "set_days", line: "Bus", days: ["saturday", "sunday"] });
    expect(timetable(plan, "Bus", "sunday")).toEqual(["08:00 08:10 08:20"]);
    expect(timetable(plan, "Bus")).toEqual([]);
    expect(done[0]).toBe("Bus now runs on Sundays, with the Saturdays timetable. Bus no longer runs on weekdays.");
  });

  it("lists departures for a line that only had a frequency, once it knows the hours", () => {
    const shuttle = addLine(EMPTY, { name: "Shuttle", stops: [HALL, STATION], headwayMin: 60 }).plan;
    expect(refusal(shuttle, { change: "move_departure", line: "Shuttle", departure: "09:00", to: "09:10" })).toMatch(/every 60 minutes with no listed departures.*set_hours/);
    const { plan } = change(
      shuttle,
      { change: "set_hours", line: "Shuttle", first: "09:00", last: "11:00" },
      { change: "move_departure", line: "Shuttle", departure: "10:00", to: "10:10" }
    );
    expect(timetable(plan, "Shuttle", "sunday").map((t) => t.slice(0, 5))).toEqual(["09:00", "10:10", "11:00"]);
    // A frequency alone still needs no hours.
    expect(change(shuttle, { change: "set_frequency", line: "Shuttle", minutes: 20 }).plan.routes[0]).toMatchObject({ headwayMin: 20 });
  });

  it("refuses a time that isn't there, isn't a time, or is taken", () => {
    expect(refusal(town(), { change: "move_departure", line: "Bus", departure: "08:05", to: "08:10" })).toBe(
      "0: Bus has no 08:05 departure. It leaves at 08:00, 09:00, 10:00."
    );
    expect(refusal(town(), { change: "move_departure", line: "Bus", departure: "8am", to: "08:10" })).toMatch(/isn't a time/);
    expect(refusal(town(), { change: "move_departure", line: "Bus", departure: "08:00", to: "09:00" })).toMatch(/leave Hall twice at 09:00 on weekdays/);
    expect(refusal(town(), { change: "remove_departure", line: "Bus", departure: "09:00", days: ["sunday"] })).toMatch(/doesn't run on Sundays/);
    expect(refusal(town(), { change: "set_days", line: "Bus", days: ["weekday", "saturday"] })).toMatch(/already runs on weekdays and Saturdays/);
  });
});

describe("holding for a train", () => {
  it("leaves just late enough to meet it", () => {
    const { plan, done } = change(town(), { change: "hold_for_connection", line: "Bus back", departure: "08:31", stop: "Station", meet: "Train" });
    expect(timetable(plan, "Bus back")).toEqual(["08:35 08:45 08:55"]);
    expect(done[0]).toBe("Bus back's 08:31 from Station waits 4 minutes for the 08:30 Train and leaves at 08:35 on weekdays.");
  });

  it("waits part way, delaying only what comes after", () => {
    const { plan: longer } = change(town(), { change: "extend_line", line: "Bus", from: "Station", stops: [at("Pier", 0.12)] });
    const { plan } = change(longer, {
      change: "hold_for_connection",
      line: "Bus",
      departure: "08:00",
      days: ["weekday"],
      stop: "Station",
      meet: "Train",
    });
    expect(timetable(plan, "Bus")[0]).toBe("08:00 08:10 08:35 08:37");
  });

  it("refuses too long a wait, or a place the train doesn't come", () => {
    const hold = { change: "hold_for_connection", line: "Bus back", departure: "08:31", stop: "Station", meet: "Train" } as const;
    expect(refusal(town(), { ...hold, limit: 3 })).toMatch(/more than 3 minutes: the next arrives at 08:30/);
    expect(refusal(town(), { ...hold, stop: "Library" })).toMatch(/No Train arrives within 250 m of Library/);
    expect(refusal(town(), { ...hold, stop: "Hall" })).toMatch(/ends at Hall/);
  });
});

it("makes every change or none, and never touches the plan it was given", () => {
  const plan = town();
  const copy = structuredClone(plan);
  expect(refusal(plan, { change: "remove_line", line: "Train" }, { change: "remove_line", line: "Train" })).toMatch(/^1: /);
  change(plan, { change: "remove_stop", line: "Bus", stop: "Library" }, { change: "set_frequency", line: "Bus", minutes: 20 });
  expect(plan).toEqual(copy);
});

it("keeps departures when a map is saved and opened, and drops ones it can't read", () => {
  const plan = normalizeMapData(town());
  expect(normalizeMapData(JSON.parse(JSON.stringify(plan)))).toEqual(plan);
  const [route] = plan.routes;
  const broken = [{ ...route.trips![0], patternId: "gone" }, { ...route.trips![1], days: [] }, "x"];
  const reread = normalizeMapData({ ...plan, routes: [{ ...route, trips: broken as typeof route.trips }] });
  expect(reread.routes[0].trips).toEqual([]);
});

it("falls back to the running time when someone redraws a line under its timetable", () => {
  const plan = town();
  const [bus] = plan.routes;
  const redrawn = { ...bus, patterns: [{ ...bus.patterns[0], stopIds: bus.patterns[0].stopIds.slice(0, 2) }] };
  expect(timetable({ ...plan, routes: [redrawn] }, "Bus")[0]).toBe("08:00 08:04");
});
