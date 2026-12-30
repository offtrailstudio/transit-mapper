import { describe, expect, it } from "vitest";
import { computeExportLayout } from "../exportGeometry";
import { buildCardSvg, buildExportSvg } from "../exportSvg";
import type { TransitMapData } from "../types";
import { segmentNearBox, type Box } from "./labels";
import type { Point } from "./lattice";
import { pointToSegment, segmentsCross } from "./lattice";
import { buildNetwork } from "./network";
import { contrast, difference, GROUNDS, groundFor, legibility } from "./ground";
import { flatten } from "./paths";
import type { DiagramSheet } from "./sheet";
import { dotColor, outlined } from "./svg";
import { bayArea, busHub, hudson, kingstonVan, redHookVan } from "./testMaps";
import type { WaterFeatures } from "./water";

const sheetOf = (data: TransitMapData, water?: WaterFeatures): DiagramSheet =>
  computeExportLayout(data, "18x24", "schematic", { water }).sheet!;

const stopsOf = (data: TransitMapData, route = 0) => data.routes[route].patterns[0].stopIds;

/** How far a direction is from the nearest 45 degrees. */
function offAngle(a: Point, b: Point): number {
  const eighths = Math.atan2(b[1] - a[1], b[0] - a[0]) / (Math.PI / 4);
  return Math.abs(eighths - Math.round(eighths)) * 45;
}

const overlap = (a: Box, b: Box) => a.minX < b.maxX && a.maxX > b.minX && a.minY < b.maxY && a.maxY > b.minY;

const maps: [string, () => TransitMapData, WaterFeatures?][] = [
  ["the Kingston van", kingstonVan, hudson],
  ["the Red Hook van", redHookVan, hudson],
  ["five lines sharing corridors", bayArea],
  ["buses from every side meeting at two stops", busHub],
];

for (const [name, map, water] of maps) {
  describe(`the diagram of ${name}`, () => {
    const data = map();
    const sheet = sheetOf(data, water);
    const { diagram } = sheet;
    const labels = diagram.stops.flatMap(({ label }) => (label ? [label] : []));

    it("runs every line at 45 or 90 degrees", () => {
      for (const { corners } of diagram.lines) {
        corners.slice(1).forEach(({ at }, i) => expect(offAngle(corners[i].at, at)).toBeLessThan(0.01));
      }
    });

    it("draws the water at 45 or 90 degrees too", () => {
      expect(sheet.water?.rivers ?? []).toHaveLength(water ? 1 : 0);
      for (const { points } of sheet.water?.rivers ?? []) {
        points.slice(1).forEach((p, i) => expect(offAngle(points[i], p)).toBeLessThan(0.01));
      }
    });

    it("dots every line at every stop it calls at, in order", () => {
      data.routes.forEach((route, r) => {
        const drawn = diagram.lines[r].dots.map(({ node }) => diagram.stops[node].stopIds[0]);
        expect(drawn).toEqual(route.patterns[0].stopIds);
        // In order along the drawn line, not just in the list.
        const path = flatten(diagram.lines[r].corners);
        const distances = diagram.lines[r].dots.map(({ at }) => {
          let travelled = 0;
          let best = { gap: Infinity, along: 0 };
          path.slice(1).forEach((q, i) => {
            const p = path[i];
            const length = Math.hypot(q[0] - p[0], q[1] - p[1]);
            const t = length === 0 ? 0 : Math.max(0, Math.min(1, ((at[0] - p[0]) * (q[0] - p[0]) + (at[1] - p[1]) * (q[1] - p[1])) / length ** 2));
            const gap = Math.hypot(at[0] - p[0] - t * (q[0] - p[0]), at[1] - p[1] - t * (q[1] - p[1]));
            if (gap < best.gap - 1e-6) best = { gap, along: travelled + t * length };
            travelled += length;
          });
          expect(best.gap).toBeLessThan(1);
          return best.along;
        });
        distances.slice(1).forEach((d, i) => expect(d).toBeGreaterThan(distances[i]));
      });
    });

    it("spaces stops evenly", () => {
      const gaps = diagram.lines.flatMap(({ dots }) =>
        dots.slice(1).map(({ at, node }, i) => ({
          gap: Math.hypot(at[0] - dots[i].at[0], at[1] - dots[i].at[1]) / diagram.hop,
          // A hop beside a hub is as long as its corridor needs to turn in.
          besideHub: Boolean(diagram.stops[node].hub || diagram.stops[dots[i].node].hub),
        }))
      );
      const plain = gaps.filter(({ besideHub }) => !besideHub);
      const even = plain.filter(({ gap }) => gap > 0.75 && gap < 1.35).length;
      expect(even / plain.length).toBeGreaterThan(0.85);
      expect(Math.min(...gaps.map(({ gap }) => gap))).toBeGreaterThan(0.6);
      expect(Math.max(...gaps.map(({ gap }) => gap))).toBeLessThan(4.2);
    });

    it("names every stop, clear of the lines and of each other", () => {
      expect(labels).toHaveLength(diagram.stops.length);
      labels.forEach((a, i) => {
        for (const b of labels.slice(i + 1)) {
          expect(overlap(a.box, b.box), `${a.rows.join(" ")} on ${b.rows.join(" ")}`).toBe(false);
        }
        for (const { corners } of diagram.lines) {
          const path = flatten(corners);
          const hit = path.slice(1).some((p, k) => segmentNearBox(path[k], p, a.box, diagram.lineWidth / 2));
          expect(hit, `${a.rows.join(" ")} on a line`).toBe(false);
        }
      });
      expect(diagram.clashes).toBe(0);
    });

    it("keeps everything inside the map's part of the sheet", () => {
      const { extent } = diagram;
      expect(extent.minX).toBeGreaterThanOrEqual(0);
      expect(extent.maxX).toBeLessThanOrEqual(sheet.widthPx);
      expect(extent.minY).toBeGreaterThanOrEqual(sheet.window.minY);
      expect(extent.maxY).toBeLessThanOrEqual(sheet.window.maxY);
    });

    it("comes out the same every time", () => {
      const again = map();
      expect(buildExportSvg(computeExportLayout(again, "18x24", "schematic", { water }))).toBe(
        buildExportSvg(computeExportLayout(data, "18x24", "schematic", { water }))
      );
    });
  });
}

describe("lines that share a corridor", () => {
  const data = bayArea();
  const { diagram } = sheetOf(data);
  const dotsAt = (stopId: string) =>
    diagram.lines.flatMap(({ dots, routeId }) =>
      dots.filter(({ node }) => diagram.stops[node].stopIds.includes(stopId)).map(({ at }) => ({ at, routeId }))
    );

  it("run side by side, a band's width apart, with a dot each", () => {
    for (const stop of ["powl", "n16th", "glen"]) {
      const dots = dotsAt(stop).map(({ at }) => at);
      expect(dots).toHaveLength(4);
      const apart = dots.flatMap((a, i) => dots.slice(i + 1).map((b) => Math.hypot(a[0] - b[0], a[1] - b[1])));
      expect(Math.min(...apart)).toBeGreaterThan(diagram.lineWidth * 0.95);
      // The outermost two are three bands apart: four abreast, no gaps.
      expect(Math.max(...apart)).toBeLessThan(diagram.lineWidth * 3.6);
    }
  });

  it("keep their places from one stop to the next", () => {
    const order = (stop: string) => {
      const dots = dotsAt(stop);
      const [ax, ay] = dots[0].at;
      const far = dots.reduce((a, b) => (Math.hypot(b.at[0] - ax, b.at[1] - ay) > Math.hypot(a.at[0] - ax, a.at[1] - ay) ? b : a));
      const along = (p: Point) => (p[0] - ax) * (far.at[0] - ax) + (p[1] - ay) * (far.at[1] - ay);
      const routes = [...dots].sort((a, b) => along(a.at) - along(b.at)).map(({ routeId }) => routeId);
      return routes[0] < routes[routes.length - 1] ? routes : routes.reverse();
    };
    const trunk = ["mont", "powl", "civc", "n16th", "n24th", "glen", "balb"].map(order);
    for (const stop of trunk) expect(stop).toEqual(trunk[0]);
  });

  it("don't dot a stop they run through without stopping", () => {
    // Two lines pass 12th St on their way between West Oakland and Lake Merritt.
    expect(dotsAt("n12th").map(({ routeId }) => routeId).sort()).toEqual(["r1", "r2", "r5"]);
  });
});

describe("a stop where lines meet from every side", () => {
  const { diagram, texts, key } = sheetOf(busHub());
  const hubs = diagram.stops.filter(({ hub }) => hub);

  it("gets one long dot in place of a tangle of small ones", () => {
    expect(hubs.map(({ name }) => name).sort()).toEqual(["Bus Station", "Plaza"]);
    const svg = buildExportSvg(computeExportLayout(busHub(), "18x24", "schematic"));
    const small = diagram.lines.flatMap(({ dots }) => dots.filter(({ node }) => !diagram.stops[node].hub));
    // Each line's small dots, and two more on its sample in the key.
    expect(svg.match(/<circle/g)!.length).toBeLessThanOrEqual(small.length + key.length * 2);
  });

  it("covers every line that calls there", () => {
    for (const { hub, stopIds } of hubs) {
      const { from, to, radius } = hub!;
      for (const { dots } of diagram.lines) {
        for (const { node, at } of dots) {
          if (diagram.stops[node].stopIds[0] !== stopIds[0]) continue;
          expect(pointToSegment(at, from, to)).toBeLessThan(radius);
        }
      }
    }
  });

  it("keeps names off the long dots", () => {
    for (const { label } of diagram.stops) {
      for (const { hub } of hubs) expect(segmentNearBox(hub!.from, hub!.to, label!.box, hub!.radius)).toBe(false);
    }
  });

  it("isn't used where lines only run side by side", () => {
    const trunk = sheetOf(bayArea()).diagram.stops.filter(({ stopIds }) => ["powl", "n16th", "glen"].includes(stopIds[0]));
    expect(trunk.map(({ hub }) => hub)).toEqual([null, null, null]);
  });

  it("puts the key where nothing else is", () => {
    const boxes = [...diagram.stops.map(({ label }) => label!.box)];
    for (const { x, y, length } of key) {
      expect(boxes.some((box) => x < box.maxX && x + length > box.minX && y < box.maxY && y > box.minY)).toBe(false);
      for (const { corners } of diagram.lines) {
        const path = flatten(corners);
        expect(path.slice(1).some((p, i) => segmentNearBox(path[i], p, { minX: x, maxX: x + length, minY: y - 1, maxY: y + 1 }, diagram.lineWidth))).toBe(false);
      }
    }
    expect(texts.some(({ text }) => text === "Red")).toBe(true);
  });
});

describe("the colour a sheet is printed on", () => {
  it("shows up every line of the map", () => {
    for (const colors of [["#2F6B4F"], ["#f8c537"], ["#2a3f8f", "#125463"], ["#d62828", "#f7b801", "#2c6fb5", "#2a9d3a", "#7a3fa0"]]) {
      expect(legibility(groundFor(colors, true), colors, true), colors.join()).toBeGreaterThan(0.1);
    }
  });

  it("keeps names readable on land and water alike", () => {
    for (const { ink, land, water } of GROUNDS) {
      expect(difference(ink, land)).toBeGreaterThan(0.4);
      expect(difference(ink, water)).toBeGreaterThan(0.4);
    }
  });

  it("shows every route colour on every ground, by its own colour or an outline", () => {
    const steps = ["00", "33", "66", "99", "cc", "ff"];
    const colors = steps.flatMap((r) => steps.flatMap((g) => steps.map((b) => `#${r}${g}${b}`)));
    for (const ground of GROUNDS) {
      // The outline is the ink, which has to stand out from land and water both.
      expect(contrast(ground.ink, ground.land)).toBeGreaterThan(4.5);
      expect(contrast(ground.ink, ground.water)).toBeGreaterThan(4.5);
      for (const color of ["#2F6B4F", ...colors]) {
        const apart = Math.max(contrast(color, ground.land) / 3, difference(color, ground.land) / 0.15);
        expect(apart >= 1 || outlined([color], ground), `${color} on ${ground.id}`).toBe(true);
        expect(contrast(color, dotColor(color)), `the dots on ${color}`).toBeGreaterThan(3);
      }
    }
  });

  it("outlines a dark green van on the dark grounds only", () => {
    expect(GROUNDS.filter((ground) => outlined(["#2F6B4F"], ground)).map(({ id }) => id)).toEqual(["sea", "night"]);
    const strokes = (ground: "paper" | "night") =>
      buildExportSvg(computeExportLayout(kingstonVan(), "18x24", "schematic", { ground })).match(/stroke-linejoin="round"/g)!.length;
    expect(strokes("night")).toBe(strokes("paper") * 2);
  });

  it("can be chosen, and runs to every edge", () => {
    const layout = computeExportLayout(kingstonVan(), "18x24", "schematic", { ground: "night" });
    const night = GROUNDS.find(({ id }) => id === "night")!;
    expect(buildExportSvg(layout)).toContain(`<rect width="5400" height="7200" fill="${night.land}"/>`);
  });
});

describe("buildNetwork", () => {
  const line = (id: string, stopIds: string[]) => ({ id, name: id, routeColor: "#123456", patterns: [{ id: `${id}-p`, stopIds }] });
  const stop = (id: string, lng: number, lat = 41, name = id) => ({ id, name, lng, lat });

  it("threads an express through the stops it skips", () => {
    const network = buildNetwork({
      version: 3,
      title: "",
      stops: [stop("a", -74), stop("b", -73.9, 41.002), stop("c", -73.8, 40.998), stop("d", -73.7)],
      routes: [line("local", ["a", "b", "c", "d"]), line("express", ["a", "d"])],
    });
    expect(network.edges).toHaveLength(3);
    expect(network.lines[1].nodes).toEqual([0, 1, 2, 3]);
    expect(network.lines[1].calls).toEqual([true, false, false, true]);
  });

  it("leaves a real shortcut alone", () => {
    const network = buildNetwork({
      version: 3,
      title: "",
      stops: [stop("a", -74), stop("b", -73.9, 41.2), stop("c", -73.8)],
      routes: [line("local", ["a", "b", "c"]), line("direct", ["a", "c"])],
    });
    expect(network.edges).toHaveLength(3);
  });

  it("joins two operators' records of one station, but not two stops with a common name", () => {
    const network = buildNetwork({
      version: 3,
      title: "",
      stops: [
        stop("a", -73.9, 40.935, "Yonkers"),
        stop("b", -73.9, 40.939, "Yonkers, NY"),
        stop("c", -73.9, 41.2, "Main St"),
        stop("d", -73.9, 41.3, "Main St"),
      ],
      routes: [line("one", ["a", "c"]), line("two", ["b", "d"])],
    });
    expect(network.nodes.map(({ name }) => name)).toEqual(["Yonkers", "Main St", "Main St"]);
  });

  it("leaves out hidden routes and stops nothing serves", () => {
    const network = buildNetwork({
      version: 3,
      title: "",
      stops: [stop("a", -74), stop("b", -73.9), stop("c", -73.8), stop("spare", -73.7)],
      routes: [line("shown", ["a", "b"]), { ...line("off", ["b", "c"]), hidden: true }],
    });
    expect(network.nodes).toHaveLength(2);
    expect(network.lines).toHaveLength(1);
  });
});

describe("the river", () => {
  it("is left off where one hop crosses a whole region", () => {
    const map = kingstonVan();
    // The same van route, blown up to the size of a continent.
    const far = { ...map, stops: map.stops.map((s) => ({ ...s, lng: -90 + (s.lng + 73.95) * 60, lat: 40 + (s.lat - 42) * 60 })) };
    const river: WaterFeatures = { rivers: [{ name: "Long", size: 1, points: [[-88, 48], [-89, 32]] }], areas: [] };
    expect(computeExportLayout(far, "18x24", "schematic", { water: river }).sheet!.water?.rivers ?? []).toEqual([]);
  });

  const crossings = (data: TransitMapData) => {
    const sheet = sheetOf(data, hudson);
    const [river] = sheet.water!.rivers;
    const path = flatten(sheet.diagram.lines[0].corners);
    // A hair to one side, in case the river turns exactly on the line.
    const bank = river.points.map(([x, y]): Point => [x + 1.7, y + 0.9]);
    return path.slice(1).flatMap((p, i) => bank.slice(1).filter((q, k) => segmentsCross(path[i], p, bank[k], q))).length;
  };

  it("is crossed once by a van that crosses it once", () => {
    expect(crossings(kingstonVan())).toBe(1);
  });

  it("isn't crossed by a van that stays on one bank", () => {
    expect(crossings(redHookVan())).toBe(0);
  });
});

describe("a schematic sheet", () => {
  it("has no caption: the title, the routes and the address are all it says", () => {
    const words = sheetOf(kingstonVan()).texts.map(({ text }) => text);
    expect(words[0]).toBe("Tivoli to Kingston van");
    expect(words.at(-1)).toMatch(/transitkeeper\.com$/);
    for (const map of [kingstonVan(), busHub()]) {
      expect(buildExportSvg(computeExportLayout(map, "18x24", "schematic"))).not.toMatch(/each dot|long dot|not to scale/i);
    }
  });

  it("keeps dots big enough to see on a map of a hundred stops", () => {
    const stops = Array.from({ length: 100 }, (_, i) => ({ id: `s${i}`, name: `Stop ${i}`, lng: -74 + Math.floor(i / 25) * 0.4, lat: 41 + (i % 25) * 0.02 }));
    const routes = [0, 1, 2, 3].map((r) => ({
      id: `r${r}`,
      name: `Line ${r}`,
      routeColor: "#c1272d",
      patterns: [{ id: `p${r}`, stopIds: stops.slice(r * 25, r * 25 + 25).map(({ id }) => id) }],
    }));
    const { diagram } = sheetOf({ version: 3, title: "Big", stops, routes });
    // At least a sixteenth of an inch across, printed at 300 dots an inch.
    expect(diagram.dotRadius * 2).toBeGreaterThan(300 / 16);
  });

  it("draws no words from the map unescaped", () => {
    const data = kingstonVan();
    data.title = "Buses & <vans>";
    data.stops[0].name = '5th "Ave" & <Main>';
    const svg = buildExportSvg(computeExportLayout(data, "18x24", "schematic"));
    expect(svg).toContain("Buses &amp; &lt;vans&gt;");
    expect(svg).not.toContain("<Main>");
  });

  it("says how often a route runs only when somebody chose that", () => {
    const data = kingstonVan();
    const words = () => sheetOf({ ...data, routes: [...data.routes] }).texts.map(({ text }) => text).join("|");
    data.routes[0] = { ...data.routes[0], routeType: "bus", headwayMin: 10 };
    expect(words()).not.toContain("Every");
    data.routes[0] = { ...data.routes[0], headwayMin: 120 };
    expect(words()).toContain("Every 2 hours");
  });

  it("puts a hand-placed name on the side that was asked for", () => {
    const data = kingstonVan();
    const id = stopsOf(data)[1];
    data.labelOverrides = { [id]: { angle: 270 } };
    const station = computeExportLayout(data, "18x24", "schematic").stations.find((s) => s.id === id)!;
    expect(station.labelX).toBeLessThan(station.x);
    expect(station.labelAngle).toBe(270);
  });

  it("copes with an empty map, and with one stop", () => {
    const empty: TransitMapData = { version: 3, title: "", stops: [], routes: [] };
    expect(buildExportSvg(computeExportLayout(empty, "12x16", "schematic"))).toContain("</svg>");
    const one = { ...empty, stops: [{ id: "a", name: "A", lng: -74, lat: 41 }] };
    expect(computeExportLayout(one, "12x16", "schematic").stations).toEqual([]);
    expect(buildCardSvg(computeExportLayout(one, "12x16", "schematic"))).toBe("");
  });

  it("fits a card to the drawing, with names and without a title", () => {
    const svg = buildCardSvg(computeExportLayout(kingstonVan(), "12x16", "schematic", { water: hudson }));
    expect(svg).toContain("Bard College");
    expect(svg).not.toContain("Tivoli to Kingston van");
  });
});
