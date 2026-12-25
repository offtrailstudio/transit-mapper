import { describe, expect, it } from "vitest";
import { decodePolyline, encodePolyline, LngLatPair, pathMeters, simplifyPath } from "./polyline";

describe("polyline", () => {
  it("decodes the format's reference example into [lng, lat] order", () => {
    expect(decodePolyline("_p~iF~ps|U_ulLnnqC_mqNvxq`@")).toEqual([
      [-120.2, 38.5],
      [-120.95, 40.7],
      [-126.453, 43.252],
    ]);
  });

  it("round-trips to five decimal places", () => {
    const path: LngLatPair[] = [
      [-73.93814, 41.707],
      [-73.93814, 41.707],
      [-73.97738, 40.75315],
    ];
    expect(decodePolyline(encodePolyline(path))).toEqual(path);
  });

  it("simplifies away points on the line and keeps real bends", () => {
    const path: LngLatPair[] = [
      [0, 0],
      [0.01, 0.00001],
      [0.02, 0],
      [0.02, 0.02],
    ];
    expect(simplifyPath(path, 8)).toEqual([path[0], path[2], path[3]]);
    expect(pathMeters([[0, 0], [0.01, 0]])).toBeCloseTo(1113.2, 1);
  });
});
