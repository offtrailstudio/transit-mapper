import type { DepartureDay } from "../lib/types";
import type { GtfsRow, GtfsTables } from "./parse";

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const DAY_MS = 86_400_000;

const toMs = (date: string) => Date.UTC(+date.slice(0, 4), +date.slice(4, 6) - 1, +date.slice(6, 8));
const fromMs = (ms: number) => new Date(ms).toISOString().slice(0, 10).replace(/-/g, "");

/** "20261225" is a real date, not just eight digits. */
export const isDate = (value: string) => /^\d{8}$/.test(value) && !Number.isNaN(toMs(value)) && fromMs(toMs(value)) === value;

/** GTFS's column for a date's day of the week: "monday". */
export const weekdayOf = (date: string) => WEEKDAYS[new Date(toMs(date)).getUTCDay()];

/** The kind of day a date would be if it weren't a holiday. */
export function usualKind(date: string): DepartureDay {
  const weekday = weekdayOf(date);
  return weekday === "saturday" || weekday === "sunday" ? weekday : "weekday";
}

/** Every date from one to another, both included. */
function datesBetween(first: string, last: string): string[] {
  const out: string[] = [];
  for (let ms = toMs(first); ms <= toMs(last); ms += DAY_MS) out.push(fromMs(ms));
  return out;
}

const runsInWeek = (row: GtfsRow, weekday: string, date: string) =>
  row[weekday] === "1" && row.start_date <= date && date <= row.end_date;

/** The services running on a date: the weekly calendar, then that date's own exceptions. */
export function servicesOn(tables: Pick<GtfsTables, "calendar" | "calendarDates">, date: string): Set<string> {
  const weekday = weekdayOf(date);
  const running = new Set(
    (tables.calendar ?? []).filter((row) => runsInWeek(row, weekday, date)).map((row) => row.service_id)
  );
  for (const row of tables.calendarDates ?? []) {
    if (row.date !== date) continue;
    if (row.exception_type === "1") running.add(row.service_id);
    else running.delete(row.service_id);
  }
  return running;
}

export type ServiceCalendar = {
  /** Every date a service runs, in order. */
  datesOf: (serviceId: string) => string[];
  /** Which kind of day's timetable a date follows. Null when nothing runs. */
  kindOf: (date: string) => DepartureDay | null;
};

/**
 * Reads a feed's calendar by date. A plan only knows weekdays, Saturdays and
 * Sundays, so a holiday has to be given one of them: the one whose usual services
 * it has most in common with, since that's the timetable people get that day.
 */
export function serviceCalendar(tables: Pick<GtfsTables, "calendar" | "calendarDates">): ServiceCalendar {
  const exceptions = new Map<string, GtfsRow[]>();
  const special = new Set<string>();
  for (const row of tables.calendarDates ?? []) {
    exceptions.set(row.service_id, [...(exceptions.get(row.service_id) ?? []), row]);
    special.add(row.date);
  }
  const dates = new Map<string, string[]>();
  const kinds = new Map<string, DepartureDay | null>();

  function datesOf(serviceId: string): string[] {
    const known = dates.get(serviceId);
    if (known) return known;
    const running = new Set<string>();
    for (const row of tables.calendar ?? []) {
      if (row.service_id !== serviceId) continue;
      for (const date of datesBetween(row.start_date, row.end_date)) {
        if (row[weekdayOf(date)] === "1") running.add(date);
      }
    }
    for (const row of exceptions.get(serviceId) ?? []) {
      if (row.exception_type === "1") running.add(row.date);
      else running.delete(row.date);
    }
    const sorted = [...running].sort();
    dates.set(serviceId, sorted);
    return sorted;
  }

  function kindOf(date: string): DepartureDay | null {
    const known = kinds.get(date);
    if (known !== undefined) return known;
    const own = usualKind(date);
    const kind = special.has(date) ? closestKind(date, own) : own;
    kinds.set(date, kind);
    return kind;
  }

  function closestKind(date: string, own: DepartureDay): DepartureDay | null {
    const running = servicesOn(tables, date);
    if (running.size === 0) return null;
    const likeness = (kind: DepartureDay) => {
      const weekday = kind === own ? weekdayOf(date) : kind === "weekday" ? "wednesday" : kind;
      const usual = new Set(
        (tables.calendar ?? []).filter((row) => runsInWeek(row, weekday, date)).map((row) => row.service_id)
      );
      const shared = [...usual].filter((id) => running.has(id)).length;
      return shared / (usual.size + running.size - shared);
    };
    let best = own;
    for (const kind of ["weekday", "saturday", "sunday"] as const) {
      if (likeness(kind) > likeness(best)) best = kind;
    }
    return best;
  }

  return { datesOf, kindOf };
}

/**
 * A set of dates as GTFS writes one: a weekly pattern over a range, and the dates
 * that break it. Dates with no weekly pattern to them are listed one by one.
 */
export function calendarRows(serviceId: string, dates: string[]): { calendar: GtfsRow | null; calendarDates: GtfsRow[] } {
  const sorted = [...dates].sort();
  const runs = new Set(sorted);
  const range = datesBetween(sorted[0], sorted[sorted.length - 1]);
  const weekly = new Set(
    WEEKDAYS.filter((weekday) => {
      const all = range.filter((date) => weekdayOf(date) === weekday);
      return all.filter((date) => runs.has(date)).length * 2 > all.length;
    })
  );
  // A handful of dates isn't a weekly pattern, even when no week breaks it.
  const isWeekly = weekly.size > 0 && range.length > 7;
  return {
    calendar: isWeekly
      ? {
          service_id: serviceId,
          ...Object.fromEntries(WEEKDAYS.map((weekday) => [weekday, weekly.has(weekday) ? "1" : "0"])),
          start_date: sorted[0],
          end_date: sorted[sorted.length - 1],
        }
      : null,
    calendarDates: range.flatMap((date) => {
      const usual = isWeekly && weekly.has(weekdayOf(date));
      return usual === runs.has(date) ? [] : [{ service_id: serviceId, date, exception_type: usual ? "2" : "1" }];
    }),
  };
}
