import { project } from "../octilinear";
import type { TransitMapData } from "../types";
import { hopPoints, HOP, LatticeLayout, Point, pointToSegment, segmentsCross, STEP } from "./lattice";
import type { Network } from "./network";

/**
 * Rivers and shorelines, redrawn to match the diagram. Each is bent the way the
 * stops around it were moved, then drawn again at 45 and 90 degrees, crossing only
 * the hops it really crosses, so every stop stays on its own bank.
 */

export type WaterFeatures = {
  /** Centrelines, [lng, lat], in order. `size` is 1 for a great river, less for a small one. */
  rivers: { name?: string; size?: number; points: [number, number][] }[];
  /** Outlines of sea, bays and lakes, [lng, lat]. An outline inside another is an island. */
  areas: [number, number][][];
};

export type DiagramWater = {
  rivers: { name?: string; width: number; points: Point[] }[];
  areas: Point[][];
  /** Hops on dry land that the simplified shore runs over: ground to put back under them. */
  strips: Point[][];
};

/** River widths in hops, for `size` 0 and 1. */
const RIVER_WIDTH = [0.22, 0.52];
/** Grid the banks are drawn on. Half a hop fits a river between two stops. */
const GRID = HOP / 2;
const HALF_TURN = 4;
/** Hops longer than this, in metres, cross whole regions: only seas and great lakes still read. */
const LONG_HOP_METERS = 40_000;
const EARTH_RADIUS_METERS = 6_371_000;
/** The longest loop, in grid steps, that counts as a knot in the redrawing. */
const KNOT = 14;

const COST = {
  /** Leaving the bent original, per grid step and squared distance in hops. */
  stray: 1.1,
  bend: [0, 1.5, 5, 40, 400],
  wrongCrossing: 300,
  /** Running closer to a stop or line than the river's own width allows. */
  crowding: 25,
} as const;

/** The part of the world a diagram's water should be fetched for: its stops, and well round them. */
export function waterBounds(data: TransitMapData): { minLng: number; minLat: number; maxLng: number; maxLat: number } | null {
  if (data.stops.length === 0) return null;
  const lngs = data.stops.map((stop) => stop.lng);
  const lats = data.stops.map((stop) => stop.lat);
  const span = Math.max(Math.max(...lngs) - Math.min(...lngs), (Math.max(...lats) - Math.min(...lats)) * 1.3, 0.05);
  return {
    minLng: Math.min(...lngs) - span,
    maxLng: Math.max(...lngs) + span,
    minLat: Math.max(-85, Math.min(...lats) - span),
    maxLat: Math.min(85, Math.max(...lats) + span),
  };
}

const toPlane = ([lng, lat]: [number, number]): Point => {
  const [x, y] = project(lng, lat);
  return [x, -y];
};

/** Carries a real place to where it belongs on the diagram, going by the lines around it. */
function bender(network: Network, layout: LatticeLayout): (p: Point) => Point {
  const pairs: { from: Point; to: Point }[] = [];
  network.edges.forEach(({ a, b }, e) => {
    const path = hopPoints(layout.positions[a], layout.positions[b], layout.shapes[e]);
    const lengths = path.slice(1).map((p, i) => Math.hypot(p[0] - path[i][0], p[1] - path[i][1]));
    const total = lengths.reduce((sum, length) => sum + length, 0);
    for (let step = 0; step <= 8; step++) {
      const t = step / 8;
      let left = t * total;
      let leg = 0;
      while (leg < lengths.length - 1 && left > lengths[leg]) left -= lengths[leg++];
      const share = lengths[leg] === 0 ? 0 : left / lengths[leg];
      const [p, q] = [path[leg], path[leg + 1]];
      const [m, n] = [network.nodes[a], network.nodes[b]];
      pairs.push({ from: [m.x + (n.x - m.x) * t, m.y + (n.y - m.y) * t], to: [p[0] + (q[0] - p[0]) * share, p[1] + (q[1] - p[1]) * share] });
    }
  });
  const mean = (pick: (pair: (typeof pairs)[number]) => number) => pairs.reduce((sum, pair) => sum + pick(pair), 0) / pairs.length;
  const [fx, fy, tx, ty] = [mean((p) => p.from[0]), mean((p) => p.from[1]), mean((p) => p.to[0]), mean((p) => p.to[1])];
  const spread = (key: "from" | "to", cx: number, cy: number) =>
    Math.sqrt(mean((p) => (p[key][0] - cx) ** 2 + (p[key][1] - cy) ** 2)) || 1;
  const scale = spread("to", tx, ty) / spread("from", fx, fy);
  const plain = (p: Point): Point => [tx + (p[0] - fx) * scale, ty + (p[1] - fy) * scale];
  const moved = pairs.map(({ from, to }) => {
    const [x, y] = plain(from);
    return { from, dx: to[0] - x, dy: to[1] - y };
  });
  return (p) => {
    let weight = 0;
    let dx = 0;
    let dy = 0;
    for (const m of moved) {
      const d2 = ((p[0] - m.from[0]) ** 2 + (p[1] - m.from[1]) ** 2) * scale * scale + 1e-6;
      const w = 1 / (d2 * d2);
      weight += w;
      dx += m.dx * w;
      dy += m.dy * w;
    }
    const [x, y] = plain(p);
    return [x + dx / weight, y + dy / weight];
  };
}

/** Fewer points, none further than `tolerance` from the original. */
function simplify(points: Point[], tolerance: number): Point[] {
  if (points.length < 3) return points;
  let furthest = 0;
  let index = 0;
  const [first, last] = [points[0], points[points.length - 1]];
  for (let i = 1; i < points.length - 1; i++) {
    const d = pointToSegment(points[i], first, last);
    if (d > furthest) {
      furthest = d;
      index = i;
    }
  }
  if (furthest <= tolerance) return [first, last];
  return [...simplify(points.slice(0, index + 1), tolerance).slice(0, -1), ...simplify(points.slice(index), tolerance)];
}

function inside(p: Point, rings: Point[][]): boolean {
  let within = false;
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [a, b] = [ring[i], ring[j]];
      if (a[1] > p[1] !== b[1] > p[1] && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) within = !within;
    }
  }
  return within;
}

/** Adds points so none are further apart than `step`: bending needs somewhere to bend. */
function densify(points: Point[], step: number): Point[] {
  return points.flatMap((p, i) => {
    if (i === 0) return [p];
    const q = points[i - 1];
    const parts = Math.min(400, Math.ceil(Math.hypot(p[0] - q[0], p[1] - q[1]) / step));
    return Array.from({ length: Math.max(1, parts) }, (_, k): Point => {
      const t = (k + 1) / Math.max(1, parts);
      return [q[0] + (p[0] - q[0]) * t, q[1] + (p[1] - q[1]) * t];
    });
  });
}

/** A smallest-first queue. */
class Queue {
  private items: { key: number; cost: number }[] = [];
  get size() {
    return this.items.length;
  }
  push(key: number, cost: number) {
    const { items } = this;
    let i = items.push({ key, cost }) - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (items[parent].cost <= items[i].cost) break;
      [items[parent], items[i]] = [items[i], items[parent]];
      i = parent;
    }
  }
  pop() {
    const { items } = this;
    const top = items[0];
    const last = items.pop()!;
    if (items.length > 0) {
      items[0] = last;
      for (let i = 0; ; ) {
        let next = i;
        for (const child of [2 * i + 1, 2 * i + 2]) if (child < items.length && items[child].cost < items[next].cost) next = child;
        if (next === i) break;
        [items[next], items[i]] = [items[i], items[next]];
        i = next;
      }
    }
    return top;
  }
}

type Obstacles = { segments: { a: Point; b: Point; crossable: boolean }[]; clearance: number };

/** Where the grid sits, and how hard to hold to the original. */
type Manner = { shift: Point; faith: number };
const PLAIN: Manner = { shift: [0, 0], faith: 1 };
/** Other ways to try a river that came out on the wrong side of something. */
const MANNERS: Manner[] = [1, 4, 16].flatMap((faith) =>
  [0, 0.5].flatMap((x) => [0, 0.5].map((y): Manner => ({ shift: [x * GRID, y * GRID], faith })))
);

/**
 * The cheapest way along the grid from the start of `curve` to its end, staying near
 * it, turning seldom, and keeping off the lines.
 */
function retrace(curve: Point[], obstacles: Obstacles, heading: number | null, snapStart: Point | null, { shift, faith }: Manner): Point[] {
  const xs = curve.map(([x]) => x);
  const ys = curve.map(([, y]) => y);
  const margin = GRID * 5;
  const left = Math.floor((Math.min(...xs) - margin) / GRID);
  const top = Math.floor((Math.min(...ys) - margin) / GRID);
  const across = Math.ceil((Math.max(...xs) + margin) / GRID) - left + 1;
  const down = Math.ceil((Math.max(...ys) + margin) / GRID) - top + 1;
  const at = (cell: number): Point => [(left + (cell % across)) * GRID + shift[0], (top + Math.floor(cell / across)) * GRID + shift[1]];
  const cellOf = ([x, y]: Point) => (Math.round((y - shift[1]) / GRID) - top) * across + (Math.round((x - shift[0]) / GRID) - left);
  const near = obstacles.segments.filter(({ a, b }) => {
    const pad = obstacles.clearance + GRID;
    return (
      Math.max(a[0], b[0]) > left * GRID - pad &&
      Math.min(a[0], b[0]) < (left + across) * GRID + pad &&
      Math.max(a[1], b[1]) > top * GRID - pad &&
      Math.min(a[1], b[1]) < (top + down) * GRID + pad
    );
  });

  const guide = simplify(curve, HOP * 0.12);
  const cellCosts = new Map<number, number>();
  const cellCost = (cell: number) => {
    const known = cellCosts.get(cell);
    if (known !== undefined) return known;
    const p = at(cell);
    let stray = Infinity;
    for (let i = 1; i < guide.length; i++) stray = Math.min(stray, pointToSegment(p, guide[i - 1], guide[i]));
    stray /= HOP;
    let cost = 1 + COST.stray * faith * stray * stray;
    for (const { a, b, crossable } of near) {
      if (crossable) continue;
      const gap = pointToSegment(p, a, b);
      if (gap < obstacles.clearance) cost += COST.crowding * (1 - gap / obstacles.clearance);
    }
    cellCosts.set(cell, cost);
    return cost;
  };

  const start = cellOf(snapStart ?? curve[0]);
  const goal = cellOf(curve[curve.length - 1]);
  const best = new Map<number, number>();
  const from = new Map<number, number>();
  const queue = new Queue();
  for (let d = 0; d < 8; d++) {
    const turn = heading === null ? 0 : Math.min((d - heading + 8) % 8, (heading - d + 8) % 8);
    best.set(start * 8 + d, COST.bend[turn]);
    queue.push(start * 8 + d, COST.bend[turn]);
  }
  let end = -1;
  while (queue.size > 0) {
    const { key, cost } = queue.pop();
    if (cost > best.get(key)!) continue;
    const cell = Math.floor(key / 8);
    const direction = key % 8;
    if (cell === goal) {
      end = key;
      break;
    }
    for (let d = 0; d < 8; d++) {
      const turn = Math.min((d - direction + 8) % 8, (direction - d + 8) % 8);
      if (turn >= HALF_TURN) continue;
      const column = (cell % across) + STEP[d][0];
      const row = Math.floor(cell / across) + STEP[d][1];
      if (column < 0 || row < 0 || column >= across || row >= down) continue;
      const next = row * across + column;
      const [p, q] = [at(cell), at(next)];
      let step = cellCost(next) * (d % 2 === 0 ? 1 : Math.SQRT2) + COST.bend[turn];
      for (const { a, b, crossable } of near) if (!crossable && segmentsCross(aside(p), aside(q), a, b)) step += COST.wrongCrossing;
      const total = cost + step;
      const nextKey = next * 8 + d;
      if (total < (best.get(nextKey) ?? Infinity)) {
        best.set(nextKey, total);
        from.set(nextKey, key);
        queue.push(nextKey, total);
      }
    }
  }
  if (end < 0) return [];
  const path: Point[] = [];
  for (let key: number | undefined = end; key !== undefined; key = from.get(key)) path.unshift(at(Math.floor(key / 8)));
  return path;
}

/** Drops points in the middle of straight stretches. */
function corners(points: Point[]): Point[] {
  return points.filter((p, i) => {
    if (i === 0 || i === points.length - 1) return true;
    const [a, b] = [points[i - 1], points[i + 1]];
    if (a[0] === p[0] && a[1] === p[1]) return false;
    return Math.abs((p[0] - a[0]) * (b[1] - p[1]) - (p[1] - a[1]) * (b[0] - p[0])) > 1e-6;
  });
}

function retraceThrough(curve: Point[], obstacles: Obstacles, grain: number, manner = PLAIN): Point[] {
  // The big swings are kept by going through them in turn; everything finer is fair
  // game for straightening.
  const waypoints = simplify(curve, HOP * 1.6 * grain);
  const path: Point[] = [];
  let heading: number | null = null;
  let position = 0;
  for (let i = 1; i < waypoints.length; i++) {
    const until = curve.indexOf(waypoints[i], position + 1);
    const leg = retrace(curve.slice(position, until + 1), obstacles, heading, path[path.length - 1] ?? null, manner);
    position = until;
    if (leg.length < 2) continue;
    path.push(...(path.length > 0 ? leg.slice(1) : leg));
    const [p, q] = path.slice(-2);
    heading = STEP.findIndex(([x, y]) => x === Math.sign(Math.round(q[0] - p[0])) && y === Math.sign(Math.round(q[1] - p[1])));
  }
  // Where the original doubles back on itself the grid can close it into a small knot.
  // Cut those out. A big loop is something real, like a bay behind a narrow strait.
  const seen = new Map<string, number>();
  const clean: Point[] = [];
  for (const p of path) {
    const key = p.join();
    const before = seen.get(key);
    if (before !== undefined && clean.length - before <= KNOT) for (const dropped of clean.splice(before)) seen.delete(dropped.join());
    seen.set(key, clean.push(p) - 1);
  }
  return corners(clean);
}

/**
 * Both grids are regular, so a bank can turn exactly on a line, where a crossing would
 * count as neither. Judged from a hair to one side, it's always one or the other.
 */
const aside = ([x, y]: Point): Point => [x + 0.0137, y + 0.0071];

function crossingsOf(a: Point, b: Point, curve: Point[]): number {
  let crossings = 0;
  for (let i = 1; i < curve.length; i++) if (segmentsCross(a, b, aside(curve[i - 1]), aside(curve[i]))) crossings++;
  return crossings;
}

/** The same on the real map, where nothing lines up and a hair is miles. */
function realCrossings(a: Point, b: Point, curve: Point[]): number {
  return curve.slice(1).filter((p, i) => segmentsCross(a, b, curve[i], p)).length;
}

export function drawWater(network: Network, layout: LatticeLayout, features: WaterFeatures): DiagramWater {
  const { nodes, edges } = network;
  const bend = bender(network, layout);
  const xs = layout.positions.map(([x]) => x);
  const ys = layout.positions.map(([, y]) => y);
  // On a big map a hop is a small thing, and water drawn hop by hop would be fussier
  // than the lines. Its detail goes by the size of the sheet instead.
  const across = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) / HOP;
  const grain = Math.max(1, across / 11);
  const pad = Math.max(HOP * 5, Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) * 1.5);
  const frame = { minX: Math.min(...xs) - pad, maxX: Math.max(...xs) + pad, minY: Math.min(...ys) - pad, maxY: Math.max(...ys) + pad };
  const inFrame = ([x, y]: Point) => x > frame.minX && x < frame.maxX && y > frame.minY && y < frame.maxY;

  const place = (n: number): Point => [nodes[n].x, nodes[n].y];
  const paths = edges.map(({ a, b }, e) => hopPoints(layout.positions[a], layout.positions[b], layout.shapes[e]));
  const hopLength = edges.reduce((sum, { a, b }) => sum + Math.hypot(nodes[a].x - nodes[b].x, nodes[a].y - nodes[b].y), 0) / edges.length;
  const latitudes = nodes.map(({ y }) => 2 * Math.atan(Math.exp(-y)) - Math.PI / 2);
  const long = hopLength * EARTH_RADIUS_METERS * Math.cos(latitudes.reduce((sum, lat) => sum + lat, 0) / nodes.length) > LONG_HOP_METERS;
  const obstaclesFor = (crossable: (e: number) => boolean, clearance: number): Obstacles => ({
    clearance,
    segments: paths.flatMap((path, e) => path.slice(1).map((p, i) => ({ a: path[i], b: p, crossable: crossable(e) }))),
  });

  const rivers: DiagramWater["rivers"] = [];
  for (const river of long ? [] : features.rivers) {
    const real = densify(river.points.map(toPlane), hopLength / 6);
    // The stretch of it that's anywhere near the diagram. The frame ends well outside
    // the sheet, so the cut ends are never seen.
    const bent = real.map(bend);
    const stretches: Point[][] = [];
    bent.forEach((p, i) => {
      if (!inFrame(p)) return;
      if (i > 0 && inFrame(bent[i - 1])) stretches[stretches.length - 1].push(p);
      else stretches.push([p]);
    });
    const width = (RIVER_WIDTH[0] + (RIVER_WIDTH[1] - RIVER_WIDTH[0]) * Math.max(0, Math.min(1, river.size ?? 1))) * HOP * Math.sqrt(grain);
    for (const stretch of stretches) {
      if (stretch.length < 2) continue;
      const crosses = edges.map(({ a, b }) => realCrossings(place(a), place(b), real) % 2 === 1);
      const obstacles = obstaclesFor((e) => crosses[e], width / 2 + HOP * 0.22);
      // Every stop has to be on the bank it's really on, or the river would be a lie.
      const honest = (path: Point[]) =>
        path.length > 1 &&
        edges.every((_, e) => {
          const drawn = paths[e].slice(1).reduce((sum, p, i) => sum + crossingsOf(paths[e][i], p, path), 0);
          return stretches.length > 1 || drawn % 2 === (crosses[e] ? 1 : 0);
        });
      for (const manner of MANNERS) {
        const path = retraceThrough(stretch, obstacles, grain, manner);
        if (!honest(path)) continue;
        rivers.push({ name: river.name, width, points: path });
        break;
      }
    }
  }

  const rings = features.areas.map((ring) => ring.map(toPlane));
  const wet = edges.map(({ a, b }) => {
    let count = 0;
    for (let i = 1; i < 12; i++) {
      const t = i / 12;
      if (inside([nodes[a].x + (nodes[b].x - nodes[a].x) * t, nodes[a].y + (nodes[b].y - nodes[a].y) * t], rings)) count++;
    }
    return count >= 4;
  });
  const shore = obstaclesFor((e) => wet[e], HOP * 0.34);
  const areas: Point[][] = [];
  for (const ring of rings) {
    const closed = [...ring, ring[0]];
    const bent = densify(closed, hopLength / 4)
      .map(bend)
      // Far-off coast only has to be far off.
      .map(([x, y]): Point => [Math.max(frame.minX, Math.min(frame.maxX, x)), Math.max(frame.minY, Math.min(frame.maxY, y))])
      .filter((p, i, all) => i === 0 || p[0] !== all[i - 1][0] || p[1] !== all[i - 1][1]);
    if (bent.length < 4) continue;
    let area = 0;
    for (let i = 1; i < bent.length; i++) area += (bent[i - 1][0] * bent[i][1] - bent[i][0] * bent[i - 1][1]) / 2;
    // Ponds and rocks don't earn a place.
    if (Math.abs(area) < HOP * HOP * (long ? 5 : 1.5) * grain * grain) continue;
    // A loop has no ends to route between, so go round it in two halves.
    let middle = 0;
    bent.forEach((p, i) => {
      if (Math.hypot(p[0] - bent[0][0], p[1] - bent[0][1]) > Math.hypot(bent[middle][0] - bent[0][0], bent[middle][1] - bent[0][1])) middle = i;
    });
    if (middle === 0 || middle === bent.length - 1) continue;
    const there = retraceThrough(bent.slice(0, middle + 1), shore, grain);
    const back = retraceThrough(bent.slice(middle), shore, grain);
    if (there.length + back.length > 4) areas.push(corners([...there, ...back.slice(1)]));
  }
  const strips = paths.filter((path, e) => {
    if (wet[e] || areas.length === 0) return false;
    const middle: Point = [(path[0][0] + path[path.length - 1][0]) / 2, (path[0][1] + path[path.length - 1][1]) / 2];
    return [path[0], middle, path[path.length - 1]].some((p) => inside(p, areas));
  });
  return { rivers: rivers.map((river) => ({ ...river, points: runInto(river, areas, paths) })), areas, strips };
}

/**
 * A river and the water it empties into are redrawn apart, and can end up missing each
 * other by a step. Carries an end that stops at the shore on into the middle of the water.
 */
function runInto({ points, width }: DiagramWater["rivers"][number], areas: Point[][], paths: Point[][]): Point[] {
  const carryOn = (path: Point[]): Point[] => {
    const [before, end] = path.slice(-2);
    const near = areas.filter((area) => {
      const ring = [...area, area[0]];
      return inside(end, [area]) || ring.slice(1).some((p, i) => pointToSegment(end, ring[i], p) < width);
    });
    if (near.length === 0) return path;
    const heading = STEP.findIndex(([x, y]) => x === Math.sign(Math.round(end[0] - before[0])) && y === Math.sign(Math.round(end[1] - before[1])));
    const [aheadX, aheadY] = STEP[heading];
    const across = STEP[(heading + 2) % 8].map((v) => v / Math.hypot(...STEP[(heading + 2) % 8]));
    let best: { path: Point[]; score: number } | null = null;
    // Slantwise to line up with the water, then straight on into it.
    for (const turn of [1, 7]) {
      const [dx, dy] = STEP[(heading + turn) % 8];
      for (let slant = 0; slant <= HOP * 1.5; slant += GRID / 4) {
        for (let ahead = 0; ahead <= HOP * 1.5; ahead += GRID / 4) {
          const middle: Point = [end[0] + dx * slant, end[1] + dy * slant];
          const p: Point = [middle[0] + aheadX * ahead, middle[1] + aheadY * ahead];
          // How far the shore is on either side, looking across the river.
          const [left, right] = [1, -1].map((side) => {
            let room = 0;
            while (room < width && inside([p[0] + across[0] * side * room, p[1] + across[1] * side * room], near)) room += GRID / 8;
            return room;
          });
          if (left + right === 0) continue;
          const score = (slant + ahead) * 0.4 + Math.max(0, width / 2 - Math.min(left, right)) * 6;
          if (best && score >= best.score) continue;
          const added = [end, middle, p];
          if (paths.some((line) => line.slice(1).some((q, i) => added.slice(1).some((r, k) => segmentsCross(aside(added[k]), aside(r), line[i], q))))) continue;
          best = { path: [...path, middle, p], score };
        }
      }
    }
    return best ? corners(best.path) : path;
  };
  if (points.length < 2) return points;
  return carryOn(carryOn(points).reverse()).reverse();
}
