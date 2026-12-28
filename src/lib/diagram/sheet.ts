import type { TextMeasurer } from "../textMeasure";
import { DEFAULT_ROUTE_TYPE, defaultHeadwayForRouteType } from "../lineKinds";
import type { TransitMapData } from "../types";
import { computeDiagram, Diagram } from "./compose";
import { GROUNDS, groundFor, type Ground, type GroundId } from "./ground";
import { breakName, segmentNearBox, type Box } from "./labels";
import { HOP, type Point } from "./lattice";
import { flatten } from "./paths";
import type { DiagramWater, WaterFeatures } from "./water";

/**
 * A printed sheet. One colour to the edges, the title in its top corner, and the map
 * given everything else. The key goes wherever the map leaves room for it.
 */

export type SheetText = { text: string; x: number; y: number; size: number; weight: number; align?: "start" | "end"; spacing?: number };
export type KeyEntry = { color: string; x: number; y: number; length: number; lineWidth: number };

export type DiagramSheet = {
  widthPx: number;
  heightPx: number;
  ground: Ground;
  /** Moved into place on the sheet already. */
  diagram: Diagram;
  /** The part of the sheet the map keeps to. Water runs past it, to the edges. */
  window: Box;
  water: PlacedWater | null;
  texts: SheetText[];
  key: KeyEntry[];
};

export type PlacedWater = {
  rivers: { width: number; points: Point[] }[];
  areas: Point[][];
  strips: { width: number; points: Point[] }[];
  /** A river's name, set along its longest open reach. */
  names: { text: string; at: Point; turn: number; size: number }[];
  /** How far corners are rounded. */
  radius: number;
};

/** Sizes on an 18 x 24 in sheet; others scale with its width. */
const REFERENCE_WIDTH = 5400;
const BOLD = 700;
const REGULAR = 400;

function describeEnds(data: TransitMapData, route: TransitMapData["routes"][number]): string {
  const ids = route.patterns[0]?.stopIds ?? [];
  const nameOf = (id: string | undefined) => data.stops.find((stop) => stop.id === id)?.name ?? "";
  const [from, to] = [nameOf(ids[0]), nameOf(ids[ids.length - 1])];
  if (!from || !to) return "";
  // "Antioch to Millbrae: Antioch to Millbrae" says it twice.
  const said = (name: string) => route.name.toLowerCase().includes(name.toLowerCase().split(/[\s/,]+/)[0]);
  return said(from) && said(to) ? "" : `${from} to ${to}`;
}

function howOften({ headwayMin: minutes, routeType }: TransitMapData["routes"][number]): string {
  // Every route starts out with its type's usual frequency. Only one somebody chose is news.
  if (!minutes || minutes === defaultHeadwayForRouteType(routeType ?? DEFAULT_ROUTE_TYPE)) return "";
  if (minutes % 60 === 0) return minutes === 60 ? "Every hour" : `Every ${minutes / 60} hours`;
  return `Every ${Number(minutes.toFixed(1))} min`;
}

function fitText(text: string, size: number, weight: number, room: number, measure: TextMeasurer, spacing = 0): string {
  const width = (t: string) => measure(t, { fontSizePx: size, fontWeight: weight, letterSpacingPx: spacing });
  if (width(text) <= room) return text;
  let kept = text;
  while (kept.length > 1 && width(`${kept.trimEnd()}…`) > room) kept = kept.slice(0, -1);
  return `${kept.trimEnd()}…`;
}

export type SheetOptions = {
  widthPx: number;
  heightPx: number;
  marginPx: number;
  textScale?: number;
  water?: WaterFeatures;
  /** The colour to print on. Left out, whichever shows this map's lines best. */
  ground?: GroundId;
  footer: string;
};

export function composeSheet(data: TransitMapData, options: SheetOptions, ask: TextMeasurer): DiagramSheet {
  // Type is tried at many sizes on the way to one that fits. Widths scale with size, so
  // ask about each name once, at one size, and let the measurer remember it.
  const measure: TextMeasurer = (text, { fontSizePx, fontWeight, letterSpacingPx = 0 }) =>
    (ask(text, { fontSizePx: 100, fontWeight }) * fontSizePx) / 100 + text.length * letterSpacingPx;
  const { widthPx, heightPx } = options;
  const k = widthPx / REFERENCE_WIDTH;
  const margin = options.marginPx;
  const inner = widthPx - margin * 2;
  const routes = data.routes.filter((route) => !route.hidden && (route.patterns[0]?.stopIds.length ?? 0) > 1);
  const texts: SheetText[] = [];

  // Title: as large as it fits on one line, or two if it's long.
  const spacingFor = (size: number) => -size * 0.03;
  const titleWidth = (text: string, size: number) => measure(text, { fontSizePx: size, fontWeight: BOLD, letterSpacingPx: spacingFor(size) });
  let y = margin;
  const title = data.title.trim();
  if (title) {
    const largest = 340 * k;
    let size = Math.min(largest, (largest * inner) / titleWidth(title, largest));
    let rows = [title];
    if (size < largest * 0.62) {
      rows = breakName(title, 2, (text) => titleWidth(text, 100)) ?? [title];
      size = Math.min(largest * 0.8, (100 * inner) / Math.max(...rows.map((row) => titleWidth(row, 100))));
    }
    rows.forEach((row, i) => {
      y += size * (i === 0 ? 0.74 : 1.02);
      texts.push({ text: row, x: margin, y, size, weight: BOLD, spacing: spacingFor(size) });
    });
    // One line needs no key: say where it goes under its name instead.
    const only = routes.length === 1 ? noteFor(data, routes[0]) : "";
    if (only) {
      const noteSize = 104 * k;
      y += size * 0.2 + noteSize * 1.15;
      texts.push({ text: fitText(only, noteSize, REGULAR, inner, measure), x: margin, y, size: noteSize, weight: REGULAR });
    }
    y += size * 0.24;
  }

  const small = 56 * k;
  const footerY = heightPx - margin;
  const print: SheetText = { text: SMALL_PRINT, x: margin, y: footerY, size: small, weight: REGULAR };
  texts.push(print);
  texts.push({ text: options.footer, x: widthPx - margin, y: footerY, size: small, weight: BOLD, align: "end" });

  const air = 150 * k;
  const drawIn = (bottom: number) => {
    const space = { minX: margin, maxX: widthPx - margin, minY: title ? y + air : margin, maxY: bottom };
    const found = computeDiagram(
      data,
      {
        width: space.maxX - space.minX,
        height: Math.max(space.maxY - space.minY, heightPx * 0.2),
        maxLineWidth: 190 * k,
        maxFontSize: 150 * k,
        textScale: options.textScale,
      },
      measure,
      options.water
    );
    if (!found) return null;
    const dx = (space.minX + space.maxX - found.extent.minX - found.extent.maxX) / 2;
    const dy = (space.minY + space.maxY - found.extent.minY - found.extent.maxY) / 2;
    return { water: found.water, diagram: moveDiagram(found, dx, dy) };
  };

  const lowest = footerY - small * 1.6 - air * 0.8;
  let drawn = drawIn(lowest);
  let key: KeyEntry[] = [];
  if (routes.length > 1 || (routes.length === 1 && !title)) {
    // The key tucks into whatever corner the map leaves empty. Only a map that fills
    // the sheet has to move up and make room for one along the bottom.
    const blocks = [1, 2, 3].filter((columns) => columns <= routes.length).map((columns) => keyBlock(data, routes, columns, inner, k, measure));
    let placed = drawn && findRoom(drawn.diagram, blocks, { minX: margin, maxX: widthPx - margin, minY: y + air * 0.5, maxY: footerY - small * 2.6 }, air * 0.75);
    if (!placed) {
      const block = blocks.filter(({ whole }) => whole).pop() ?? blocks[blocks.length - 1];
      const top = footerY - small * 2.6 - block.height;
      drawn = drawIn(top - air);
      placed = { block, x: margin, y: top };
    }
    const { block, x, y: top } = placed;
    key = block.key.map((entry) => ({ ...entry, x: entry.x + x, y: entry.y + top }));
    texts.push(...block.texts.map((text) => ({ ...text, x: text.x + x, y: text.y + top })));
  }

  const whole: Box = { minX: 0, minY: 0, maxX: widthPx, maxY: heightPx };
  const window: Box = { minX: 0, minY: title ? y : 0, maxX: widthPx, maxY: lowest };
  const empty: Diagram = { lines: [], stops: [], lineWidth: 0, dotRadius: 0, fontSize: 0, hop: 0, extent: window, clashes: 0, astray: 0, water: null };
  const diagram = drawn?.diagram ?? empty;
  if (diagram.stops.some(({ hub }) => hub)) print.text = SMALL_PRINT_WITH_HUBS;
  const taken = texts.map((text) => boxOf(text, measure));
  const water = drawn?.water ? placeWater(diagram, drawn.water, whole, taken, measure) : null;
  const wet = Boolean(water && (water.rivers.length > 0 || water.areas.length > 0));
  const ground = GROUNDS.find(({ id }) => id === options.ground) ?? groundFor(routes.map((route) => route.routeColor), wet);
  return { widthPx, heightPx, ground, diagram, window, water, texts, key };
}

const noteFor = (data: TransitMapData, route: TransitMapData["routes"][number]) =>
  [describeEnds(data, route), howOften(route)].filter(Boolean).join(". ");

const SMALL_PRINT = "Each dot is a stop. Not to scale.";
const SMALL_PRINT_WITH_HUBS = "Each dot is a stop, and a long dot is where lines meet. Not to scale.";

const boxOf = ({ text, x, y, size, weight, align, spacing = 0 }: SheetText, measure: TextMeasurer): Box => {
  const width = measure(text, { fontSizePx: size, fontWeight: weight, letterSpacingPx: spacing });
  const left = align === "end" ? x - width : x;
  return { minX: left, maxX: left + width, minY: y - size * 0.75, maxY: y + size * 0.22 };
};

/** `whole` when every name fits without being cut short. */
type KeyBlock = { width: number; height: number; whole: boolean; key: KeyEntry[]; texts: SheetText[] };

/** A sample of each line, its name, where it runs and how often, in so many columns. */
function keyBlock(
  data: TransitMapData,
  routes: TransitMapData["routes"],
  columns: number,
  inner: number,
  k: number,
  measure: TextMeasurer
): KeyBlock {
  const nameSize = (routes.length > 12 ? 62 : 80) * k;
  const noteSize = nameSize * 0.74;
  const gutter = 120 * k;
  const sample = 210 * k;
  const gap = 48 * k;
  const notes = routes.map((route) => noteFor(data, route));
  const longest = Math.max(
    ...routes.map(({ name }) => measure(name, { fontSizePx: nameSize, fontWeight: BOLD })),
    ...notes.map((note) => measure(note, { fontSizePx: noteSize, fontWeight: REGULAR }))
  );
  const widest = (inner - gutter * (columns - 1)) / columns;
  const columnWidth = Math.min(widest, sample + gap + longest);
  const rowHeight = nameSize * (notes.some(Boolean) ? 2.65 : 1.75);
  const rows = Math.ceil(routes.length / columns);
  const key: KeyEntry[] = [];
  const texts: SheetText[] = [];
  routes.forEach((route, i) => {
    const x = Math.floor(i / rows) * (columnWidth + gutter);
    const top = (i % rows) * rowHeight;
    const textX = x + sample + gap;
    const room = columnWidth - sample - gap + 1;
    key.push({ color: route.routeColor, x, y: top + nameSize * 0.37, length: sample, lineWidth: 66 * k });
    texts.push({ text: fitText(route.name, nameSize, BOLD, room, measure), x: textX, y: top + nameSize * 0.74, size: nameSize, weight: BOLD });
    if (notes[i]) texts.push({ text: fitText(notes[i], noteSize, REGULAR, room, measure), x: textX, y: top + nameSize * 0.74 + noteSize * 1.35, size: noteSize, weight: REGULAR });
  });
  return {
    width: columnWidth * columns + gutter * (columns - 1),
    height: rows * rowHeight - (rowHeight - nameSize * (notes.some(Boolean) ? 1.95 : 0.9)),
    whole: columnWidth < widest || columns === 1,
    key,
    texts,
  };
}

/** A clear space for the key, against one side of the sheet and as low as it goes. */
function findRoom(diagram: Diagram, blocks: KeyBlock[], area: Box, clear: number): { block: KeyBlock; x: number; y: number } | null {
  const lines = diagram.lines.map((line) => flatten(line.corners));
  const names = diagram.stops.flatMap(({ label }) => (label ? [label.box] : []));
  const isClear = (box: Box) =>
    !names.some((name) => touching(name, { minX: box.minX - clear, maxX: box.maxX + clear, minY: box.minY - clear, maxY: box.maxY + clear })) &&
    !lines.some((points) => points.slice(1).some((p, i) => segmentNearBox(points[i], p, box, clear + diagram.lineWidth / 2)));
  let best: { block: KeyBlock; x: number; y: number; score: number } | null = null;
  for (const block of blocks) {
    if (!block.whole || block.width > area.maxX - area.minX) continue;
    for (const x of [area.minX, area.maxX - block.width]) {
      for (let y = area.maxY - block.height; y >= area.minY; y -= clear / 2) {
        if (!isClear({ minX: x, maxX: x + block.width, minY: y, maxY: y + block.height })) continue;
        // Low down first, then the left, where the title and small print hang from too.
        const score = (area.maxY - block.height - y) / (area.maxY - area.minY) + (x > area.minX ? 0.08 : 0);
        if (!best || score < best.score) best = { block, x, y, score };
        break;
      }
    }
  }
  return best;
}

/** The same diagram somewhere else on the page. */
export function moveDiagram(diagram: Diagram, dx: number, dy: number): Diagram {
  const move = ([x, y]: Point): Point => [x + dx, y + dy];
  const moveBox = (box: Box): Box => ({ minX: box.minX + dx, minY: box.minY + dy, maxX: box.maxX + dx, maxY: box.maxY + dy });
  return {
    ...diagram,
    origin: move(diagram.origin ?? [0, 0]),
    extent: moveBox(diagram.extent),
    lines: diagram.lines.map((line) => ({
      ...line,
      corners: line.corners.map(({ at, radius }) => ({ at: move(at), radius })),
      dots: line.dots.map(({ node, at }) => ({ node, at: move(at) })),
    })),
    stops: diagram.stops.map((stop) => ({
      ...stop,
      at: move(stop.at),
      hub: stop.hub && { ...stop.hub, from: move(stop.hub.from), to: move(stop.hub.to) },
      label: stop.label && { ...stop.label, x: stop.label.x + dx, top: stop.label.top + dy, box: moveBox(stop.label.box) },
    })),
  };
}

const touching = (a: Box, b: Box) => a.minX < b.maxX && a.maxX > b.minX && a.minY < b.maxY && a.maxY > b.minY;

function placeWater(diagram: Diagram, water: DiagramWater, window: Box, words: Box[], measure: TextMeasurer): PlacedWater {
  const [ox, oy] = diagram.origin ?? [0, 0];
  const step = diagram.hop / HOP;
  const place = ([x, y]: Point): Point => [ox + x * step, oy + y * step];
  // A scrap of river across one corner says nothing, and looks like a mistake.
  const onSheet = (points: Point[]) =>
    points.slice(1).reduce((sum, [x, y], i) => {
      const [px, py] = points[i];
      const pieces = 24;
      const inside = Array.from({ length: pieces }, (_, n) => (n + 0.5) / pieces).filter((t) => {
        const [qx, qy] = [px + (x - px) * t, py + (y - py) * t];
        return qx > window.minX && qx < window.maxX && qy > window.minY && qy < window.maxY;
      }).length;
      return sum + (Math.hypot(x - px, y - py) * inside) / pieces;
    }, 0);
  const rivers = water.rivers
    .map(({ name, width, points }) => ({ name, width: width * step, points: points.map(place) }))
    .filter(({ points }) => onSheet(points) > (window.maxX - window.minX) * 0.3);

  const names: PlacedWater["names"] = [];
  const taken: Box[] = [
    ...words,
    ...diagram.stops.flatMap(({ label }) => (label ? [label.box] : [])),
    ...diagram.lines.flatMap((line) => line.dots.map(({ at: [x, y] }) => ({ minX: x, maxX: x, minY: y, maxY: y }))),
  ];
  const named = new Set<string>();
  for (const { name, width, points } of rivers) {
    if (!name || named.has(name) || width < diagram.fontSize * 0.9) continue;
    const text = /river|creek|kill|canal/i.test(name) ? name : `${name} River`;
    const size = Math.min(diagram.fontSize * 0.8, width * 0.5);
    const length = measure(text, { fontSizePx: size, fontWeight: REGULAR, letterSpacingPx: size * 0.06 });
    let best: { at: Point; turn: number; score: number } | null = null;
    points.slice(1).forEach((q, i) => {
      const p = points[i];
      const reach = Math.hypot(q[0] - p[0], q[1] - p[1]);
      if (reach < length * 1.15) return;
      const way: Point = [(q[0] - p[0]) / reach, (q[1] - p[1]) / reach];
      let turn = (Math.atan2(way[1], way[0]) * 180) / Math.PI;
      if (turn > 90.01) turn -= 180;
      if (turn <= -90.01) turn += 180;
      if (turn > 89) turn = -90;
      for (let along = length * 0.56; along < reach - length * 0.56; along += size) {
        const at: Point = [p[0] + way[0] * along, p[1] + way[1] * along];
        // The letters as a row of small squares, to check against what's there already.
        const clear = Array.from({ length: 13 }, (_, n) => (n / 12 - 0.5) * length).every((offset) => {
          const [x, y] = [at[0] + way[0] * offset, at[1] + way[1] * offset];
          const spot = { minX: x - size, maxX: x + size, minY: y - size, maxY: y + size };
          if (spot.minX < window.minX + size || spot.maxX > window.maxX - size || spot.minY < window.minY + size || spot.maxY > window.maxY - size) return false;
          if (taken.some((box) => touching(box, spot))) return false;
          return !diagram.lines.some((line) =>
            line.corners.slice(1).some((c, m) => {
              const [a, b] = [line.corners[m].at, c.at];
              const l2 = (b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2 || 1;
              const t = Math.max(0, Math.min(1, ((x - a[0]) * (b[0] - a[0]) + (y - a[1]) * (b[1] - a[1])) / l2));
              return Math.hypot(x - a[0] - t * (b[0] - a[0]), y - a[1] - t * (b[1] - a[1])) < diagram.lineWidth / 2 + size;
            })
          );
        });
        if (!clear) continue;
        // Level or upright reads better than slanted; the middle of the sheet better than its edge.
        const score = (Math.abs(Math.abs(turn) - 45) < 1 ? 0.4 : 0) + Math.abs(at[1] - (window.minY + window.maxY) / 2) / (window.maxY - window.minY);
        if (!best || score < best.score) best = { at, turn, score };
      }
    });
    if (best) {
      const { at, turn } = best as { at: Point; turn: number };
      named.add(name);
      names.push({ text, at, turn, size });
    }
  }
  return {
    rivers,
    areas: water.areas.map((ring) => ring.map(place)),
    strips: water.strips.map((points) => ({ width: diagram.hop * 0.75, points: points.map(place) })),
    names,
    radius: diagram.hop * 0.3,
  };
}
