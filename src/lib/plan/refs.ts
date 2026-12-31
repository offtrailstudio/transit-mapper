import type { Route, Stop, TransitMapData } from "../types";

/** A change that makes no sense for this plan. The message says why, and what would work instead. */
export class Refusal extends Error {}

export function refuse(reason: string): never {
  throw new Refusal(reason);
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** At most `max` things in words, so a refusal can list what there is without listing a whole network. */
export function listed(items: string[], max = 12): string {
  return items.length <= max ? items.join(", ") : `${items.slice(0, max).join(", ")} and ${items.length - max} more`;
}

function pick<T extends { id: string; name: string }>(ref: string, among: T[], none: () => string): T {
  const byId = among.find((item) => item.id === ref);
  if (byId) return byId;
  const named = among.filter((item) => same(item.name, ref));
  if (named.length > 1) {
    refuse(`"${ref}" could be any of ${named.length}. Use an id instead: ${listed(named.map((item) => item.id))}.`);
  }
  return named[0] ?? refuse(none());
}

/** A line by id, or by name in any case. */
export function findLine(plan: TransitMapData, ref: string): Route {
  return pick(ref, plan.routes, () =>
    plan.routes.length
      ? `There's no line called "${ref}". The plan has: ${listed(plan.routes.map((route) => route.name))}.`
      : `There's no line called "${ref}". The plan has no lines.`
  );
}

/** A stop this line serves, by id or name. */
export function findStopOn(plan: TransitMapData, route: Route, ref: string): Stop {
  const served = new Set(route.patterns.flatMap((pattern) => pattern.stopIds));
  const stops = plan.stops.filter((stop) => served.has(stop.id));
  return pick(ref, stops, () => `${route.name} doesn't stop at "${ref}". It serves: ${listed(stops.map((s) => s.name), 30)}.`);
}

/** Any stop in the plan, by id or name. */
export function findStop(plan: TransitMapData, ref: string): Stop {
  return pick(ref, plan.stops, () => `There's no stop called "${ref}" in the plan.`);
}

/** "HH:MM" → seconds after midnight. Hours run past 24 for trips after midnight, as in GTFS. */
export function clockSeconds(value: string): number {
  const match = /^(\d{1,2}):([0-5]\d)$/.exec(value.trim());
  if (!match || Number(match[1]) > 29) {
    return refuse(`"${value}" isn't a time. Use 24-hour HH:MM, like 07:05.`);
  }
  return Number(match[1]) * 3600 + Number(match[2]) * 60;
}

/** `prefix1`, `prefix2`… skipping any already taken. */
export function freshId(prefix: string, taken: { has(id: string): boolean }, from = 1): string {
  let n = from;
  while (taken.has(`${prefix}${n}`)) n += 1;
  return `${prefix}${n}`;
}
