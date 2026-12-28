import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { applyPlanChanges, type PlanChange } from "../lib/plan";
import type { TransitMapData } from "../lib/types";
import { parseGtfsZip } from "./parse";
import { reviewChanges } from "./review";
import { calendarRows, serviceCalendar, servicesOn } from "./serviceDates";
import { timetableFromGtfs } from "./timetable";
import { writeGtfs, type GtfsExport, type WriteGtfsOptions } from "./write";

// Weekends share one service, Nov 27 (a Friday) runs Saturday's, and trip 9 only runs on Tuesdays.
const FILES: Record<string, string> = {
  "agency.txt": "agency_id,agency_name\r\n1,County\r\n",
  "routes.txt": "route_id,agency_id,route_short_name,route_long_name,route_type,route_color\nK,1,KPL,\"Kingston, Poughkeepsie\",3,0055AA\nZ,1,Z,Mountain,3,\n",
  "stops.txt": "stop_id,stop_name,stop_lat,stop_lon,wheelchair_boarding\na,Plaza,41.93,-74.02,1\nb,\"Corner, Main St\",41.93,-74.00,\nc,Station,41.93,-73.94,1\nd,Village,42.03,-73.94,\n",
  "trips.txt": "route_id,service_id,trip_id,trip_headsign,shape_id,house_column\nK,WK,1,\"Station\",s1,\"kept, as is\"\nK,WE,2,Station,s1,\nK,WE,3,Station,s1,\nZ,SA,4,,,\nK,TU,9,Station,s1,\n",
  "stop_times.txt":
    "trip_id,arrival_time,departure_time,stop_id,stop_sequence,pickup_type,timepoint\n" +
    "1,07:55:00,08:00:00,a,10,,1\n1,,,b,20,,0\n1,8:40:00,8:40:00,c,30,1,1\n" +
    "2,09:00:00,09:00:00,a,10,,1\n2,09:40:00,09:40:00,c,30,1,1\n" +
    "3,24:10:00,24:10:00,a,10,,1\n3,24:50:00,24:50:00,c,30,1,1\n" +
    "4,09:50:00,09:50:00,c,1,,1\n4,10:30:00,10:30:00,d,2,1,1\n" +
    "9,12:00:00,12:00:00,a,10,,1\n9,12:40:00,12:40:00,c,30,1,1\n",
  "calendar.txt":
    "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\n" +
    "WK,1,1,1,1,1,0,0,20261101,20261231\nWE,0,0,0,0,0,1,1,20261101,20261231\n" +
    "SA,0,0,0,0,0,1,0,20261101,20261231\nTU,0,1,0,0,0,0,0,20261101,20261231\n",
  "calendar_dates.txt": "service_id,date,exception_type\nWK,20261127,2\nWE,20261127,1\nSA,20261127,1\nWK,20261225,2\n",
  "shapes.txt": "shape_id,shape_pt_lat,shape_pt_lon,shape_pt_sequence\ns1,41.93,-74.02,1\ns1,41.93,-73.94,2\n",
};
const feedWith = (files: Record<string, string> = {}) =>
  zipSync(Object.fromEntries(Object.entries({ ...FILES, ...files }).map(([name, text]) => [name, strToU8(text)])));

const DATES = { weekday: "20261202", saturday: "20261205", sunday: "20261206" };
const read = (zip: Uint8Array, idPrefix?: string) =>
  timetableFromGtfs(parseGtfsZip(zip, { calendar: true }), { title: "County", dates: DATES, idPrefix });

function changed(plan: TransitMapData, changes: PlanChange[]): TransitMapData {
  const result = applyPlanChanges(plan, changes);
  if (!result.ok) throw new Error(result.reason);
  return result.plan;
}

function exported(zip: Uint8Array, changes: PlanChange[], options: Partial<WriteGtfsOptions> = {}) {
  const before = read(zip, options.idPrefix);
  const after = changed(before, changes);
  const result = writeGtfs(zip, { before, after, from: "20261115", ...options });
  if (!result.ok) throw new Error(result.reasons.join(" "));
  return { ...result, before, after, text: textOf(result.zip) };
}

const textOf = (zip: Uint8Array) =>
  Object.fromEntries(Object.entries(unzipSync(zip)).map(([name, bytes]) => [name, strFromU8(bytes)]));

/** Every departure on a date, as "time from the first stop". */
function departuresOn(zip: Uint8Array, date: string): string[] {
  const tables = parseGtfsZip(zip, { calendar: true });
  const running = servicesOn(tables, date);
  return tables.trips
    .filter((trip) => running.has(trip.service_id))
    .map((trip) => {
      const [first] = tables.stopTimes.filter((row) => row.trip_id === trip.trip_id);
      return `${trip.route_id} ${first.departure_time}`;
    })
    .sort();
}

const LATER: PlanChange = { change: "move_departure", line: "KPL", departure: "09:00", to: "09:15", days: ["saturday"] };

describe("service dates", () => {
  const calendar = serviceCalendar(parseGtfsZip(feedWith(), { calendar: true }));

  it("gives a holiday the timetable it runs, and none to a day with nothing", () => {
    expect(["20261126", "20261127", "20261128", "20261129", "20261225"].map(calendar.kindOf)).toEqual([
      "weekday", "saturday", "saturday", "sunday", null,
    ]);
  });

  it("writes any set of dates as a week and what breaks it", () => {
    const dates = calendar.datesOf("WE");
    const rows = calendarRows("x", dates);
    expect(rows.calendar).toMatchObject({ saturday: "1", sunday: "1", friday: "0", start_date: "20261101" });
    expect(rows.calendarDates).toEqual([{ service_id: "x", date: "20261127", exception_type: "1" }]);
    for (const set of [dates, dates.filter((_, i) => i % 3), ["20261127"], ["20261127", "20270214"]]) {
      const { calendar: row, calendarDates } = calendarRows("x", set);
      expect(serviceCalendar({ calendar: row ? [row] : [], calendarDates }).datesOf("x")).toEqual(set);
    }
  });
});

describe("writeGtfs", () => {
  it("gives back the same files when nothing changed, or a change was undone", () => {
    const undone = exported(feedWith(), [LATER, { ...LATER, departure: "09:15", to: "09:00" } as PlanChange]);
    for (const { text, edits, files, notes } of [exported(feedWith(), []), undone]) {
      expect(text).toEqual(FILES);
      expect([edits, files, notes]).toEqual([[], [], []]);
    }
  });

  it("changes a trip only on the days it was changed, from the date it starts", () => {
    const zip = feedWith();
    const result = exported(zip, [LATER]);
    const moved = [];
    for (let day = Date.UTC(2026, 10, 1); day <= Date.UTC(2026, 11, 31); day += 86_400_000) {
      const date = new Date(day).toISOString().slice(0, 10).replace(/-/g, "");
      const [was, is] = [departuresOn(zip, date), departuresOn(result.zip, date)];
      if (was.join() === is.join()) continue;
      moved.push(date);
      expect(is).toEqual(was.map((trip) => trip.replace("K 09:00:00", "K 09:15:00")).sort());
    }
    // Saturdays from the start date, and the Friday that runs a Saturday timetable.
    expect(moved).toEqual(["20261121", "20261127", "20261128", "20261205", "20261212", "20261219", "20261226"]);
    expect(result.edits).toMatchObject([{ kind: "changed", tripId: "2", newTripId: "2-2", dates: moved }]);
    expect(result.notes.join(" ")).toMatch(/Check 2026-11-27.*last time on 2026-12-26.*new trip ids/s);
  });

  it("keeps the text of every row it doesn't change, and columns it doesn't know", () => {
    const { text, files } = exported(feedWith(), [LATER]);
    expect(files).toEqual(["calendar.txt", "calendar_dates.txt", "stop_times.txt", "trips.txt"]);
    expect(text["stop_times.txt"]).toBe(`${FILES["stop_times.txt"]}2-2,09:15:00,09:15:00,a,10,,1\n2-2,09:55:00,09:55:00,c,30,1,1\n`);
    expect(text["trips.txt"]).toContain('K,WK,1,"Station",s1,"kept, as is"\n');
    expect(text["routes.txt"]).toBe(FILES["routes.txt"]);
  });

  it("moves a layover with its departure, and leaves an unpromised time blank", () => {
    const { text } = exported(feedWith(), [{ change: "move_departure", line: "KPL", departure: "08:00", to: "08:10" }]);
    expect(text["stop_times.txt"]).toContain("1-2,08:05:00,08:10:00,a,10,,1\n1-2,,,b,20,,0\n1-2,08:50:00,08:50:00,c,30,1,1\n");
  });

  it("leaves out the map path of a trip whose stops change, and says what to check", () => {
    const { text, notes } = exported(feedWith(), [
      { change: "extend_line", line: "KPL", from: "Station", stops: [{ name: "College", lng: -73.93, lat: 41.95 }] },
    ]);
    expect(text["stops.txt"]).toContain(",College,41.95,-73.93,\n");
    const rows = parseGtfsZip(feedWith({ ...text }), { calendar: true });
    expect(rows.trips.find((trip) => trip.trip_id === "2-2")).toMatchObject({ shape_id: "", route_id: "K" });
    const calls = rows.stopTimes.filter((row) => row.trip_id === "2-2");
    // No boarding was allowed at the last stop, but now it's on the way.
    expect(calls.map((row) => [row.stop_sequence, row.pickup_type, row.timepoint])).toEqual([["1", "", "1"], ["2", "", "1"], ["3", "", "0"]]);
    expect(notes.join(" ")).toMatch(/Draw the map path for KPL.*estimates.*destination sign for KPL/s);
  });

  it("moves a stop for the changed dates only, so it's still where it was until then", () => {
    const { text } = exported(feedWith(), [{ change: "move_stop", stop: "Station", to: { lng: -73.95, lat: 41.94 } }]);
    expect(text["stops.txt"]).toBe(`${FILES["stops.txt"]}c-2,Station,41.94,-73.95,1\n`);
    expect(text["stop_times.txt"].startsWith(FILES["stop_times.txt"])).toBe(true);
  });

  it("adds departures and lines on the days, holidays included, that the feed runs", () => {
    const { zip, edits } = exported(feedWith(), [
      { change: "add_departure", line: "KPL", departure: "14:00", days: ["saturday"] },
      {
        change: "add_line",
        line: { name: "Shuttle", stops: [{ name: "Plaza", lng: -74.02, lat: 41.93 }, { name: "Mall", lng: -74, lat: 41.96 }], trips: [{ days: ["saturday"], times: ["10:00", "10:12"] }] },
      },
      { change: "set_days", line: "Z", days: ["saturday", "sunday"] },
    ]);
    const saturday = ["K 09:00:00", "K 14:00:00", "K 24:10:00", "Z 09:50:00", "r3 10:00:00"];
    expect(departuresOn(zip, "20261127")).toEqual(saturday);
    expect(departuresOn(zip, "20261205")).toEqual(saturday);
    expect(departuresOn(zip, "20261206")).toEqual(["K 09:00:00", "K 24:10:00", "Z 09:50:00"]);
    expect(departuresOn(zip, "20261114")).toEqual(["K 09:00:00", "K 24:10:00", "Z 09:50:00"]);
    expect(edits.map((edit) => edit.kind)).toEqual(["added", "added", "added"]);
  });

  it("takes a line off from the start date, and says which trips the plan never saw", () => {
    const { zip, notes } = exported(feedWith(), [{ change: "remove_line", line: "KPL" }]);
    expect(departuresOn(zip, "20261110")).toEqual(["K 08:00:00", "K 12:00:00"]);
    expect(departuresOn(zip, "20261201")).toEqual(["K 12:00:00"]);
    expect(notes.join(" ")).toContain("KPL has 1 trip in the feed that runs on days the plan doesn't show, and was left as before there. Check 9.");
  });

  it("drops a trip nothing runs any more, and rows elsewhere that name it", () => {
    const zip = feedWith({ "transfers.txt": "from_trip_id,to_trip_id,transfer_type\n4,1,4\n1,9,4\n" });
    const { text, notes } = exported(zip, [{ change: "remove_line", line: "Z" }], { from: "20261101" });
    expect(text["trips.txt"]).not.toContain("Z,SA");
    expect(text["stop_times.txt"]).not.toContain("\n4,");
    expect(text["transfers.txt"]).toBe("from_trip_id,to_trip_id,transfer_type\n1,9,4\n");
    expect(notes.join(" ")).toContain("transfers.txt names trips that changed");
  });

  it("reads a prefixed plan, a nested zip and one with other feeds' lines in it", () => {
    const zip = zipSync(Object.fromEntries(Object.entries(FILES).map(([name, text]) => [`feed/${name}`, strToU8(text)])));
    const before = read(zip, "u");
    const other = read(feedWith(), "x");
    const both = { ...before, stops: [...before.stops, ...other.stops], routes: [...before.routes, { ...other.routes[0], name: "Train" }] };
    const options = { before: both, from: "20261115", idPrefix: "u" };
    const mine = writeGtfs(zip, { ...options, after: changed(both, [LATER]) });
    expect(mine).toMatchObject({ ok: true, edits: [{ tripId: "2", routeId: "K" }] });
    expect(Object.keys(unzipSync((mine as Extract<GtfsExport, { ok: true }>).zip))).toEqual(Object.keys(unzipSync(zip)));
    const theirs = writeGtfs(zip, { ...options, after: changed(both, [{ ...LATER, line: "Train" } as PlanChange]) });
    expect(theirs).toEqual({ ok: false, reasons: ["Train changed, but it isn't in this feed."] });
  });

  it("refuses what it can't write, saying why", () => {
    const zip = feedWith();
    const before = read(zip);
    const reasonFor = (changes: PlanChange[], from = "20261115", feed = zip) => {
      const result = writeGtfs(feed, { before, after: changed(before, changes), from });
      return result.ok ? null : result.reasons.join(" ");
    };
    expect(reasonFor([LATER], "20261131")).toContain("isn't a date");
    expect(reasonFor([LATER], "20270101")).toContain("never run on or after 2027-01-01");
    const line = { name: "Loop", stops: [{ name: "A", lng: -74, lat: 41.9 }, { name: "B", lng: -74.1, lat: 41.9 }] };
    expect(reasonFor([{ change: "add_line", line }])).toContain("Loop has no listed departures");
    const frequent = feedWith({ "frequencies.txt": "trip_id,start_time,end_time,headway_secs\n2,09:00:00,12:00:00,1800\n" });
    expect(reasonFor([LATER], "20261115", frequent)).toContain("isn't supported yet");
  });
});

describe("reviewChanges", () => {
  it("writes the changes up for the person approving them", () => {
    const result = exported(feedWith(), [LATER]);
    const text = reviewChanges({ ...result, from: "20261115", export: result, why: "Meet the train." });
    expect(text).toContain("Meet the train.\n\n1 trip changed, from Sun, Nov 15, 2026 to Sat, Dec 26, 2026");
    expect(text).toContain("| KPL | Plaza | Saturdays; Fri, Nov 27, 2026 | 09:00, arrives 09:40 | 09:15, arrives 09:55 |");
    // The Z leaves the station at 09:50, ten minutes after the old arrival and before the new one.
    expect(text).toMatch(/## Who loses\n\n- \*\*KPL to Z, Saturdays:\*\* 09:50 at Station \(wait was 10 min, now nothing in time\)\./);
    expect(text).toContain("- [ ] Changed trips have new trip ids.");
  });
});
