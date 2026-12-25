import type { CatalogLeg } from "../lib/presets";
import { encodePolyline, nearestOnSegment, simplifyPath, type LngLatPair } from "../lib/polyline";
import type { GtfsRow } from "./parse";

/** Track detail kept in a catalog: well under a line's drawn width at street zoom. */
const SIMPLIFY_METERS = 8;

export type TimedStop = { stopId: string; arrival: number; departure: number };

/** "HH:MM:SS" → seconds. Hours run past 24 for trips after midnight. NaN when blank. */
export function gtfsSeconds(value: string | undefined): number {
  const match = /^(\d+):(\d{2}):(\d{2})$/.exec(value?.trim() ?? "");
  return match ? Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]) : Number.NaN;
}

/** `shapes.txt` rows → one ordered path per shape id. */
export function shapePaths(rows: GtfsRow[]): Map<string, LngLatPair[]> {
  const raw = new Map<string, { seq: number; point: LngLatPair }[]>();
  for (const row of rows) {
    const point: LngLatPair = [Number(row.shape_pt_lon), Number(row.shape_pt_lat)];
    if (!Number.isFinite(point[0]) || !Number.isFinite(point[1])) {
      continue;
    }
    const bucket = raw.get(row.shape_id);
    const entry = { seq: Number(row.shape_pt_sequence), point };
    if (bucket) {
      bucket.push(entry);
    } else {
      raw.set(row.shape_id, [entry]);
    }
  }
  const paths = new Map<string, LngLatPair[]>();
  for (const [id, points] of raw) {
    paths.set(
      id,
      points.sort((a, b) => a.seq - b.seq).map((p) => p.point)
    );
  }
  return paths;
}

/**
 * Where each stop sits along `shape`, as (segment, fraction), never moving
 * backwards. Solved for the whole trip at once rather than nearest-point stop by
 * stop, because a line that doubles back passes the same place twice and a
 * greedy match would jump to the wrong pass and lose everything between.
 */
function locateStops(stops: LngLatPair[], shape: LngLatPair[]): { segment: number; fraction: number }[] {
  const segments = shape.length - 1;
  const hits = stops.map((stop) =>
    Array.from({ length: segments }, (_, s) => nearestOnSegment(stop, shape[s], shape[s + 1]))
  );
  // best[s]: least total distance placing stops so far with the last at segment ≤ s.
  let best = new Float64Array(segments);
  const cameFrom: Int32Array[] = [];
  hits.forEach((row, i) => {
    const next = new Float64Array(segments);
    const choice = new Int32Array(segments);
    let running = Number.POSITIVE_INFINITY;
    let runningAt = 0;
    for (let s = 0; s < segments; s++) {
      const total = row[s].meters + (i === 0 ? 0 : best[s]);
      if (total < running) {
        running = total;
        runningAt = s;
      }
      next[s] = running;
      choice[s] = runningAt;
    }
    best = next;
    cameFrom.push(choice);
  });

  const placed: { segment: number; fraction: number }[] = [];
  let limit = segments - 1;
  for (let i = stops.length - 1; i >= 0; i--) {
    const segment = cameFrom[i][limit];
    placed[i] = { segment, fraction: hits[i][segment].fraction };
    limit = segment;
  }
  return placed;
}

function pointOn(shape: LngLatPair[], at: { segment: number; fraction: number }): LngLatPair {
  const a = shape[at.segment];
  const b = shape[at.segment + 1];
  return [a[0] + at.fraction * (b[0] - a[0]), a[1] + at.fraction * (b[1] - a[1])];
}

/**
 * One published trip → its stop-to-stop legs: scheduled moving time, scheduled
 * hold, and the piece of track between the two stops. A feed without a usable
 * shape still gives its times, over straight lines. Undefined when any stop is
 * untimed or the clock runs backwards — a partly timed trip can't be split into
 * honest legs.
 */
export function legsFromTrip(
  trip: TimedStop[],
  positions: LngLatPair[],
  shape: LngLatPair[] | undefined
): CatalogLeg[] | undefined {
  const placed = shape && shape.length >= 2 ? locateStops(positions, shape) : null;
  const legs: CatalogLeg[] = [];
  for (let i = 1; i < trip.length; i++) {
    const seconds = trip[i].arrival - trip[i - 1].departure;
    const isLast = i === trip.length - 1;
    const dwellSeconds = isLast ? 0 : trip[i].departure - trip[i].arrival;
    if (!(seconds >= 0) || !(dwellSeconds >= 0)) {
      return undefined;
    }
    let path: LngLatPair[] = [positions[i - 1], positions[i]];
    if (placed && shape) {
      const from = placed[i - 1];
      const to = placed[i];
      path = [
        pointOn(shape, from),
        ...shape.slice(from.segment + 1, to.segment + 1),
        pointOn(shape, to),
      ];
    }
    legs.push({ seconds, dwellSeconds, path: encodePolyline(simplifyPath(path, SIMPLIFY_METERS)) });
  }
  return legs;
}
