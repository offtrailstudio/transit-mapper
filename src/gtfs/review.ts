import { comparePlans, type ChangedConnection, type PlanComparison } from "../lib/plan";
import { secondsToClock } from "../lib/timetable";
import type { TransitMapData } from "../lib/types";
import { weekdayOf } from "./serviceDates";
import type { GtfsExport, TripEdit } from "./write";

export type ReviewOptions = {
  before: TransitMapData;
  after: TransitMapData;
  /** The first day of the new timetable, YYYYMMDD. */
  from: string;
  export: Extract<GtfsExport, { ok: true }>;
  /** What the changes are for, in a sentence or two. */
  why?: string;
};

const DAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
const KINDS = { weekday: "weekdays", saturday: "Saturdays", sunday: "Sundays" };

const title = (word: string) => word[0].toUpperCase() + word.slice(1);
const count = (n: number, thing: string) => `${n} ${thing}${n === 1 ? "" : "s"}`;

/** "20261107" → "Sat, Nov 7, 2026" */
const longDate = (date: string) =>
  new Date(Date.UTC(+date.slice(0, 4), +date.slice(4, 6) - 1, +date.slice(6, 8))).toLocaleDateString("en-US", {
    weekday: "short", month: "short", day: "numeric", year: "numeric", timeZone: "UTC",
  });

/**
 * A set of changes written up the way a pull request is, for the person who has
 * to approve them: what changes, who gains, who loses, what it costs, what isn't
 * known and what's left to do. Markdown.
 */
export function reviewChanges(options: ReviewOptions): string {
  const { before, after, from, why } = options;
  const { edits, notes } = options.export;
  const comparison = comparePlans(before, after);
  const last = edits.flatMap((edit) => edit.dates).sort().at(-1);
  const section = (heading: string, lines: string[], none: string) => [`\n## ${heading}\n`, ...(lines.length ? lines : [none])];
  return [
    `# Proposed changes to ${before.title}`,
    ...(why ? [`\n${why}`] : []),
    `\n${tally(edits)}, from ${longDate(from)}${last ? ` to ${longDate(last)}, the last date these trips run in the feed` : ""}. Every other trip stays as it is. This is a proposal: nothing has been published.`,
    ...section("What changes", changesTable(options), "Nothing."),
    ...section("Who gains", connections(comparison, "gained"), "No connection is gained."),
    ...section("Who loses", [...connections(comparison, "lost"), ...habits(edits)], "No connection is lost."),
    ...section("What it costs", costs(comparison), "No change to vehicles or service hours."),
    ...section("What this can't tell you", comparison.unknown.map((line) => `- ${line}`), "Nothing."),
    ...section("Before it's published", notes.map((line) => `- [ ] ${line}`), "Nothing further."),
    "",
  ].join("\n");
}

function tally(edits: TripEdit[]): string {
  const kinds = (["changed", "added", "removed"] as const).flatMap((kind) => {
    const n = edits.filter((edit) => edit.kind === kind).length;
    return n ? [`${count(n, "trip")} ${kind}`] : [];
  });
  return kinds.join(", ") || "No trips change";
}

function changesTable({ before, after, export: { edits } }: ReviewOptions): string[] {
  if (edits.length === 0) return [];
  // The plan's ids may have a prefix the feed's don't.
  const nameIn = (items: { id: string; name: string }[], id: string) =>
    items.find((item) => item.id === id || item.id.endsWith(`:${id}`))?.name;
  const line = (id: string) => nameIn(before.routes, id) ?? nameIn(after.routes, id) ?? id;
  const stop = (id: string) => nameIn(before.stops, id) ?? nameIn(after.stops, id) ?? id;
  const times = (calls: TripEdit["before"]) =>
    calls?.length ? `${secondsToClock(calls[0].departureSec)}, arrives ${secondsToClock(calls[calls.length - 1].arrivalSec)}` : "none";
  const rows = edits.map((edit) => ({
    start: (edit.before ?? edit.after)![0]?.departureSec ?? 0,
    cells: [line(edit.routeId), stop((edit.before ?? edit.after)![0]?.stopId ?? ""), daysOf(edit.dates), times(edit.before), times(edit.after)],
  }));
  rows.sort((a, b) => a.cells[2].localeCompare(b.cells[2]) || a.cells[0].localeCompare(b.cells[0]) || a.start - b.start);
  return ["| Line | Leaves from | Runs | Now | Proposed |", "| --- | --- | --- | --- | --- |", ...rows.map(({ cells }) => `| ${cells.join(" | ")} |`)];
}

/** The days a set of dates falls on: "Saturdays, and Fri, Nov 27, 2026". */
function daysOf(dates: string[]): string {
  const by = new Map(DAYS.map((day) => [day, dates.filter((date) => weekdayOf(date) === day)]));
  const most = Math.max(...[...by.values()].map((list) => list.length));
  // A day of the week that barely comes up is a holiday running another day's timetable.
  const usual = DAYS.filter((day) => by.get(day)!.length > 0 && by.get(day)!.length * 2 >= most);
  const odd = DAYS.filter((day) => !usual.includes(day)).flatMap((day) => by.get(day)!).sort();
  const isWeekdays = usual.length === 5 && !usual.includes("saturday") && !usual.includes("sunday");
  const names = isWeekdays ? "Weekdays" : usual.map((day) => `${title(day)}s`).join(", ");
  return [names, ...odd.map(longDate)].join("; ");
}

function connections(comparison: PlanComparison, side: "gained" | "lost"): string[] {
  const wait = (minutes: number | null) => (minutes === null ? "nothing in time" : minutes > 60 ? "over an hour" : `${minutes} min`);
  return comparison.connections.flatMap((change) => {
    const moved = change[side].map(
      ({ stop, timeSec, waitMin }: ChangedConnection) =>
        `${secondsToClock(timeSec)} at ${stop} (wait was ${wait(waitMin.before)}, now ${wait(waitMin.after)})`
    );
    return moved.length ? [`- **${change.from} to ${change.to}, ${KINDS[change.day]}:** ${moved.join("; ")}.`] : [];
  });
}

/** What nobody's timetable shows as a loss: people already travel by the old times. */
function habits(edits: TripEdit[]): string[] {
  const starts = edits.flatMap(({ before, after }) => (before?.length && after?.length ? [after[0].departureSec - before[0].departureSec] : []));
  const earlier = starts.filter((seconds) => seconds < 0).length;
  const later = starts.filter((seconds) => seconds > 0).length;
  const removed = edits.filter((edit) => edit.kind === "removed").length;
  return [
    ...(earlier ? [`- **Regular riders:** ${count(earlier, "trip")} would leave earlier than now. Anyone who goes by the old time misses the bus.`] : []),
    ...(later ? [`- **Regular riders:** ${count(later, "trip")} would leave later than now. That matters to anyone due somewhere at a set time.`] : []),
    ...(removed ? [`- **Regular riders:** ${count(removed, "trip")} would no longer run.`] : []),
  ];
}

function costs(comparison: PlanComparison): string[] {
  const hours = comparison.lines.flatMap((line) =>
    line.days.flatMap(({ day, before, after }) => {
      const [was, is] = [before?.serviceHours ?? 0, after?.serviceHours ?? 0];
      return was === is ? [] : [`- **${line.name}, ${KINDS[day]}:** ${is} service hours (now ${was}).`];
    })
  );
  const vehicles = comparison.vehicles.map(({ routeType, day, before, after }) => {
    if (before === null || after === null) return `- **${title(routeType)} fleet, ${KINDS[day]}:** too many trips to count.`;
    return `- **${title(routeType)} fleet, ${KINDS[day]}:** at least ${after}, ${after === before ? "the same as now" : `now ${before}`}, with no time for breaks.`;
  });
  return [...vehicles, ...(hours.length ? hours : ["- **Service hours:** no change."])];
}
