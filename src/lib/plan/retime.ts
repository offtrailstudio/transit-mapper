import type { Stop, Trip, TripStopTime } from "../types";

/** Moving seconds between two places, not counting any stop. */
export type TravelTime = (from: Stop, to: Stop) => number;

const wholeMinutes = (seconds: number) => Math.round(seconds / 60) * 60;

/** Index pairs of the longest run of stops both sequences make in the same order. */
function sharedStops(before: Stop[], after: Stop[]): [number, number][] {
  const best = Array.from({ length: before.length + 1 }, () => new Array<number>(after.length + 1).fill(0));
  for (let i = before.length - 1; i >= 0; i--) {
    for (let j = after.length - 1; j >= 0; j--) {
      best[i][j] =
        before[i].id === after[j].id ? best[i + 1][j + 1] + 1 : Math.max(best[i + 1][j], best[i][j + 1]);
    }
  }
  const pairs: [number, number][] = [];
  let i = 0;
  let j = 0;
  while (i < before.length && j < after.length) {
    if (before[i].id === after[j].id) {
      pairs.push([i++, j++]);
    } else if (best[i + 1][j] >= best[i][j + 1]) {
      i += 1;
    } else {
      j += 1;
    }
  }
  return pairs;
}

const isPlace = (a: Stop, b: Stop) => a.lng === b.lng && a.lat === b.lat;

/** Whether the hop from each stop to the next is over the same ground. */
const isSame = (before: Stop[], i: number, after: Stop[], j: number) =>
  isPlace(before[i], after[j]) && isPlace(before[i + 1], after[j + 1]);

/** Estimated seconds from the first stop to each one, boarding at every stop on the way. */
function estimate(stops: Stop[], travel: TravelTime, boardingSec: number): number[] {
  const at = [0];
  for (let i = 1; i < stops.length; i++) {
    at.push(at[i - 1] + travel(stops[i - 1], stops[i]) + (i > 1 ? boardingSec : 0));
  }
  return at;
}

/**
 * Moves a trip from one stop sequence to another. Stops it still makes keep
 * their timetabled running times; only the part that changed is estimated, as
 * the difference the change makes to an estimate of that part. The first stop
 * that both share keeps its clock time, so everything after a longer way round
 * runs later, and a new stop before the old start means setting off earlier.
 */
export function retimeTrip(
  trip: Trip,
  before: Stop[],
  after: Stop[],
  travel: TravelTime,
  boardingSec: number
): Trip {
  const shared = sharedStops(before, after);
  // Nothing in common: a different trip that happens to leave at the same time.
  if (shared.length === 0) {
    return { ...trip, stopTimes: undefined };
  }
  const [firstOld, firstNew] = shared[0];
  const times = trip.stopTimes?.length === before.length ? trip.stopTimes : null;

  // Seconds on the old trip's clock at which the new one leaves its first stop.
  const lead = estimate(after.slice(0, firstNew + 1), travel, boardingSec);
  const leadSec = wholeMinutes(lead[firstNew] + (firstNew > 0 ? boardingSec : 0));
  if (!times) {
    const cut = estimate(before.slice(0, firstOld + 1), travel, boardingSec)[firstOld];
    const cutSec = wholeMinutes(cut + (firstOld > 0 ? boardingSec : 0));
    return { ...trip, departureSec: Math.max(0, trip.departureSec + cutSec - leadSec), stopTimes: undefined };
  }

  const out: TripStopTime[] = after.map((stop) => ({ stopId: stop.id, arrivalSec: 0, departureSec: 0 }));
  const anchor = times[firstOld];
  const startSec = (firstNew > 0 ? anchor.arrivalSec : anchor.departureSec) - leadSec;
  for (let j = 0; j < firstNew; j++) {
    const at = startSec + wholeMinutes(lead[j]);
    out[j] = { ...out[j], arrivalSec: at, departureSec: at };
  }

  let clock = firstNew > 0 ? anchor.arrivalSec : anchor.departureSec;
  for (let k = 0; k < shared.length; k++) {
    const [oldAt, newAt] = shared[k];
    const isEnd = newAt === 0 || newAt === after.length - 1;
    const hold = isEnd ? 0 : times[oldAt].departureSec - times[oldAt].arrivalSec;
    out[newAt] = { ...out[newAt], arrivalSec: clock, departureSec: clock + hold };
    clock += hold;

    const [nextOld, nextNew] = shared[k + 1] ?? [null, after.length - 1];
    if (nextNew === newAt) break;
    if (nextOld === oldAt + 1 && nextNew === newAt + 1 && isSame(before, oldAt, after, newAt)) {
      // An untouched hop keeps its time, and spends no lookup.
      clock += times[nextOld].arrivalSec - times[oldAt].departureSec;
      continue;
    }
    const newPart = estimate(after.slice(newAt, nextNew + 1), travel, boardingSec);
    const newTotal = newPart[newPart.length - 1];
    let total = newTotal;
    if (nextOld !== null) {
      const oldPart = estimate(before.slice(oldAt, nextOld + 1), travel, boardingSec);
      const oldTotal = oldPart[oldPart.length - 1];
      let moving = times[nextOld].arrivalSec - times[oldAt].departureSec;
      for (let i = oldAt + 1; i < nextOld; i++) {
        moving -= times[i].departureSec - times[i].arrivalSec;
      }
      // Longer adds the extra minutes. Shorter scales down, so it can never reach zero.
      if (newTotal > oldTotal) total = wholeMinutes(moving + newTotal - oldTotal);
      else if (newTotal < oldTotal) total = Math.max(60, wholeMinutes((moving * newTotal) / oldTotal));
      else total = moving;
    } else {
      // Past the old last stop, which is now one to board at.
      total = wholeMinutes(newTotal + boardingSec);
    }
    for (let j = newAt + 1; j < nextNew; j++) {
      const share = newTotal > 0 ? newPart[j - newAt] / newTotal : (j - newAt) / (nextNew - newAt);
      const at = clock + wholeMinutes(total * share);
      out[j] = { ...out[j], arrivalSec: at, departureSec: at };
    }
    clock += total;
    if (nextOld === null) out[nextNew] = { ...out[nextNew], arrivalSec: clock, departureSec: clock };
  }

  return {
    ...trip,
    departureSec: Math.max(0, trip.departureSec + startSec),
    stopTimes: out.map((time) => ({
      stopId: time.stopId,
      arrivalSec: time.arrivalSec - startSec,
      departureSec: time.departureSec - startSec,
    })),
  };
}
