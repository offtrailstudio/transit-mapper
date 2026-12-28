import type { TextMeasurer } from "../textMeasure";
import type { TransitMapData } from "../types";
import { arrangeBands, type Slots } from "./bands";
import { breakName, LABEL_WEIGHT, placeLabels, type Box, type Hub, type PlacedLabel } from "./labels";
import { BAND_SHARE, HOP, LatticeLayout, layoutOnLattice, hopPoints, pointToSegment, segmentsCross, type Point } from "./lattice";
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
  /** Where so many lines meet that their dots would tangle: one big dot instead. */
  hub: Hub | null;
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
  /** How many names are set far from their own stop, nearer another (which counts for more), or very small. */
  astray: number;
};

/** Sizes as a share of one stop-to-stop hop, while the map is big enough to need them. */
const LINE_SHARE = BAND_SHARE * 0.94;
/** Lines that never run side by side have room to be bolder. */
const BOLDER = [1, 1.6, 1.2];
const FONT_SHARE = 0.31;
/** On a big map a hop is small, so names take up as much of it as they can. */
const LARGEST_FONT_SHARE = 0.44;
/** Below this share of a hop, smaller type buys nothing and only gets hard to read. */
const MIN_FONT_SHARE = 0.15;
/** What drawing one line across another costs, against the layout's own costs. */
const CROSSED = 4;
/** What a step down in type size costs, in names that sit badly. */
const SHRINK = 1.6;
const DOT_SHARE = 0.31;
/** On a thin line a dot takes up more of it, up to a size that can be seen across a room. */
const SMALL_DOT = { share: 0.48, radius: 14 };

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
  slots: Slots;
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
  // Two layouts that cost the same can look very different once the lines are drawn, so
  // a map small enough to be quick gets several tries.
  const attempts = network.nodes.length > 50 ? 1 : network.nodes.length > 20 ? 2 : 4;
  let best: Pick<Prepared, "layout" | "slots"> | null = null;
  let bestScore = Infinity;
  for (let seed = 1; seed <= attempts; seed++) {
    const layout = layoutOnLattice(network, { seed, levelHop });
    const slots = arrangeBands(network, layout);
    const shape = 1 + 0.15 * Math.max(0, shapeOf(layout.positions) / aspect - 1);
    const score = layout.cost * shape + (attempts > 1 ? crossingsIn(network, layout, slots) * CROSSED : 0);
    if (score < bestScore) {
      best = { layout, slots };
      bestScore = score;
    }
  }
  const result: Prepared = { network, ...best!, water: null };
  prepared.set(data.routes, { stops: data.stops, result });
  return result;
}

/** How often one line is drawn across another, short of the stops where they meet. */
function crossingsIn(network: Network, layout: LatticeLayout, slots: Slots): number {
  const lines = drawLines(network, layout, slots, { step: 1, band: BAND_SHARE * HOP, width: LINE_SHARE * HOP });
  const paths = lines.map(({ corners }) => flatten(corners));
  let crossings = 0;
  paths.forEach((one, i) =>
    paths.slice(i + 1).forEach((two) => {
      for (let p = 1; p < one.length; p++) {
        for (let q = 1; q < two.length; q++) {
          if (segmentsCross(one[p - 1], one[p], two[q - 1], two[q])) crossings++;
        }
      }
    })
  );
  return crossings;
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

/**
 * A dot for each line reads well while the lines run side by side. Where they come
 * from every direction the dots land on each other's lines, so one big dot stands
 * for them all, stretched to reach right across the widest corridor.
 */
function hubAt(node: number, { network, layout, slots }: Prepared, lines: DrawnLine[], flat: Point[][], lineWidth: number, dotRadius: number): Hub | null {
  const dots = lines.flatMap((line, l) => line.dots.filter((dot) => dot.node === node).map(({ at }) => ({ l, at })));
  if (new Set(dots.map(({ l }) => l)).size < 3) return null;
  const tangled = dots.some(({ l, at }, i) =>
    dots.some(
      (other, j) =>
        j !== i &&
        other.l !== l &&
        (Math.hypot(at[0] - other.at[0], at[1] - other.at[1]) < dotRadius * 2.2 ||
          flat[other.l].slice(1).some((p, k) => pointToSegment(at, flat[other.l][k], p) < lineWidth * 0.55))
    )
  );
  if (!tangled) return null;
  const meeting = network.edges.flatMap((edge, e) => (edge.a === node || edge.b === node ? [e] : []));
  const wide = meeting.reduce((best, e) => (slots[e].size > slots[best].size ? e : best));
  const { a, b } = network.edges[wide];
  const path = hopPoints(layout.positions[a], layout.positions[b], layout.shapes[wide]);
  const [near, next] = a === node ? [path[0], path[1]] : [path[path.length - 1], path[path.length - 2]];
  const length = Math.hypot(next[0] - near[0], next[1] - near[1]) || 1;
  const across: Point = [-(next[1] - near[1]) / length, (next[0] - near[0]) / length];
  const places = dots.map(({ at }) => at[0] * across[0] + at[1] * across[1]);
  const depths = dots.map(({ at }) => at[1] * across[0] - at[0] * across[1]);
  const depth = (Math.min(...depths) + Math.max(...depths)) / 2;
  const radius = Math.max(lineWidth * 0.95, Math.min(lineWidth * 1.9, (Math.max(...depths) - Math.min(...depths)) / 2 + lineWidth * 0.62));
  const end = (place: number): Point => [place * across[0] - depth * across[1], place * across[1] + depth * across[0]];
  const inset = Math.min((Math.max(...places) - Math.min(...places)) / 2, radius - lineWidth * 0.8);
  return { from: end(Math.min(...places) + inset), to: end(Math.max(...places) - inset), radius };
}

function draw(
  ready: Prepared,
  data: TransitMapData,
  measure: TextMeasurer,
  { hop, fontSize, lineWidth }: { hop: number; fontSize: number; lineWidth: number }
): Diagram {
  const { network, layout, slots } = ready;
  const step = hop / HOP;
  const lines = drawLines(network, layout, slots, { step, band: lineWidth / 0.94, width: lineWidth });
  const dotRadius = Math.max(lineWidth * DOT_SHARE, Math.min(lineWidth * SMALL_DOT.share, SMALL_DOT.radius));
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
  const flat = lines.map((line) => flatten(line.corners));
  const hubs = network.nodes.map((_, n) => hubAt(n, ready, lines, flat, lineWidth, dotRadius));
  hubs.forEach((hub, n) => {
    if (hub) dots[n] = [hub.from, hub.to];
  });
  const { labels, clashes, astray } = placeLabels(
    {
      stops: network.nodes.map((node, n) => ({
        name: node.name,
        dots: dots[n],
        level: level[n] >= 0,
        near: near[n],
        lines: network.lines.flatMap((line, l) => (line.nodes.includes(n) ? [l] : [])),
        hub: hubs[n] ?? undefined,
        override: overrideOf(node.stopIds),
      })),
      lines: flat,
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
      hub: hubs[n],
    };
  });
  return { lines, stops, lineWidth, dotRadius, fontSize, hop, water: null, extent: extentOf(lines, labels, lineWidth), clashes, astray };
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
      hub: stop.hub && { from: point(stop.hub.from), to: point(stop.hub.to), radius: stop.hub.radius * by },
      label: stop.label && { ...stop.label, x: stop.label.x * by, top: stop.label.top * by, size: stop.label.size * by, box: box(stop.label.box) },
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
  const lineShare = LINE_SHARE * (BOLDER[Math.max(...ready.slots.map((slot) => slot.size))] ?? 1);

  /** The whole diagram at the largest size that fits, with type a given share of a hop. */
  const sized = (share: number, scale: number): Diagram => {
    const largestFont = space.maxFontSize * Math.min(1, share / FONT_SHARE);
    // Below its largest line and type, everything on a diagram grows together.
    const inProportion = (at: number) => at * lineShare <= space.maxLineWidth && at * share <= largestFont;
    for (let round = 0; ; round++) {
      const drawn = draw(ready, data, measure, {
        hop,
        lineWidth: Math.min(hop * lineShare, space.maxLineWidth),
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
  const from = Math.max(FONT_SHARE, Math.min(LARGEST_FONT_SHARE, (space.maxFontSize * 0.55) / hop));
  // Each step smaller has to earn itself in names that sit better.
  const flaws = ({ clashes, astray }: Diagram, steps: number) => clashes * 4 + astray + steps * SHRINK;
  const first = sized(from, 1);
  let best = { diagram: first, share: from, flaws: flaws(first, 0) };
  for (let share = from * 0.88, steps = 1; best.flaws > steps * SHRINK && share >= MIN_FONT_SHARE; share *= 0.88, steps++) {
    const diagram = sized(share, 1);
    const found = flaws(diagram, steps);
    if (found < best.flaws) best = { diagram, share, flaws: found };
  }
  const scale = space.textScale ?? 1;
  const diagram = scale === 1 ? best.diagram : sized(best.share, scale);
  return { ...diagram, water: features ? ready.water!.drawn : null };
}
