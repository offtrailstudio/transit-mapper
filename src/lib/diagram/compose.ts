import type { TextMeasurer } from "../textMeasure";
import type { TransitMapData } from "../types";
import { arrangeBands } from "./bands";
import { breakName, LABEL_WEIGHT, placeLabels, type Box, type PlacedLabel } from "./labels";
import { BAND_SHARE, HOP, LatticeLayout, layoutOnLattice, type Point } from "./lattice";
import { buildNetwork, Network } from "./network";
import { DrawnLine, drawLines, flatten } from "./paths";
import { DiagramWater, drawWater, WaterFeatures } from "./water";

/**
 * The diagram: a map redrawn as evenly spaced stops on coloured bands at 45 and 90
 * degrees, one dot per line per stop, every name level. Works out where everything
 * goes; `svg.ts` draws it.
 */

export type DiagramStop = {
  /** Every stop drawn at this place: usually one, more where near-identical stops were merged. */
  stopIds: string[];
  name: string;
  /** The middle of its dots. */
  at: Point;
  label: PlacedLabel | null;
  hidden: boolean;
};

export type Diagram = {
  lines: DrawnLine[];
  stops: DiagramStop[];
  lineWidth: number;
  dotRadius: number;
  fontSize: number;
  /** Everything drawn, names included. */
  extent: Box;
  /** One stop-to-stop hop, as drawn. */
  hop: number;
  /** Where the layout's own zero point sits on the page. */
  origin?: Point;
  /** Rivers and shores, still in layout steps. */
  water: DiagramWater | null;
  /** Names that touch a line or each other because there was no clear place left. */
  clashes: number;
};

/** Sizes as a share of one stop-to-stop hop, while the map is big enough to need them. */
const LINE_SHARE = BAND_SHARE * 0.94;
const FONT_SHARE = 0.31;
/** Below this share of a hop, smaller type buys nothing and only gets hard to read. */
const MIN_FONT_SHARE = 0.15;
const DOT_SHARE = 0.31;

export type DiagramSpace = {
  width: number;
  height: number;
  /** Largest line and type a sparse map may grow to. */
  maxLineWidth: number;
  maxFontSize: number;
  /** 1 is the generator's own choice of type size, the largest that leaves every name clear. */
  textScale?: number;
};

type Prepared = {
  network: Network;
  layout: LatticeLayout;
  slots: ReturnType<typeof arrangeBands>;
  water: { features: WaterFeatures; drawn: DiagramWater } | null;
};

/** Laying out is the slow part and only depends on the map's stops and routes. */
const prepared = new WeakMap<TransitMapData["routes"], { stops: TransitMapData["stops"]; result: Prepared }>();

function prepare(data: TransitMapData, measure: TextMeasurer, aspect: number): Prepared {
  const known = prepared.get(data.routes);
  if (known && known.stops === data.stops) return known.result;
  const network = buildNetwork(data);
  // How wide each name is, in hops, broken as narrow as it goes.
  const width = (text: string) => measure(text, { fontSizePx: 100, fontWeight: LABEL_WEIGHT }) * (FONT_SHARE * 0.0085);
  const widths = network.nodes.map(({ name }) =>
    Math.min(...[1, 2, 3].map((rows) => Math.max(...(breakName(name, rows, width)?.map(width) ?? [Infinity]))))
  );
  // On a level run names go above and below in turn, so two hops share one name's width.
  const levelHop = (a: number, b: number) => Math.max(1, (widths[a] + widths[b]) / 4 + 0.22);
  const attempts = network.nodes.length > 50 ? 1 : network.nodes.length > 20 ? 2 : 4;
  let best: ReturnType<typeof layoutOnLattice> | null = null;
  let bestScore = Infinity;
  for (let seed = 1; seed <= attempts; seed++) {
    const candidate = layoutOnLattice(network, { seed, levelHop });
    const score = candidate.cost * (1 + 0.15 * Math.max(0, shapeOf(candidate.positions) / aspect - 1));
    if (score < bestScore) {
      best = candidate;
      bestScore = score;
    }
  }
  const layout = best!;
  const result: Prepared = { network, layout, slots: arrangeBands(network, layout), water: null };
  prepared.set(data.routes, { stops: data.stops, result });
  return result;
}

/** Width over height. */
function shapeOf(positions: Point[]): number {
  const xs = positions.map(([x]) => x);
  const ys = positions.map(([, y]) => y);
  return (Math.max(...xs) - Math.min(...xs) + HOP) / (Math.max(...ys) - Math.min(...ys) + HOP);
}

function extentOf(lines: DrawnLine[], labels: PlacedLabel[], lineWidth: number): Box {
  const box: Box = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  const include = (minX: number, minY: number, maxX: number, maxY: number) => {
    box.minX = Math.min(box.minX, minX);
    box.minY = Math.min(box.minY, minY);
    box.maxX = Math.max(box.maxX, maxX);
    box.maxY = Math.max(box.maxY, maxY);
  };
  const half = lineWidth / 2;
  for (const line of lines) for (const { at: [x, y] } of line.corners) include(x - half, y - half, x + half, y + half);
  for (const { box: b } of labels) include(b.minX, b.minY, b.maxX, b.maxY);
  return box;
}

function draw(
  { network, layout, slots }: Prepared,
  data: TransitMapData,
  measure: TextMeasurer,
  { hop, fontSize, lineWidth }: { hop: number; fontSize: number; lineWidth: number }
): Diagram {
  const step = hop / HOP;
  const lines = drawLines(network, layout, slots, { step, band: lineWidth / 0.94, width: lineWidth });
  const dotRadius = lineWidth * DOT_SHARE;
  const overrides = data.labelOverrides ?? {};

  const dots: Point[][] = network.nodes.map(() => []);
  for (const line of lines) for (const { node, at } of line.dots) dots[node].push(at);
  const level = network.nodes.map(() => 0);
  const near: number[][] = network.nodes.map(() => []);
  for (const { a, b } of network.edges) {
    near[a].push(b);
    near[b].push(a);
    const flat = layout.positions[a][1] === layout.positions[b][1] ? 1 : -1;
    level[a] += flat;
    level[b] += flat;
  }
  const overrideOf = (stopIds: string[]) => stopIds.map((id) => overrides[id]).find(Boolean);
  const { labels, clashes } = placeLabels(
    {
      stops: network.nodes.map((node, n) => ({
        name: node.name,
        dots: dots[n],
        level: level[n] >= 0,
        near: near[n],
        lines: network.lines.flatMap((line, l) => (line.nodes.includes(n) ? [l] : [])),
        override: overrideOf(node.stopIds),
      })),
      lines: lines.map((line) => flatten(line.corners)),
      lineWidth,
      dotRadius,
      fontSize,
    },
    measure
  );
  const labelOf = new Map(labels.map((label) => [label.node, label]));
  const stops = network.nodes.map((node, n): DiagramStop => {
    const xs = dots[n].map(([x]) => x);
    const ys = dots[n].map(([, y]) => y);
    return {
      stopIds: node.stopIds,
      name: node.name,
      at: [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2],
      label: labelOf.get(n) ?? null,
      hidden: overrideOf(node.stopIds)?.hidden ?? false,
    };
  });
  return { lines, stops, lineWidth, dotRadius, fontSize, hop, water: null, extent: extentOf(lines, labels, lineWidth), clashes };
}

/** The same diagram, larger or smaller. */
function scaleDiagram(diagram: Diagram, by: number): Diagram {
  const point = ([x, y]: Point): Point => [x * by, y * by];
  const box = ({ minX, minY, maxX, maxY }: Box): Box => ({ minX: minX * by, minY: minY * by, maxX: maxX * by, maxY: maxY * by });
  return {
    ...diagram,
    lineWidth: diagram.lineWidth * by,
    dotRadius: diagram.dotRadius * by,
    fontSize: diagram.fontSize * by,
    hop: diagram.hop * by,
    extent: box(diagram.extent),
    lines: diagram.lines.map((line) => ({
      ...line,
      corners: line.corners.map(({ at, radius }) => ({ at: point(at), radius: radius * by })),
      dots: line.dots.map(({ node, at }) => ({ node, at: point(at) })),
    })),
    stops: diagram.stops.map((stop) => ({
      ...stop,
      at: point(stop.at),
      label: stop.label && { ...stop.label, x: stop.label.x * by, top: stop.label.top * by, box: box(stop.label.box) },
    })),
  };
}

/** Lays the map out as a diagram as large as fits the space. Coordinates start wherever; see `extent`. */
export function computeDiagram(data: TransitMapData, space: DiagramSpace, measure: TextMeasurer, features?: WaterFeatures): Diagram | null {
  const ready = prepare(data, measure, space.width / space.height);
  if (ready.network.edges.length === 0) return null;
  if (features && ready.water?.features !== features) {
    ready.water = { features, drawn: drawWater(ready.network, ready.layout, features) };
  }
  // A first guess at the size, from the stops alone.
  const [across, down] = [0, 1].map((k) => {
    const places = ready.layout.positions.map((p) => p[k]);
    return (Math.max(...places) - Math.min(...places)) / HOP + 1;
  });
  let hop = Math.min(space.width / across, space.height / down);

  /** The whole diagram at the largest size that fits, with type a given share of a hop. */
  const sized = (share: number, scale: number): Diagram => {
    const largestFont = space.maxFontSize * (share / FONT_SHARE);
    // Below its largest line and type, everything on a diagram grows together.
    const inProportion = (at: number) => at * LINE_SHARE <= space.maxLineWidth && at * share <= largestFont;
    for (let round = 0; ; round++) {
      const drawn = draw(ready, data, measure, {
        hop,
        lineWidth: Math.min(hop * LINE_SHARE, space.maxLineWidth),
        fontSize: Math.min(hop * share, largestFont) * scale,
      });
      const { minX, minY, maxX, maxY } = drawn.extent;
      const fit = Math.min(space.width / (maxX - minX), space.height / (maxY - minY)) * 0.999;
      if ((fit >= 0.998 && fit < 1.015) || (inProportion(hop) && inProportion(hop * fit)) || round === 7) {
        hop *= fit;
        return scaleDiagram(drawn, fit);
      }
      hop *= fit;
    }
  };

  // The largest type that leaves every name clear.
  let best = { diagram: sized(FONT_SHARE, 1), share: FONT_SHARE };
  for (let share = FONT_SHARE * 0.88, worse = 0; best.diagram.clashes > 0 && share >= MIN_FONT_SHARE && worse < 3; share *= 0.88) {
    const diagram = sized(share, 1);
    if (diagram.clashes < best.diagram.clashes) {
      best = { diagram, share };
      worse = 0;
    } else worse++;
  }
  const scale = space.textScale ?? 1;
  const diagram = scale === 1 ? best.diagram : sized(best.share, scale);
  return { ...diagram, water: features ? ready.water!.drawn : null };
}
