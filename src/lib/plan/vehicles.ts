import type { Stop } from "../types";
import type { TravelTime } from "./retime";

/** One trip as a vehicle sees it: where and when it starts and ends. */
export type Run = { startStop: Stop; startSec: number; endStop: Stop; endSec: number };

/** Past this many trips the matching gets slow, and a whole city's fleet isn't one pool anyway. */
export const MAX_RUNS = 1000;

/**
 * The fewest vehicles that could run every trip: each takes its next trip as
 * soon as it can get there, empty if need be. Real fleets need more, for breaks,
 * refuelling and spares. Null when there are too many trips to work it out.
 *
 * It's a minimum path cover: every trip that can hand its vehicle to a later one
 * saves a vehicle, so this finds the most such handovers (bipartite matching).
 */
export function fewestVehicles(runs: Run[], travel: TravelTime, layoverSec: number): number | null {
  if (runs.length > MAX_RUNS) return null;
  const sorted = [...runs].sort((a, b) => a.startSec - b.startSec);
  const follows = sorted.map((run) =>
    sorted.flatMap((next, j) => {
      const ready = run.endSec + layoverSec;
      if (next === run || ready > next.startSec) return [];
      const empty = run.endStop.id === next.startStop.id ? 0 : travel(run.endStop, next.startStop);
      return ready + empty <= next.startSec ? [j] : [];
    })
  );
  const takenBy = new Array<number>(sorted.length).fill(-1);
  const handOver = (i: number, tried: Set<number>): boolean =>
    follows[i].some((j) => {
      if (tried.has(j)) return false;
      tried.add(j);
      if (takenBy[j] !== -1 && !handOver(takenBy[j], tried)) return false;
      takenBy[j] = i;
      return true;
    });
  let saved = 0;
  sorted.forEach((_, i) => {
    if (handOver(i, new Set())) saved += 1;
  });
  return sorted.length - saved;
}
