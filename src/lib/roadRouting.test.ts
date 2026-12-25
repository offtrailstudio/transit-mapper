import { describe, expect, it, vi } from "vitest";
import { encodePolyline, LngLatPair } from "./polyline";
import { departAt, fetchRoadRoute } from "./roadRouting";
import { Stop } from "./types";

const stopsAt = (n: number): Stop[] =>
  Array.from({ length: n }, (_, i) => ({ id: `s${i}`, name: `S${i}`, lng: i / 100, lat: 0 }));

/** Answers like the Directions API: one line, two geometry segments and 60 s per leg. */
function directions(url: string): Response {
  const coords = url.split("/driving/")[1].split("?")[0].split(";");
  const line: LngLatPair[] = [];
  coords.forEach((pair, i) => {
    const lng = Number(pair.split(",")[0]);
    if (i > 0) line.push([lng - 0.005, 0.001]);
    line.push([lng, 0]);
  });
  return Response.json({
    code: "Ok",
    routes: [
      {
        geometry: encodePolyline(line),
        legs: coords.slice(1).map(() => ({ duration: 60, annotation: { distance: [1, 1] } })),
      },
    ],
    waypoints: coords.map((_, i) => ({ distance: i })),
  });
}

describe("departAt", () => {
  it("picks the next matching day, never today", () => {
    const friday = new Date(2026, 11, 25, 7, 45);
    expect(departAt({ day: "weekday", time: "10:00" }, friday)).toBe("2026-12-30T10:00");
    expect(departAt({ day: "sunday", time: "09:30" }, friday)).toBe("2026-12-27T09:30");
    const wednesday = new Date(2026, 11, 30, 7, 45);
    expect(departAt({ day: "weekday", time: "10:00" }, wednesday)).toBe("2027-01-06T10:00");
  });
});

describe("fetchRoadRoute", () => {
  it("cuts the returned line back into stop-to-stop legs", async () => {
    const fetchImpl = vi.fn(async (url: string) => directions(url));
    const { legs, snapMeters } = await fetchRoadRoute(stopsAt(3), {
      token: "pk.t",
      departAt: "2026-12-30T10:00",
      fetchImpl,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(new URL(fetchImpl.mock.calls[0][0]).searchParams.get("depart_at")).toBe("2026-12-30T10:00");
    expect(legs.map((leg) => [leg.seconds, leg.path[0][0], leg.path.at(-1)![0]])).toEqual([
      [60, 0, 0.01],
      [60, 0.01, 0.02],
    ]);
    expect(snapMeters).toEqual([0, 1, 2]);
  });

  it("splits a route past the 25-stop limit, sharing the stop at the seam", async () => {
    const fetchImpl = vi.fn(async (url: string) => directions(url));
    const { legs, snapMeters } = await fetchRoadRoute(stopsAt(30), {
      token: "pk.t",
      departAt: "2026-12-30T10:00",
      fetchImpl,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(legs).toHaveLength(29);
    expect(snapMeters).toHaveLength(30);
    expect(legs[24].path[0][0]).toBeCloseTo(0.24);
  });

  it("explains a failure instead of passing on a status code", async () => {
    const refuse = (status: number, body: object) => async () => Response.json(body, { status });
    const options = { token: "pk.t", departAt: "2026-12-30T10:00" };
    await expect(
      fetchRoadRoute(stopsAt(2), { ...options, fetchImpl: refuse(403, { message: "Forbidden" }) })
    ).rejects.toThrow(/token/);
    await expect(
      fetchRoadRoute(stopsAt(2), { ...options, fetchImpl: refuse(200, { code: "NoRoute", routes: [] }) })
    ).rejects.toThrow(/No road connects/);
  });
});
