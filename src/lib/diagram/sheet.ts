import type { TextMeasurer } from "../textMeasure";
import { DEFAULT_ROUTE_TYPE, defaultHeadwayForRouteType } from "../lineKinds";
import type { TransitMapData } from "../types";
import { computeDiagram, Diagram } from "./compose";
import { breakName, type Box } from "./labels";
import { HOP, type Point } from "./lattice";
import type { DiagramWater, WaterFeatures } from "./water";

/** A printed sheet: title at the top, the diagram edge to edge below it, a key along the bottom. */

export type SheetText = { text: string; x: number; y: number; size: number; weight: number; align?: "start" | "end"; spacing?: number };
export type SheetRule = { x: number; y: number; width: number; height: number };
export type KeyEntry = { color: string; x: number; y: number; length: number; lineWidth: number };

export type DiagramSheet = {
  widthPx: number;
  heightPx: number;
  /** Moved into place on the sheet already. */
  diagram: Diagram;
  /** The part of the sheet the map fills. Water runs to its edges. */
  window: Box;
  water: PlacedWater | null;
  texts: SheetText[];
  rules: SheetRule[];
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
  const texts: SheetText[] = [];
  const rules: SheetRule[] = [];
  const ruleHeight = 26 * k;

  // Title: as large as it fits on one line, or two if it's long.
  const spacingFor = (size: number) => -size * 0.025;
  const titleWidth = (text: string, size: number) => measure(text, { fontSizePx: size, fontWeight: BOLD, letterSpacingPx: spacingFor(size) });
  let y = margin;
  const title = data.title.trim();
  if (title) {
    rules.push({ x: margin, y, width: inner, height: ruleHeight });
    const largest = 330 * k;
    let size = Math.min(largest, (largest * inner) / titleWidth(title, largest));
    let rows = [title];
    if (size < largest * 0.62) {
      rows = breakName(title, 2, (text) => titleWidth(text, 100)) ?? [title];
      size = Math.min(largest * 0.8, (100 * inner) / Math.max(...rows.map((row) => titleWidth(row, 100))));
    }
    y += ruleHeight + size * 0.36;
    for (const row of rows) {
      y += size * 0.74;
      texts.push({ text: row, x: margin, y, size, weight: BOLD, spacing: spacingFor(size) });
      y += size * 0.3;
    }
    y += size * 0.16;
  }
  const windowTop = title ? y : 0;

  // Key: a sample of each line, its name, where it runs and how often.
  const routes = data.routes.filter((route) => !route.hidden && (route.patterns[0]?.stopIds.length ?? 0) > 1);
  const small = 58 * k;
  const nameSize = Math.min(84, routes.length > 12 ? 62 : 84) * k;
  const noteSize = nameSize * 0.72;
  const gutter = 110 * k;
  const sample = 250 * k;
  const notes = routes.map((route) => [describeEnds(data, route), howOften(route)].filter(Boolean).join(". "));
  const longest = Math.max(
    0,
    ...routes.map(({ name }) => measure(name, { fontSizePx: nameSize, fontWeight: BOLD })),
    ...notes.map((note) => measure(note, { fontSizePx: noteSize, fontWeight: REGULAR }))
  );
  // As many columns as hold every name whole, up to three.
  const roomy = Math.max(1, Math.min(3, Math.floor((inner + gutter) / (longest + sample + 60 * k + gutter))));
  const columns = routes.length <= 1 ? 1 : routes.length <= 4 ? Math.min(2, roomy) : routes.length > 10 ? 3 : roomy;
  const columnWidth = (inner - gutter * (columns - 1)) / columns;
  const rowHeight = nameSize * (notes.some(Boolean) ? 2.75 : 1.85);
  const keyRows = Math.ceil(routes.length / columns);
  const footerY = heightPx - margin;
  const keyTop = footerY - small * 1.9 - keyRows * rowHeight;
  const windowBottom = keyTop - 110 * k;
  const key: KeyEntry[] = [];
  rules.push({ x: margin, y: windowBottom, width: inner, height: ruleHeight });
  routes.forEach((route, i) => {
    const x = margin + (i % columns) * (columnWidth + gutter);
    const top = keyTop + Math.floor(i / columns) * rowHeight;
    const textX = x + sample + 60 * k;
    const room = x + columnWidth - textX;
    const middle = top + nameSize * 0.36 + (notes[i] ? noteSize * 0.62 : 0);
    key.push({ color: route.routeColor, x, y: middle, length: sample, lineWidth: 74 * k });
    texts.push({ text: fitText(route.name, nameSize, BOLD, room, measure), x: textX, y: top + nameSize * 0.74, size: nameSize, weight: BOLD });
    if (notes[i]) texts.push({ text: fitText(notes[i], noteSize, REGULAR, room, measure), x: textX, y: top + nameSize * 0.74 + noteSize * 1.4, size: noteSize, weight: REGULAR });
  });
  texts.push({ text: "Each dot is a stop. Not to scale.", x: margin, y: footerY, size: small, weight: REGULAR });
  texts.push({ text: options.footer, x: widthPx - margin, y: footerY, size: small, weight: BOLD, align: "end" });

  const window: Box = { minX: 0, minY: windowTop, maxX: widthPx, maxY: windowBottom };
  const air = 210 * k;
  const space = { minX: margin, maxX: widthPx - margin, minY: windowTop + (title ? air : margin), maxY: windowBottom - air };
  const found = computeDiagram(
    data,
    {
      width: space.maxX - space.minX,
      height: Math.max(space.maxY - space.minY, heightPx * 0.2),
      maxLineWidth: 128 * k,
      maxFontSize: 132 * k,
      textScale: options.textScale,
    },
    measure,
    options.water
  );
  const empty: Diagram = { lines: [], stops: [], lineWidth: 0, dotRadius: 0, fontSize: 0, hop: 0, extent: window, clashes: 0, water: null };
  const diagram = found
    ? moveDiagram(
        found,
        (space.minX + space.maxX - found.extent.minX - found.extent.maxX) / 2,
        (space.minY + space.maxY - found.extent.minY - found.extent.maxY) / 2
      )
    : empty;
  return { widthPx, heightPx, diagram, window, water: found?.water ? placeWater(diagram, found.water, window, measure) : null, texts, rules, key };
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
      label: stop.label && { ...stop.label, x: stop.label.x + dx, top: stop.label.top + dy, box: moveBox(stop.label.box) },
    })),
  };
}

const touching = (a: Box, b: Box) => a.minX < b.maxX && a.maxX > b.minX && a.minY < b.maxY && a.maxY > b.minY;

function placeWater(diagram: Diagram, water: DiagramWater, window: Box, measure: TextMeasurer): PlacedWater {
  const [ox, oy] = diagram.origin ?? [0, 0];
  const step = diagram.hop / HOP;
  const place = ([x, y]: Point): Point => [ox + x * step, oy + y * step];
  const rivers = water.rivers.map(({ name, width, points }) => ({ name, width: width * step, points: points.map(place) }));

  const names: PlacedWater["names"] = [];
  const taken: Box[] = [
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
