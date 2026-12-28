import type { TextMeasurer } from "../textMeasure";
import type { LabelOverride } from "../types";
import { Point, pointToSegment, seededRandom, segmentsCross } from "./lattice";

/**
 * Sets every stop's name level, beside its dot, clear of every line, dot and other
 * name. Names try to stay on one side of a run, so a corridor reads as a list.
 */

export type Box = { minX: number; minY: number; maxX: number; maxY: number };
export type TextAlign = "start" | "middle" | "end";

export type PlacedLabel = {
  node: number;
  /** The name, broken over up to four lines. */
  rows: string[];
  align: TextAlign;
  /** Where rows are aligned to, and the top of the first. */
  x: number;
  top: number;
  box: Box;
  /** Type size. The same for every name but the odd one in a tight spot. */
  size: number;
  /** The label's side of the stop, as a compass bearing to the nearest 45 degrees. */
  bearing: number;
};

/** Line height, and the share of it capitals and stems actually fill. */
export const ROW_HEIGHT = 1.08;
export const LABEL_WEIGHT = 700;

/** The most even way to break a name over `rows` lines, or null if it hasn't the words. */
export function breakName(name: string, rows: number, width: (text: string) => number): string[] | null {
  if (rows === 1) return [name];
  // Slashes and hyphens are places to break too, kept on the line they end.
  const words = name.split(/(?<=[/–—])|\s+/).filter(Boolean);
  if (words.length < rows) return null;
  let best: string[] | null = null;
  let bestWidth = Infinity;
  const tryFrom = (start: number, left: number, done: string[]) => {
    if (left === 1) {
      const all = [...done, words.slice(start).join(" ")];
      const widest = Math.max(...all.map(width));
      if (widest < bestWidth) {
        best = all;
        bestWidth = widest;
      }
      return;
    }
    for (let end = start + 1; end <= words.length - left + 1; end++) {
      tryFrom(end, left - 1, [...done, words.slice(start, end).join(" ")]);
    }
  };
  tryFrom(0, rows, []);
  return best;
}

type Side = "right" | "left" | "above" | "below";
type Candidate = PlacedLabel & { side: Side; cost: number; blocked: number; astray: number };

/** One big dot for a stop where many lines meet, long enough to reach across the widest corridor. */
export type Hub = { from: Point; to: Point; radius: number };

export type LabelScene = {
  /** Every stop: its name, its dots, whether it's on a level run, its neighbours, and which of `lines` it's on. */
  stops: { name: string; dots: Point[]; level: boolean; near: number[]; lines: number[]; hub?: Hub; override?: LabelOverride }[];
  /** Every line as drawn, in short straight pieces. */
  lines: Point[][];
  lineWidth: number;
  dotRadius: number;
  fontSize: number;
};

const touches = (a: Box, b: Box, across: number, down = across) =>
  a.minX < b.maxX + across && a.maxX > b.minX - across && a.minY < b.maxY + down && a.maxY > b.minY - down;

/** Does a segment come inside the box? (Clipped against each side in turn.) */
export function segmentInBox(a: Point, b: Point, box: Box): boolean {
  let enter = 0;
  let exit = 1;
  const d: Point = [b[0] - a[0], b[1] - a[1]];
  const low = [box.minX, box.minY];
  const high = [box.maxX, box.maxY];
  for (const k of [0, 1] as const) {
    if (d[k] === 0) {
      if (a[k] <= low[k] || a[k] >= high[k]) return false;
      continue;
    }
    const t1 = (low[k] - a[k]) / d[k];
    const t2 = (high[k] - a[k]) / d[k];
    enter = Math.max(enter, Math.min(t1, t2));
    exit = Math.min(exit, Math.max(t1, t2));
  }
  return enter < exit;
}

const gapTo = ([x, y]: Point, box: Box) =>
  Math.hypot(Math.max(box.minX - x, 0, x - box.maxX), Math.max(box.minY - y, 0, y - box.maxY));

/** Does a segment come within `gap` of the box? */
export function segmentNearBox(a: Point, b: Point, box: Box, gap: number): boolean {
  if (Math.min(a[0], b[0]) >= box.maxX + gap || Math.max(a[0], b[0]) <= box.minX - gap) return false;
  if (Math.min(a[1], b[1]) >= box.maxY + gap || Math.max(a[1], b[1]) <= box.minY - gap) return false;
  if (segmentInBox(a, b, box)) return true;
  if (gapTo(a, box) < gap || gapTo(b, box) < gap) return true;
  const corners: Point[] = [
    [box.minX, box.minY],
    [box.maxX, box.minY],
    [box.minX, box.maxY],
    [box.maxX, box.maxY],
  ];
  return corners.some((corner) => pointToSegment(corner, a, b) < gap);
}

const isVertical = (side: Side) => side === "above" || side === "below";

const SIDE_COST: Record<Side, number> = { right: 0, left: 0.35, above: 0.8, below: 0.9 };
const LEVEL_SIDE_COST: Record<Side, number> = { right: 1.6, left: 1.7, above: 0, below: 0.1 };
const BLOCKED = 30;
const OVERLAP = 25;
const STRAY = 5;
/** A name that seems to belong to the wrong stop is worse than one that's only far from its own. */
const NEARER_ANOTHER = 2.5;
const CHANGE_SIDE = 0.9;
/** How much smaller a name may be set, as a last resort, and what that costs. */
const TIGHT_SIZES: readonly [size: number, cost: number][] = [
  [0.88, 5],
  [0.76, 10],
  [0.66, 16],
  [0.58, 20],
];
/** Different starts to improve from. The best result is kept. */
const ATTEMPTS = 7;

/**
 * `astray` adds up names that ended up far from their stop, much smaller than the rest,
 * or, worst, nearer someone else's stop.
 */
export type LabelResult = { labels: PlacedLabel[]; clashes: number; astray: number };

export function placeLabels(scene: LabelScene, measure: TextMeasurer): LabelResult {
  const first = arrange(scene, measure, new Set());
  if (first.clashing.size === 0) return { labels: first.labels, clashes: 0, astray: first.astray };
  // One name with nowhere to go shouldn't shrink a hundred others: let just the names
  // in the way be set a little smaller.
  const second = arrange(scene, measure, first.inTheWay);
  const { labels, clashing, astray } = second.clashing.size < first.clashing.size ? second : first;
  return { labels, clashes: clashing.size, astray };
}

/** `inTheWay` is every name that clashes, and the neighbours keeping it from a clear place. */
type Arrangement = { labels: PlacedLabel[]; clashing: Set<number>; inTheWay: Set<number>; astray: number };

function arrange(scene: LabelScene, measure: TextMeasurer, tight: ReadonlySet<number>): Arrangement {
  const { stops, lines, lineWidth, dotRadius, fontSize } = scene;
  const segments = lines.flatMap((points, line) => points.slice(1).map((p, i): [Point, Point, number] => [points[i], p, line]));

  const hubs = stops.flatMap(({ hub }, node) => (hub ? [{ node, ...hub }] : []));
  const allDots = stops.flatMap(({ dots }, node) => dots.map((at) => ({ node, at })));
  const options = stops.map((stop, node): Candidate[] => {
    if (stop.override?.hidden || !stop.name || stop.dots.length === 0) return [];
    const xs = stop.dots.map(([x]) => x);
    const ys = stop.dots.map(([, y]) => y);
    const middle: Point = [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
    const reach = fontSize * 9 + lineWidth * 6;
    const nearby = segments.filter(([a, b]) =>
      segmentInBox(a, b, { minX: middle[0] - reach * 1.6, maxX: middle[0] + reach * 1.6, minY: middle[1] - reach, maxY: middle[1] + reach })
    );
    // A name on the far side of someone else's line reads as belonging to that line.
    const others = nearby.filter(([, , line]) => !stop.lines.includes(line));
    const cutOff = (box: Box) => {
      const edge: Point = [Math.max(box.minX, Math.min(box.maxX, middle[0])), Math.max(box.minY, Math.min(box.maxY, middle[1]))];
      return others.some(([a, b]) => segmentsCross(middle, edge, a, b));
    };
    // So does one that ends up closer to the next stop along than to its own.
    const neighbours = allDots.filter(({ node: other, at }) => other !== node && Math.abs(at[0] - middle[0]) < reach * 1.6 && Math.abs(at[1] - middle[1]) < reach);
    const isStray = (box: Box) => {
      const own = Math.min(...stop.dots.map((dot) => gapTo(dot, box)));
      return neighbours.some(({ at }) => gapTo(at, box) < own * 1.15);
    };
    const isClear = (box: Box, gap: number) =>
      !nearby.some(([a, b]) => segmentNearBox(a, b, box, lineWidth / 2 + gap)) &&
      !hubs.some(({ from, to, radius }) => segmentNearBox(from, to, box, radius + gap));

    const found: Candidate[] = [];
    const sizes = tight.has(node) ? ([[1, 0], ...TIGHT_SIZES] as const) : ([[1, 0]] as const);
    const settings = sizes.flatMap(([share, sizeCost]) => (tight.has(node) ? [1, 2, 3, 4] : [1, 2, 3]).map((rowCount) => ({ share, sizeCost, rowCount })));
    for (const { share, sizeCost, rowCount } of settings) {
      const size = fontSize * share;
      const gap = Math.max(size * 0.3, lineWidth * 0.18);
      const width = (text: string) => measure(text, { fontSizePx: size, fontWeight: LABEL_WEIGHT });
      const rows = breakName(stop.name, rowCount, width);
      if (!rows) continue;
      const w = Math.max(...rows.map(width));
      // Boxes hug the letters: cap height at the top, a little for descenders below.
      const h = size * (0.74 + ROW_HEIGHT * (rowCount - 1)) + size * 0.12;
      const consider = (side: Side, slide: number) => {
        const across = side === "right" || side === "left";
        const outward: Point = side === "right" ? [1, 0] : side === "left" ? [-1, 0] : side === "above" ? [0, -1] : [0, 1];
        const boxAt = (distance: number): Box => {
          const x = middle[0] + outward[0] * distance;
          const y = middle[1] + outward[1] * distance;
          if (across) {
            const top = y - h / 2 + slide * h;
            return { minX: side === "right" ? x : x - w, maxX: side === "right" ? x + w : x, minY: top, maxY: top + h };
          }
          const left = x - w / 2 + slide * w;
          return { minX: left, maxX: left + w, minY: side === "above" ? y - h : y, maxY: side === "above" ? y : y + h };
        };
        // Step out from the stop until the name is off its own lines.
        const from = dotRadius + gap;
        const step = fontSize * 0.15;
        const furthest = from + lineWidth * (stop.dots.length + 2) + (stop.hub ? stop.hub.radius * 2 + lineWidth * 2 : 0) + fontSize * 1.4;
        let distance = from;
        while (distance < furthest && !isClear(boxAt(distance), gap)) distance += step;
        const blocked = distance >= furthest || cutOff(boxAt(distance)) ? 1 : 0;
        if (blocked) distance = from + lineWidth / 2;
        const box = boxAt(distance);
        const bearing =
          (Math.round((Math.atan2((box.minX + box.maxX) / 2 - middle[0], middle[1] - (box.minY + box.maxY) / 2) * 4) / Math.PI) * 45 + 360) % 360;
        const align: TextAlign = across ? (side === "right" ? "start" : "end") : slide === 0 ? "middle" : slide > 0 ? "start" : "end";
        const own = Math.min(...stop.dots.map((dot) => gapTo(dot, box))) - (stop.hub?.radius ?? 0);
        const astray = isStray(box) ? NEARER_ANOTHER : own > fontSize * 1.3 + lineWidth * 1.5 ? 1 : 0;
        const sideCost = stop.level ? LEVEL_SIDE_COST[side] : SIDE_COST[side];
        found.push({
          node,
          rows,
          align,
          x: align === "start" ? box.minX : align === "end" ? box.maxX : (box.minX + box.maxX) / 2,
          top: box.minY,
          box,
          size,
          bearing,
          side,
          blocked,
          astray,
          cost: sideCost + Math.abs(slide) * (across ? 0.4 : 3) + (rowCount - 1) * 0.5 + sizeCost + ((distance - from) / fontSize) * 0.9 + astray * STRAY + blocked * BLOCKED,
        });
      };
      // Between two lines leaving a hub, the way out is a slant: well up or down as well as across.
      for (const slide of stop.hub ? [0, -0.3, 0.3, -0.62, 0.62, -1.1, 1.1, -1.7, 1.7, -2.4, 2.4] : [0, -0.3, 0.3, -0.62, 0.62]) {
        consider("right", slide);
        consider("left", slide);
      }
      const half = 0.5 - Math.min(0.45, (fontSize * 0.36) / w);
      for (const slide of [0, half, -half]) {
        consider("above", slide);
        consider("below", slide);
      }
    }
    const wanted = stop.override?.angle;
    if (wanted !== undefined) {
      // Placed by hand: whatever comes closest to that side of the stop, whatever it costs.
      const miss = (c: Candidate) => {
        const apart = Math.abs(c.bearing - wanted) % 360;
        return Math.min(apart, 360 - apart) + c.cost / 100;
      };
      const chosen = found.reduce((a, b) => (miss(b) < miss(a) ? b : a));
      return [{ ...chosen, bearing: wanted }];
    }
    return found.sort((a, b) => a.cost - b.cost);
  });

  // Every candidate against every other stop's: which can't be used together.
  // Side by side they need a clear word space and more, or two names read as one.
  const spacing: [number, number] = [fontSize * 0.75, fontSize * 0.3];
  const labelled = options.map((o, i) => (o.length > 0 ? i : -1)).filter((i) => i >= 0);
  const reachOf = options.map((o) =>
    o.reduce<Box>(
      (all, { box }) => ({
        minX: Math.min(all.minX, box.minX),
        minY: Math.min(all.minY, box.minY),
        maxX: Math.max(all.maxX, box.maxX),
        maxY: Math.max(all.maxY, box.maxY),
      }),
      { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity }
    )
  );
  const rivals = options.map((_, i) => labelled.filter((j) => j !== i && touches(reachOf[i], reachOf[j], ...spacing)));
  // Dots of other stops matter as well as lines, where a dot pokes past its line.
  const choice = options.map(() => 0);
  const costOf = (i: number, c: Candidate) => {
    let cost = c.cost;
    for (const j of rivals[i]) if (touches(c.box, options[j][choice[j]].box, ...spacing)) cost += OVERLAP;
    for (const j of stops[i].near) {
      if (options[j].length === 0) continue;
      const other = options[j][choice[j]].side;
      // Along a level run, taking turns above and below is the tidy way to do it.
      const turns = stops[i].level && stops[j].level && isVertical(c.side) && isVertical(other);
      if (other !== c.side && !turns) cost += CHANGE_SIDE;
    }
    return cost;
  };
  const totalOf = () =>
    labelled.reduce((sum, i) => sum + options[i][choice[i]].cost + (costOf(i, options[i][choice[i]]) - options[i][choice[i]].cost) / 2, 0);

  const random = seededRandom(7);
  let best = [...choice];
  let bestCost = Infinity;
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    if (attempt === 1 || attempt === 2) {
      // Fresh starts with every name on one side: that's how most runs want to end up.
      const side = attempt === 1 ? "right" : "left";
      for (const i of labelled) choice[i] = Math.max(0, options[i].findIndex((c) => c.side === side));
    } else if (attempt > 2) best.forEach((c, i) => (choice[i] = random() < 0.25 && options[i].length > 1 ? Math.floor(random() * Math.min(8, options[i].length)) : c));
    for (let sweep = 0, changed = true; changed && sweep < 40; sweep++) {
      changed = false;
      for (const i of labelled) {
        let pick = choice[i];
        let pickCost = costOf(i, options[i][pick]);
        options[i].forEach((c, k) => {
          if (c.cost >= pickCost) return;
          const cost = costOf(i, c);
          if (cost < pickCost - 1e-9) {
            pick = k;
            pickCost = cost;
          }
        });
        if (pick !== choice[i]) {
          choice[i] = pick;
          changed = true;
        }
      }
      // Whole runs change sides together, which one stop at a time never would.
      for (const i of labelled) {
        for (const j of stops[i].near) {
          if (j < i || options[j].length === 0) continue;
          const [ci, cj] = [choice[i], choice[j]];
          const pair = () => costOf(i, options[i][choice[i]]) + costOf(j, options[j][choice[j]]);
          let pairBest = pair();
          let keep: [number, number] = [ci, cj];
          for (const side of ["right", "left", "above", "below"] as const) {
            choice[i] = options[i].findIndex((c) => c.side === side);
            choice[j] = options[j].findIndex((c) => c.side === side);
            if (choice[i] < 0 || choice[j] < 0) continue;
            const cost = pair();
            if (cost < pairBest - 1e-9) {
              pairBest = cost;
              keep = [choice[i], choice[j]];
              changed = true;
            }
          }
          [choice[i], choice[j]] = keep;
        }
      }
    }
    // And a whole stretch on one side can move across together.
    for (const i of labelled) {
      const side = options[i][choice[i]].side;
      const group = [i];
      for (const at of group) {
        for (const j of stops[at].near) if (options[j].length > 0 && options[j][choice[j]].side === side && !group.includes(j)) group.push(j);
      }
      if (group.length < 2 || group[0] !== Math.min(...group)) continue;
      for (const to of ["right", "left"] as const) {
        const saved = group.map((j) => choice[j]);
        const before = totalOf();
        for (const j of group) choice[j] = Math.max(0, options[j].findIndex((c) => c.side === to));
        if (totalOf() >= before - 1e-9) group.forEach((j, k) => (choice[j] = saved[k]));
      }
    }
    const cost = totalOf();
    if (cost < bestCost - 1e-9) {
      bestCost = cost;
      best = [...choice];
    }
  }

  // A name with no clear place may have one its neighbour is sitting in, where neither
  // gains by moving alone. Move it in, let the neighbours find other places, and compare.
  best.forEach((k, i) => (choice[i] = k));
  const resettle = (i: number) => {
    let cheapest = Infinity;
    let pick = choice[i];
    options[i].forEach((c, k) => {
      if (c.cost >= cheapest) return;
      const cost = costOf(i, c);
      if (cost < cheapest) {
        cheapest = cost;
        pick = k;
      }
    });
    choice[i] = pick;
  };
  const collides = (i: number, c: Candidate) => rivals[i].filter((j) => touches(c.box, options[j][choice[j]].box, ...spacing));
  for (let round = 0; round < 3; round++) {
    let moved = false;
    for (const i of labelled) {
      const now = options[i][choice[i]];
      if (!now.blocked && collides(i, now).length === 0) continue;
      const saved = [...choice];
      let fewest = totalOf();
      let keep = saved;
      options[i].forEach((c, k) => {
        if (c.blocked) return;
        saved.forEach((was, j) => (choice[j] = was));
        const pushed = collides(i, c);
        choice[i] = k;
        for (const j of pushed) resettle(j);
        for (const j of pushed) for (const l of rivals[j]) if (l !== i) resettle(l);
        const cost = totalOf();
        if (cost < fewest - 1e-9) {
          fewest = cost;
          keep = [...choice];
          moved = true;
        }
      });
      keep.forEach((k, j) => (choice[j] = k));
    }
    if (!moved) break;
  }
  best = [...choice];

  const labels = labelled.map((i): PlacedLabel => options[i][best[i]]);
  const clashing = new Set(labelled.filter((i) => options[i][best[i]].blocked));
  labels.forEach((a, i) =>
    labels.slice(i + 1).forEach((b) => {
      if (!touches(a.box, b.box, 0)) return;
      clashing.add(a.node);
      clashing.add(b.node);
    })
  );
  const inTheWay = new Set(clashing);
  for (const i of clashing) {
    const clear = options[i].filter((c) => !c.blocked);
    for (const j of rivals[i]) if (clear.some((c) => touches(c.box, options[j][best[j]].box, ...spacing))) inTheWay.add(j);
  }
  return { labels, clashing, inTheWay, astray: labelled.reduce((sum, i) => sum + options[i][best[i]].astray + (options[i][best[i]].size < fontSize * 0.7 ? 1 : 0), 0) };
}
