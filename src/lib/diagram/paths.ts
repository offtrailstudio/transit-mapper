import { Slots } from "./bands";
import { hopPoints, LatticeLayout, Point } from "./lattice";
import { edgeKey, Network } from "./network";

/** A corner of a drawn line and how round it is. The first and last have no radius. */
export type Corner = { at: Point; radius: number };

export type DrawnLine = {
  routeId: string;
  color: string;
  corners: Corner[];
  /** One dot for each stop the line calls at, on the line's own band. */
  dots: { node: number; at: Point }[];
};

const add = (p: Point, v: Point, by: number): Point => [p[0] + v[0] * by, p[1] + v[1] * by];
const unit = (a: Point, b: Point): Point => {
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  return [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
};
/** To the right of someone heading along `d`, on a page where y runs down. */
const rightOf = (d: Point): Point => [-d[1], d[0]];

/** Where a rounded corner's curve starts and ends, and its radius once it fits its sides. */
export function fitCorner(corners: Corner[], i: number): { start: Point; end: Point; radius: number; right: boolean } | null {
  const { at, radius } = corners[i];
  const back = unit(at, corners[i - 1].at);
  const on = unit(at, corners[i + 1].at);
  const turn = Math.PI - Math.acos(Math.max(-1, Math.min(1, back[0] * on[0] + back[1] * on[1])));
  if (turn < 1e-3) return null;
  const share = (j: number) => (j === 0 || j === corners.length - 1 ? 1 : 0.5);
  const room = Math.min(
    Math.hypot(at[0] - corners[i - 1].at[0], at[1] - corners[i - 1].at[1]) * share(i - 1),
    Math.hypot(at[0] - corners[i + 1].at[0], at[1] - corners[i + 1].at[1]) * share(i + 1)
  );
  const tangent = Math.tan(turn / 2);
  const reach = Math.min(radius * tangent, room);
  return { start: add(at, back, reach), end: add(at, on, reach), radius: reach / tangent, right: back[0] * on[1] - back[1] * on[0] < 0 };
}

export function pathData(corners: Corner[]): string {
  const f = (n: number) => Number(n.toFixed(1));
  const parts = [`M${f(corners[0].at[0])} ${f(corners[0].at[1])}`];
  for (let i = 1; i < corners.length - 1; i++) {
    const curve = fitCorner(corners, i);
    if (!curve) continue;
    const { start, end, radius, right } = curve;
    parts.push(`L${f(start[0])} ${f(start[1])}A${f(radius)} ${f(radius)} 0 0 ${right ? 1 : 0} ${f(end[0])} ${f(end[1])}`);
  }
  const last = corners[corners.length - 1].at;
  parts.push(`L${f(last[0])} ${f(last[1])}`);
  return parts.join("");
}

/** The line as drawn, curves included, as short straight pieces: for measuring against. */
export function flatten(corners: Corner[]): Point[] {
  const points: Point[] = [corners[0].at];
  for (let i = 1; i < corners.length - 1; i++) {
    const curve = fitCorner(corners, i);
    if (!curve) continue;
    const { start, end } = curve;
    const { at } = corners[i];
    points.push(start);
    // A quadratic through the corner is close enough to the arc to measure with.
    for (const t of [0.25, 0.5, 0.75]) {
      const u = 1 - t;
      const pull = (k: 0 | 1) => u * u * start[k] + 2 * u * t * at[k] + t * t * end[k];
      points.push([pull(0), pull(1)]);
    }
    points.push(end);
  }
  points.push(corners[corners.length - 1].at);
  return points;
}

function nearestOn(points: Point[], p: Point): Point {
  let best = points[0];
  let bestDistance = Infinity;
  for (let i = 1; i < points.length; i++) {
    const [a, b] = [points[i - 1], points[i]];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const length2 = dx * dx + dy * dy;
    const t = length2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / length2));
    const at: Point = [a[0] + t * dx, a[1] + t * dy];
    const distance = Math.hypot(at[0] - p[0], at[1] - p[1]);
    if (distance < bestDistance) {
      best = at;
      bestDistance = distance;
    }
  }
  return best;
}

type Leg = { from: Point; to: Point; way: Point; offset: number; reach: number };

/**
 * Draws every line at its place in its corridor. Bends shared by a corridor are cut
 * from circles with one centre, so parallel bands stay parallel all the way round.
 */
export function drawLines(
  network: Network,
  layout: LatticeLayout,
  slots: Slots,
  size: { step: number; band: number; width: number }
): DrawnLine[] {
  const { edges, lines } = network;
  const indexOf = new Map(edges.map(({ a, b }, e) => [edgeKey(a, b), e]));
  const place = (p: Point): Point => [p[0] * size.step, p[1] * size.step];
  // The widest place in a corridor sets the middle of its bends, so its inside band still curves.
  const reachOf = slots.map((slot) => Math.max(0, ...[...slot.values()].map(Math.abs)) * size.band);

  return lines.map((line, l): DrawnLine => {
    const legs: Leg[] = [];
    for (let i = 1; i < line.nodes.length; i++) {
      const e = indexOf.get(edgeKey(line.nodes[i - 1], line.nodes[i]))!;
      const { a, b } = edges[e];
      const points = hopPoints(layout.positions[a], layout.positions[b], layout.shapes[e]).map(place);
      const forward = a === line.nodes[i - 1];
      if (!forward) points.reverse();
      const offset = slots[e].get(l)! * size.band * (forward ? 1 : -1);
      for (let k = 1; k < points.length; k++) {
        const way = unit(points[k - 1], points[k]);
        const last = legs[legs.length - 1];
        const straightOn = last && last.way[0] * way[0] + last.way[1] * way[1] > 0.999;
        if (straightOn && Math.abs(last.offset - offset) < 1e-6) {
          last.to = points[k];
          last.reach = reachOf[e];
        } else legs.push({ from: points[k - 1], to: points[k], way, offset, reach: reachOf[e] });
      }
    }

    // Ends are round, so a line stops at its last stop and the cap goes on round the dot.
    const cap = size.width * 0.3;
    const first = legs[0];
    const final = legs[legs.length - 1];
    const corners: Corner[] = [
      { at: add(first.from, rightOf(first.way), first.offset), radius: 0 },
    ];
    for (let i = 1; i < legs.length; i++) {
      const p = legs[i - 1];
      const q = legs[i];
      const turn = p.way[0] * q.way[1] - p.way[1] * q.way[0];
      const along = p.way[0] * q.way[0] + p.way[1] * q.way[1];
      if (Math.abs(turn) < 1e-3) {
        const shift = q.offset - p.offset;
        if (along < 0) {
          // Straight back the way it came: square off the end.
          corners.push({ at: add(add(p.to, rightOf(p.way), p.offset), p.way, cap), radius: 0 });
          corners.push({ at: add(add(q.from, rightOf(q.way), q.offset), q.way, -cap), radius: 0 });
          continue;
        }
        // Stepping over to a new place: a short 45 degree slant, halfway along the hop.
        const middle: Point = [(q.from[0] + q.to[0]) / 2, (q.from[1] + q.to[1]) / 2];
        const radius = size.width * 1.2;
        corners.push({ at: add(add(middle, rightOf(q.way), p.offset), q.way, -Math.abs(shift) / 2), radius });
        corners.push({ at: add(add(middle, rightOf(q.way), q.offset), q.way, Math.abs(shift) / 2), radius });
        continue;
      }
      // Where the two offset legs meet.
      const start = add(p.from, rightOf(p.way), p.offset);
      const other = add(q.from, rightOf(q.way), q.offset);
      const t = ((other[0] - start[0]) * q.way[1] - (other[1] - start[1]) * q.way[0]) / turn;
      const inside = Math.sign(turn) * ((p.offset + q.offset) / 2);
      corners.push({ at: add(start, p.way, t), radius: Math.max(size.width * 0.6, Math.max(p.reach, q.reach) + size.width * 1.25 - inside) });
    }
    corners.push({ at: add(final.to, rightOf(final.way), final.offset), radius: 0 });

    const drawn = flatten(corners);
    const dots = line.nodes.flatMap((node, i) =>
      line.calls[i] ? [{ node, at: nearestOn(drawn, place(layout.positions[node])) }] : []
    );
    return { routeId: line.routeId, color: line.color, corners, dots };
  });
}
