import { describe, expect, it } from "vitest";
import type { TransitMapData } from "../types";
import { addLine, applyPlanChanges, type NewLine, type PlanChange } from "./changes";
import { comparePlans } from "./compare";
import { fewestVehicles, type Run } from "./vehicles";

const at = (name: string, lng: number) => ({ name, lng, lat: 42 });
const HALL = at("Hall", 0);
const STATION = at("Station", 0.1);
const plan = (...lines: NewLine[]) =>
  lines.reduce((map, line) => addLine(map, line).plan, { version: 3, title: "T", stops: [], routes: [] } as TransitMapData);

const TRAIN: NewLine = {
  name: "Train",
  routeType: "rail",
  stops: [at("City", 1), at("Platform", 0.1005)],
  trips: [
    { days: ["weekday"], times: ["07:30", "08:30"] },
    { days: ["weekday"], times: ["08:30", "09:30"] },
    { days: ["weekday"], times: ["09:30", "10:30"] },
  ],
};
const OUT: NewLine = {
  name: "Out",
  stops: [STATION, HALL],
  trips: [
    { days: ["weekday"], times: ["08:32", "08:52"] },
    { days: ["weekday"], times: ["09:40", "10:00"] },
  ],
};
const BACK: NewLine = { name: "Back", stops: [HALL, STATION], trips: [{ days: ["weekday"], times: ["08:55", "09:15"] }] };

function compare(before: TransitMapData, ...changes: PlanChange[]) {
  const result = applyPlanChanges(before, changes);
  if (!result.ok) throw new Error(result.reason);
  return comparePlans(before, result.plan);
}

describe("comparePlans", () => {
  it("counts the trains a later bus meets, and the bus it now needs", () => {
    const { connections, vehicles, lines } = compare(plan(TRAIN, OUT, BACK), {
      change: "move_departure",
      line: "Out",
      departure: "08:32",
      to: "08:40",
    });
    expect(connections).toEqual([
      {
        day: "weekday",
        from: "Train",
        to: "Out",
        counted: "to",
        before: { made: 1, of: 2 },
        after: { made: 2, of: 2 },
        gained: [{ stop: "Platform", timeSec: 31200, waitMin: { before: null, after: 10 } }],
        lost: [],
      },
    ]);
    // It gets to the hall at 09:00, after the 08:55 back has to leave.
    expect(vehicles).toEqual([{ routeType: "bus", day: "weekday", before: 1, after: 2 }]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      name: "Out",
      kind: "changed",
      days: [{ day: "weekday", before: { longestGapMin: 68, spanMin: 88 }, after: { longestGapMin: 60, spanMin: 80, serviceHours: 0.7 } }],
    });
  });

  it("reports a connection lost, with the wait there is instead", () => {
    const { connections } = compare(plan(TRAIN, OUT), { change: "move_departure", line: "Out", departure: "09:40", to: "09:55" });
    expect(connections[0]).toMatchObject({
      before: { made: 1 },
      after: { made: 0 },
      gained: [],
      lost: [{ waitMin: { before: 10, after: 25 } }],
    });
  });

  it("says where a connection used to be made when nothing is left to make it with", () => {
    const { connections } = compare(plan(TRAIN, OUT), { change: "remove_departure", line: "Train", departure: "08:30" });
    expect(connections[0].lost).toEqual([{ stop: "Platform", timeSec: 34800, waitMin: { before: 10, after: 70 } }]);
    const none = compare(plan(TRAIN, OUT), { change: "remove_line", line: "Train" });
    expect(none.connections[0]).toMatchObject({ after: { made: 0, of: 0 }, lost: [{ stop: "Platform", timeSec: 34800, waitMin: { after: null } }] });
  });

  it("doesn't count changing to a bus going back the way you came", () => {
    const { connections } = compare(plan(OUT, BACK), { change: "move_departure", line: "Back", departure: "08:55", to: "09:00" });
    expect(connections).toEqual([]);
  });

  it("says which stops lose service, and which only lose some", () => {
    const before = plan(OUT, { name: "Loop", stops: [HALL, at("Farm", 0.02)], trips: [{ days: ["sunday"], times: ["10:00", "10:05"] }] }, BACK);
    const { stops, lines } = compare(before, { change: "remove_line", line: "Loop" }, { change: "remove_departure", line: "Out", departure: "08:32" });
    expect(stops).toEqual([
      { stopId: "s1", name: "Station", day: "weekday", before: 3, after: 2 },
      { stopId: "s2", name: "Hall", day: "weekday", before: 3, after: 2 },
      { stopId: "s2", name: "Hall", day: "sunday", before: 1, after: 0 },
      { stopId: "s3", name: "Farm", day: "sunday", before: 1, after: 0 },
    ]);
    expect(lines.map((line) => line.kind)).toEqual(["changed", "removed"]);
  });

  it("compares lines with only a frequency by what can be known, and names the rest", () => {
    const before = plan({ name: "Shuttle", stops: [HALL, STATION], headwayMin: 60 });
    const { lines, stops, vehicles, unknown } = compare(before, { change: "set_frequency", line: "Shuttle", minutes: 30 });
    expect(lines[0]).toMatchObject({ headwayMin: { before: 60, after: 30 }, days: [], tripMinutes: { before: 10, after: 10 } });
    expect([stops, vehicles]).toEqual([[], []]);
    expect(unknown.join(" ")).toMatch(/no rider counts.*connections, stops and vehicles on Shuttle/);
  });

  it("doesn't call a stop new because its line has only now listed its departures", () => {
    const before = plan({ name: "Shuttle", stops: [HALL, STATION], headwayMin: 60 }, BACK);
    const { lines, stops, vehicles } = compare(before, { change: "set_hours", line: "Shuttle", first: "09:00", last: "11:00" });
    expect(lines[0].days).toHaveLength(3);
    expect([stops, vehicles]).toEqual([[], []]);
  });

  it("has nothing to say about two plans that are the same", () => {
    const same = plan(TRAIN, OUT);
    expect(comparePlans(same, same)).toEqual({ lines: [], stops: [], vehicles: [], connections: [], unknown: [] });
  });
});

describe("fewestVehicles", () => {
  const [a, b] = [HALL, STATION].map((stop, i) => ({ ...stop, id: `s${i}` }));
  const run = (startStop: Run["startStop"], startMin: number, endStop: Run["endStop"], endMin: number): Run => ({
    startStop,
    startSec: startMin * 60,
    endStop,
    endSec: endMin * 60,
  });
  const drive = () => 10 * 60;

  it("sends a vehicle back out as soon as it can, driving empty when it has to", () => {
    const runs = [run(a, 0, b, 20), run(b, 20, a, 40), run(a, 45, b, 65), run(a, 80, b, 100)];
    expect(fewestVehicles(runs, drive, 0)).toBe(1);
    // With five minutes' rest, the second trip needs another.
    expect(fewestVehicles(runs, drive, 5 * 60)).toBe(2);
  });

  it("changes an early pairing when a later trip needs that vehicle", () => {
    // The first arrival could take either next trip; the second can only make one of them.
    const runs = [run(a, 0, b, 10), run(a, 0, b, 20), run(b, 30, a, 50), run(b, 12, a, 30)];
    expect(fewestVehicles(runs, drive, 0)).toBe(2);
  });
});
