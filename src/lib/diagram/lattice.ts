import { edgeKey, Network } from "./network";

/**
 * Places every stop on a fine grid so that hops are even, lines run only at 45 and
 * 90 degrees, and nothing crowds or crosses that doesn't have to.
 *
 * The rules pull against each other (even hops against true bearings, straight runs
 * against closed loops), so they're costs, and simulated annealing looks for the
 * cheapest drawing. Seeded, so a map always comes out the same.
 */

/**
 * Grid steps in one stop-to-stop hop. Seven, because a diagonal hop of five steps
 * each way is 7.07 long: straight and diagonal hops come out the same to the eye.
 */
export const HOP = 7;
const DIAGONAL_HOP = 5;

/** Clockwise from east, down the page: 0 E, 1 SE, 2 S, 3 SW, 4 W, 5 NW, 6 N, 7 NE. */
export const STEP: readonly [number, number][] = [
  [1, 0],
  [1, 1],
  [0, 1],
  [-1, 1],
  [-1, 0],
  [-1, -1],
  [0, -1],
  [1, -1],
];

export type Point = [number, number];

/** How a hop that isn't already straight bends: which leg comes first, from `a` to `b`. */
export type Shape = 0 | 1 | 2 | 3;
const SHAPES: readonly Shape[] = [0, 1, 2, 3];

const COST = {
  /** Squared stretch of a hop past its even length, and (dearer) short of it. */
  long: 9,
  short: 40,
  /** 1 - cos of how far a hop points from its true bearing. */
  bearing: 8,
  /** A line turning at a stop, by eighths of a turn; and turning between stops. */
  turnAtStop: [0, 2.6, 6, 18, 60],
  turnBetween: 1.7,
  /** Drawing one hop across another. Free-ish when they cross on the real map too. */
  crossing: 26,
  realCrossing: 1,
  /** Two hops leaving a stop the same way, or only an eighth of a turn apart. */
  sameWay: 40,
  narrow: 0.9,
  crowding: 14,
  /** Squared drift, in hops, from where an even-spaced but unstraightened map puts a stop. */
  drift: 0.12,
} as const;
/** Clear space between hops that don't meet, in hops. */
const CLEARANCE = 0.85;
/** One line's width in a shared band, in hops: what a wide corridor adds to its clearance. */
export const BAND_SHARE = 0.17;

export type LatticeLayout = { positions: Point[]; shapes: Shape[] };

/** Small seeded generator (mulberry32), so nothing here depends on Math.random. */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The corners of a hop, ends included, for a shape. Always at 45 or 90 degrees. */
export function hopPoints(from: Point, to: Point, shape: Shape): Point[] {
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  const ax = Math.abs(dx);
  const ay = Math.abs(dy);
  if (ax === 0 || ay === 0 || ax === ay) return [from, to];
  const diagonal = Math.min(ax, ay);
  const d: Point = [Math.sign(dx) * diagonal, Math.sign(dy) * diagonal];
  const s: Point = [dx - d[0], dy - d[1]];
  const along = (p: Point, v: Point, share: number): Point => [p[0] + v[0] * share, p[1] + v[1] * share];
  if (shape === 0) return [from, along(from, s, 1), to];
  if (shape === 1) return [from, along(from, d, 1), to];
  const [outer, inner] = shape === 2 ? [s, d] : [d, s];
  const first = along(from, outer, 0.5);
  return [from, first, along(first, inner, 1), to];
}

function directionOf(from: Point, to: Point): number {
  return (Math.round(Math.atan2(to[1] - from[1], to[0] - from[0]) / (Math.PI / 4)) + 8) % 8;
}

function cross(o: Point, a: Point, b: Point): number {
  return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
}

export function segmentsCross(a: Point, b: Point, c: Point, d: Point): boolean {
  const abc = cross(a, b, c);
  const abd = cross(a, b, d);
  const cda = cross(c, d, a);
  const cdb = cross(c, d, b);
  return abc * abd < 0 && cda * cdb < 0;
}

export function pointToSegment(p: Point, a: Point, b: Point): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const length2 = dx * dx + dy * dy;
  const t = length2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / length2));
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}

function segmentGap(a: Point, b: Point, c: Point, d: Point): number {
  if (segmentsCross(a, b, c, d)) return 0;
  return Math.min(pointToSegment(a, c, d), pointToSegment(b, c, d), pointToSegment(c, a, b), pointToSegment(d, a, b));
}

/**
 * Where stops would go with every hop the same length and pointing its true way.
 * One least-squares solve, so there's nothing to get stuck in; loops that can't
 * close with even hops share out the error.
 */
function evenlySpaced(network: Network, lengths: number[]): Point[] {
  const { nodes, edges } = network;
  const vectors = edges.map(({ a, b }, e): Point => {
    const dx = nodes[b].x - nodes[a].x;
    const dy = nodes[b].y - nodes[a].y;
    const length = Math.hypot(dx, dy) || 1;
    return [(dx / length) * lengths[e], (dy / length) * lengths[e]];
  });
  const around: { node: number; dx: number; dy: number }[][] = nodes.map(() => []);
  edges.forEach(({ a, b }, e) => {
    around[a].push({ node: b, dx: -vectors[e][0], dy: -vectors[e][1] });
    around[b].push({ node: a, dx: vectors[e][0], dy: vectors[e][1] });
  });

  // Walk the network once for a start that's already exact on every branch, then
  // relax the loops. Networks that don't connect are placed by where they really are.
  const scale = averageScale(network, lengths);
  const placed: Point[] = nodes.map(() => [0, 0]);
  const seen = new Set<number>();
  nodes.forEach((node, start) => {
    if (seen.has(start)) return;
    placed[start] = [(node.x - nodes[0].x) * scale, (node.y - nodes[0].y) * scale];
    seen.add(start);
    const queue = [start];
    for (let current = queue.shift(); current !== undefined; current = queue.shift()) {
      for (const { node: next, dx, dy } of around[current]) {
        if (seen.has(next)) continue;
        seen.add(next);
        placed[next] = [placed[current][0] - dx, placed[current][1] - dy];
        queue.push(next);
      }
    }
  });
  for (let sweep = 0; sweep < 600; sweep++) {
    around.forEach((near, i) => {
      if (near.length < 2) return;
      let x = 0;
      let y = 0;
      for (const { node, dx, dy } of near) {
        x += placed[node][0] + dx;
        y += placed[node][1] + dy;
      }
      placed[i] = [x / near.length, y / near.length];
    });
  }
  return placed;
}

/**
 * How long each hop should be, in even hops. Nearly always one. A wide corridor needs
 * room to turn, and a hop that skips past a string of stops on another line has to
 * reach as far as they do, or the loop between them could only close by crumpling.
 */
function hopTargets({ nodes, edges }: Network): number[] {
  const around: { node: number; edge: number; length: number }[][] = nodes.map(() => []);
  const lengths = edges.map(({ a, b }) => Math.hypot(nodes[a].x - nodes[b].x, nodes[a].y - nodes[b].y));
  edges.forEach(({ a, b }, edge) => {
    around[a].push({ node: b, edge, length: lengths[edge] });
    around[b].push({ node: a, edge, length: lengths[edge] });
  });
  return edges.map(({ a, b, lines }, e) => {
    const wide = 1 + (Math.max(0, lines.length - 3) + Math.max(0, lines.length - 4)) * BAND_SHARE;
    const reached = new Map([[a, { hops: 0, length: 0 }]]);
    const queue = [a];
    for (let at = queue.shift(); at !== undefined && !reached.has(b); at = queue.shift()) {
      const { hops, length } = reached.get(at)!;
      for (const next of around[at]) {
        if (next.edge === e || reached.has(next.node)) continue;
        reached.set(next.node, { hops: hops + 1, length: length + next.length });
        queue.push(next.node);
      }
    }
    const round = reached.get(b);
    if (!round || round.hops <= 3) return wide;
    return Math.max(wide, round.hops * Math.min(1, lengths[e] / round.length) * 0.9);
  });
}

function averageScale({ nodes, edges }: Network, lengths: number[]): number {
  const real = edges.reduce((sum, { a, b }) => sum + Math.hypot(nodes[a].x - nodes[b].x, nodes[a].y - nodes[b].y), 0);
  return real > 0 ? lengths.reduce((sum, length) => sum + length, 0) / real : 1;
}

export type LatticeOptions = {
  seed?: number;
  /** The length, in hops, a level hop between two places needs for their names to sit side by side. */
  levelHop?: (a: number, b: number) => number;
};

type Candidate = LatticeLayout & { cost: number };

export function layoutOnLattice(network: Network, options: LatticeOptions = {}): Candidate {
  const { nodes, edges, lines } = network;
  const levelHop = options.levelHop ?? (() => 1);
  const random = seededRandom(options.seed ?? 1);
  const count = nodes.length;

  const incident: number[][] = nodes.map(() => []);
  edges.forEach(({ a, b }, e) => {
    incident[a].push(e);
    incident[b].push(e);
  });
  const indexOf = new Map(edges.map(({ a, b }, e) => [edgeKey(a, b), e]));

  // Lines turning at each stop: which pair of hops, and how many lines do it.
  const turns: { first: number; second: number; weight: number }[][] = nodes.map(() => []);
  const continues = new Set<string>();
  for (const line of lines) {
    for (let i = 1; i < line.nodes.length - 1; i++) {
      const first = indexOf.get(edgeKey(line.nodes[i - 1], line.nodes[i]))!;
      const second = indexOf.get(edgeKey(line.nodes[i], line.nodes[i + 1]))!;
      if (first === second) continue;
      continues.add(edgeKey(first, second));
      const here = turns[line.nodes[i]];
      const known = here.find((t) => (t.first === first && t.second === second) || (t.first === second && t.second === first));
      if (known) known.weight += 0.35;
      else here.push({ first, second, weight: 1 });
    }
  }

  const bearing = edges.map(({ a, b }): Point => {
    const dx = nodes[b].x - nodes[a].x;
    const dy = nodes[b].y - nodes[a].y;
    const length = Math.hypot(dx, dy) || 1;
    return [dx / length, dy / length];
  });
  const realLengths = edges.map(({ a, b }) => Math.hypot(nodes[a].x - nodes[b].x, nodes[a].y - nodes[b].y));
  const median = [...realLengths].sort((a, b) => a - b)[Math.floor(edges.length / 2)] || 1;
  // A long hop's bearing is the shape of the map; a two-block hop's is noise.
  const bearingWeight = realLengths.map((length) => Math.max(0.35, Math.min(2, Math.sqrt(length / median))));
  const halfBand = edges.map(({ lines: running }) => ((running.length - 1) / 2) * BAND_SHARE * HOP);

  const real = nodes.map(({ x, y }): Point => [x, y]);
  const reallyCross = new Set<string>();
  edges.forEach((e, i) =>
    edges.slice(i + 1).forEach((f, k) => {
      if (segmentsCross(real[e.a], real[e.b], real[f.a], real[f.b])) reallyCross.add(edgeKey(i, i + 1 + k));
    })
  );

  const spans = hopTargets(network);
  const anchors = evenlySpaced(
    network,
    spans.map((span) => span * HOP)
  );
  let positions = anchors.map(([x, y]): Point => [Math.round(x), Math.round(y)]);
  const shapes: Shape[] = edges.map(() => 2);
  const paths: Point[][] = [];
  const outAtA: number[] = [];
  const outAtB: number[] = [];
  // Each hop's bounding box, flat: ruling out hops nowhere near each other is most
  // of the work, so it has to be cheap.
  const boxes = new Float64Array(edges.length * 4);

  const redraw = (e: number) => {
    const { a, b } = edges[e];
    const path = hopPoints(positions[a], positions[b], shapes[e]);
    paths[e] = path;
    outAtA[e] = directionOf(path[0], path[1]);
    outAtB[e] = directionOf(path[path.length - 1], path[path.length - 2]);
    const [ax, ay] = positions[a];
    const [bx, by] = positions[b];
    boxes[e * 4] = ax < bx ? ax : bx;
    boxes[e * 4 + 1] = ay < by ? ay : by;
    boxes[e * 4 + 2] = ax < bx ? bx : ax;
    boxes[e * 4 + 3] = ay < by ? by : ay;
  };
  const outAt = (e: number, node: number) => (edges[e].a === node ? outAtA[e] : outAtB[e]);
  const eighths = (p: number, q: number) => {
    const d = Math.abs(p - q) % 8;
    return Math.min(d, 8 - d);
  };

  const turnCost = (node: number) => {
    let cost = 0;
    for (const { first, second, weight } of turns[node]) {
      // Straight on is leaving by the opposite side to the one it came in on.
      cost += COST.turnAtStop[4 - eighths(outAt(first, node), outAt(second, node))] * weight;
    }
    const near = incident[node];
    for (let i = 0; i < near.length; i++) {
      for (let j = i + 1; j < near.length; j++) {
        const apart = eighths(outAt(near[i], node), outAt(near[j], node));
        if (apart === 0) cost += COST.sameWay;
        else if (apart === 1) cost += COST.narrow + COST.narrow * (halfBand[near[i]] + halfBand[near[j]]);
      }
    }
    return cost;
  };

  const hopCost = (e: number) => {
    const { a, b } = edges[e];
    const dx = positions[b][0] - positions[a][0];
    const dy = positions[b][1] - positions[a][1];
    const span = Math.hypot(dx, dy);
    if (span === 0) return 1000;
    const path = paths[e];
    let length = 0;
    for (let i = 1; i < path.length; i++) length += Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]);
    const flat = Math.abs(dx) / span;
    const level = dy === 0 ? levelHop(a, b) : flat > 0.93 ? (1 + levelHop(a, b)) / 2 : 1;
    const target = Math.max(level, spans[e]);
    const stretch = length / HOP / target - 1;
    const off = 1 - (dx * bearing[e][0] + dy * bearing[e][1]) / span;
    return (
      (stretch > 0 ? COST.long : COST.short * (1 + Math.max(0, edges[e].lines.length - 4))) * stretch * stretch +
      COST.bearing * bearingWeight[e] * off * (1 + off) +
      (path.length - 2) * COST.turnBetween
    );
  };

  const pairCost = (e: number, f: number) => {
    const clear = CLEARANCE * HOP + halfBand[e] + halfBand[f];
    const p = e * 4;
    const q = f * 4;
    if (boxes[p] - boxes[q + 2] >= clear || boxes[q] - boxes[p + 2] >= clear) return 0;
    if (boxes[p + 1] - boxes[q + 3] >= clear || boxes[q + 1] - boxes[p + 3] >= clear) return 0;
    const { a, b } = edges[e];
    const { a: c, b: d } = edges[f];
    const shared = a === c || a === d ? a : b === c || b === d ? b : -1;
    const one = paths[e];
    const two = paths[f];
    let gap = Infinity;
    let crossed = false;
    if (shared >= 0) {
      // Hops that meet can't clear each other at the stop they share: check their far ends.
      const farE = positions[a === shared ? b : a];
      const farF = positions[c === shared ? d : c];
      for (let i = 1; i < two.length; i++) gap = Math.min(gap, pointToSegment(farE, two[i - 1], two[i]));
      for (let i = 1; i < one.length; i++) gap = Math.min(gap, pointToSegment(farF, one[i - 1], one[i]));
      if (one.length > 2 || two.length > 2) {
        for (let i = 1; i < one.length; i++) {
          for (let j = 1; j < two.length; j++) crossed ||= segmentsCross(one[i - 1], one[i], two[j - 1], two[j]);
        }
      }
      if (crossed) return COST.crossing;
      return gap >= clear * 0.8 ? 0 : COST.crowding * (1 - gap / (clear * 0.8)) ** 2;
    }
    for (let i = 1; i < one.length && !crossed; i++) {
      for (let j = 1; j < two.length && !crossed; j++) {
        crossed = segmentsCross(one[i - 1], one[i], two[j - 1], two[j]);
        if (!crossed) gap = Math.min(gap, segmentGap(one[i - 1], one[i], two[j - 1], two[j]));
      }
    }
    if (crossed) return reallyCross.has(edgeKey(e, f)) ? COST.realCrossing : COST.crossing;
    if (gap === 0) return COST.crossing;
    return gap >= clear ? 0 : COST.crowding * (1 - gap / clear) ** 2;
  };

  const driftCost = (node: number) => {
    const dx = (positions[node][0] - anchors[node][0]) / HOP;
    const dy = (positions[node][1] - anchors[node][1]) / HOP;
    return COST.drift * (dx * dx + dy * dy);
  };

  edges.forEach((_, e) => redraw(e));

  const marks = new Int32Array(edges.length);
  const widest = CLEARANCE * HOP + 2 * Math.max(0, ...halfBand);
  const close = new Int32Array(edges.length);
  let mark = 0;
  /** Everything that can change when these stops move together. */
  const costAround = (moved: number[], stretched: number[], touched: number[], ends: number[]) => {
    let cost = 0;
    for (const node of moved) cost += driftCost(node);
    for (const e of stretched) cost += hopCost(e);
    for (const node of ends) cost += turnCost(node);
    // Hops wholly inside the group keep their places relative to each other, so
    // only pairs with something outside it, or stretched by it, can change.
    mark += 2;
    for (const e of touched) marks[e] = mark;
    for (const e of stretched) marks[e] = mark + 1;
    // Most hops are nowhere near the ones that moved. Rule those out once, together.
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const e of touched) {
      const p = e * 4;
      if (boxes[p] < minX) minX = boxes[p];
      if (boxes[p + 1] < minY) minY = boxes[p + 1];
      if (boxes[p + 2] > maxX) maxX = boxes[p + 2];
      if (boxes[p + 3] > maxY) maxY = boxes[p + 3];
    }
    let count = 0;
    for (let f = 0; f < edges.length; f++) {
      const q = f * 4;
      if (boxes[q] - maxX >= widest || minX - boxes[q + 2] >= widest || boxes[q + 1] - maxY >= widest || minY - boxes[q + 3] >= widest) continue;
      close[count++] = f;
    }
    for (const e of touched) {
      const rigid = marks[e] === mark;
      for (let k = 0; k < count; k++) {
        const f = close[k];
        if (f === e || (rigid && marks[f] >= mark) || (!rigid && marks[f] === mark + 1 && f < e)) continue;
        cost += pairCost(e, f);
      }
    }
    return cost;
  };

  /** Picks, for a hop that moved, the way of bending that turns least at its two ends. */
  const straighten = (e: number) => {
    let best: Shape = shapes[e];
    let bestCost = Infinity;
    for (const shape of SHAPES) {
      shapes[e] = shape;
      redraw(e);
      const cost = turnCost(edges[e].a) + turnCost(edges[e].b) + (paths[e].length - 2) * COST.turnBetween;
      if (cost < bestCost - 1e-9) {
        bestCost = cost;
        best = shape;
      }
      if (paths[e].length === 2) break;
    }
    shapes[e] = best;
    redraw(e);
  };

  const inSet = new Uint8Array(count);
  /** `size` stops spreading out from `start`, never going through `barrier`. */
  const spread = (start: number, barrier: number, size: number) => {
    const set = [start];
    inSet[start] = 1;
    for (let i = 0; i < set.length && set.length < size; i++) {
      for (const e of incident[set[i]]) {
        const next = edges[e].a === set[i] ? edges[e].b : edges[e].a;
        if (next === barrier || inSet[next] || set.length >= size) continue;
        inSet[next] = 1;
        set.push(next);
      }
    }
    for (const node of set) inSet[node] = 0;
    return set;
  };

  const shift = (set: number[], dx: number, dy: number, temperature: number): number => {
    for (const node of set) inSet[node] = 1;
    const stretched: number[] = [];
    const touched: number[] = [];
    const ends = new Set<number>();
    for (const node of set) {
      for (const e of incident[node]) {
        const { a, b } = edges[e];
        if (inSet[a] && inSet[b]) {
          if (a === node) touched.push(e);
          continue;
        }
        touched.push(e);
        stretched.push(e);
        ends.add(a);
        ends.add(b);
      }
    }
    for (const node of set) inSet[node] = 0;
    const endList = [...ends];
    const before = costAround(set, stretched, touched, endList);
    const oldShapes = stretched.map((e) => shapes[e]);
    for (const node of set) positions[node] = [positions[node][0] + dx, positions[node][1] + dy];
    for (const e of touched) redraw(e);
    for (const e of stretched) straighten(e);
    const after = costAround(set, stretched, touched, endList);
    const change = after - before;
    if (change <= 0 || (temperature > 0 && random() < Math.exp(-change / temperature))) return change;
    for (const node of set) positions[node] = [positions[node][0] - dx, positions[node][1] - dy];
    stretched.forEach((e, i) => (shapes[e] = oldShapes[i]));
    for (const e of touched) redraw(e);
    return 0;
  };

  const total = () => {
    let cost = 0;
    nodes.forEach((_, n) => (cost += driftCost(n) + turnCost(n)));
    edges.forEach((_, e) => {
      cost += hopCost(e);
      for (let f = e + 1; f < edges.length; f++) cost += pairCost(e, f);
    });
    return cost;
  };

  /** Swings everything beyond a hop round so the hop points squarely one of the eight ways. */
  const squareUp = (temperature: number) => {
    const e = Math.floor(random() * edges.length);
    const [from, to] = random() < 0.5 ? [edges[e].a, edges[e].b] : [edges[e].b, edges[e].a];
    const dx = positions[to][0] - positions[from][0];
    const dy = positions[to][1] - positions[from][1];
    const facing = Math.atan2(dy, dx) / (Math.PI / 4) + (random() - 0.5) * 1.8;
    const direction = (Math.round(facing) + 8) % 8;
    const level = direction % 4 === 0 ? levelHop(from, to) : 1;
    const steps = Math.max(1, Math.round((direction % 2 === 0 ? HOP : DIAGONAL_HOP) * Math.max(level, spans[e])) + (random() < 0.3 ? 1 : 0));
    const tx = STEP[direction][0] * steps - dx;
    const ty = STEP[direction][1] * steps - dy;
    if (tx === 0 && ty === 0) return 0;
    const size = random() < 0.5 ? count : 1 + Math.floor(random() * Math.min(count, 12));
    return shift(spread(to, from, size), tx, ty, temperature);
  };
  const nudge = (temperature: number) => {
    const node = Math.floor(random() * count);
    const near = incident[node];
    const e = near[Math.floor(random() * near.length)];
    const barrier = edges[e].a === node ? edges[e].b : edges[e].a;
    const size = random() < 0.4 ? 1 : random() < 0.6 ? 1 + Math.floor(random() * Math.min(count, 10)) : count;
    const [sx, sy] = STEP[Math.floor(random() * 8)];
    const reach = 1 + Math.floor(random() * random() * 5);
    return shift(spread(node, barrier, size), sx * reach, sy * reach, temperature);
  };

  if (edges.length > 0) {
    edges.forEach((_, e) => straighten(e));
    const rounds = Math.round(Math.min(60_000, Math.max(16_000, 550 * count)));
    const hot = 9;
    const cold = 0.12;
    let cost = total();
    let best: Candidate = { positions, shapes: [...shapes], cost };
    for (let i = 0; i < rounds; i++) {
      const temperature = hot * (cold / hot) ** (i / rounds);
      cost += random() < 0.45 ? squareUp(temperature) : nudge(temperature);
      if (i > rounds * 0.5 && cost < best.cost - 1e-6) best = { positions: [...positions], shapes: [...shapes], cost };
    }
    positions = [...best.positions];
    best.shapes.forEach((shape, e) => (shapes[e] = shape));
    edges.forEach((_, e) => redraw(e));
    for (let i = 0; i < rounds / 4; i++) random() < 0.4 ? squareUp(0) : nudge(0);
  }
  return { positions, shapes: [...shapes], cost: total() };
}
