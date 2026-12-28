import { primaryStopIds } from "../lines";
import { project } from "../octilinear";
import { approxMetersBetween, clusterStations } from "../stationClusters";
import { TransitMapData } from "../types";

/** A place on the diagram. Stops within walking distance of each other share one. */
export type NetworkNode = { stopIds: string[]; name: string; x: number; y: number };

/** A hop between two neighbouring places, and which lines run along it. */
export type NetworkEdge = { a: number; b: number; lines: number[] };

export type NetworkLine = {
  routeId: string;
  name: string;
  color: string;
  /** Every place the line runs through, in order, including ones it doesn't stop at. */
  nodes: number[];
  /** Whether it stops at each of `nodes`. A line that skips a stop gets no dot there. */
  calls: boolean[];
};

export type Network = { nodes: NetworkNode[]; edges: NetworkEdge[]; lines: NetworkLine[] };

// How much longer than the straight hop a corridor may be before an express
// stops being "the same route, skipping stops" and becomes a different way round.
const CORRIDOR_DETOUR = 1.22;
// How far off the straight hop the skipped stops may sit, as a share of its length.
const CORRIDOR_SPREAD = 0.2;

export const edgeKey = (a: number, b: number) => (a < b ? `${a}-${b}` : `${b}-${a}`);

type Point = { x: number; y: number };
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

function distanceToSegment(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length2 = dx * dx + dy * dy;
  const t = length2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length2));
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
}

/**
 * The stops an express passes on one hop: the shortest way from `from` to `to`
 * along other lines, as long as it hugs the straight hop. Null when the hop really
 * is its own piece of route.
 */
function corridor(from: number, to: number, nodes: NetworkNode[], links: Map<number, Set<number>>): number[] | null {
  const direct = distance(nodes[from], nodes[to]);
  const limit = direct * CORRIDOR_DETOUR;
  const best = new Map<number, number>([[from, 0]]);
  const previous = new Map<number, number>();
  const open = new Set([from]);
  while (open.size > 0) {
    const current = [...open].reduce((a, b) => (best.get(b)! < best.get(a)! ? b : a));
    open.delete(current);
    if (current === to) break;
    for (const next of links.get(current) ?? []) {
      if (current === from && next === to) continue;
      const length = best.get(current)! + distance(nodes[current], nodes[next]);
      if (length > limit || length >= (best.get(next) ?? Infinity)) continue;
      if (next !== to && distanceToSegment(nodes[next], nodes[from], nodes[to]) > direct * CORRIDOR_SPREAD) continue;
      best.set(next, length);
      previous.set(next, current);
      open.add(next);
    }
  }
  if (!previous.has(to)) return null;
  const path = [to];
  while (path[0] !== from) path.unshift(previous.get(path[0])!);
  return path;
}

// Two operators' records of one station can sit at opposite ends of its platforms.
const NAMESAKE_METERS = 1000;

/** Joins nearby stops that share a name, give or take a trailing state: "Yonkers" and "Yonkers, NY". */
function mergeNamesakes(stops: TransitMapData["stops"], clusterOf: Map<string, string>): Map<string, string> {
  const plain = (name: string) => name.toLowerCase().replace(/,\s*[a-z]{2}$/, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const merged = new Map(clusterOf);
  stops.forEach((stop, i) => {
    const name = plain(stop.name);
    if (!name) return;
    for (const other of stops.slice(0, i)) {
      const [from, to] = [merged.get(stop.id), merged.get(other.id)];
      if (from === to || plain(other.name) !== name || approxMetersBetween(stop, other) > NAMESAKE_METERS) continue;
      for (const [id, cluster] of merged) if (cluster === from) merged.set(id, to!);
    }
  });
  return merged;
}

/**
 * Turns a map into the graph a diagram is drawn from. Hidden routes and stops no
 * route serves are left out. An express is threaded through the stops it skips, so
 * it runs beside the local as one more band instead of cutting its own way across.
 */
export function buildNetwork(data: TransitMapData): Network {
  const routes = data.routes.filter((route) => !route.hidden && primaryStopIds(route).length > 1);
  const served = new Set(routes.flatMap(primaryStopIds));
  const stops = data.stops.filter((stop) => served.has(stop.id));
  const clusterOf = mergeNamesakes(stops, clusterStations(stops));

  const nodes: NetworkNode[] = [];
  const nodeOf = new Map<string, number>();
  const members = new Map<string, typeof stops>();
  for (const stop of stops) {
    const cluster = clusterOf.get(stop.id) ?? stop.id;
    members.set(cluster, [...(members.get(cluster) ?? []), stop]);
  }
  for (const group of members.values()) {
    const places = group.map((stop) => project(stop.lng, stop.lat));
    for (const stop of group) nodeOf.set(stop.id, nodes.length);
    nodes.push({
      stopIds: group.map((stop) => stop.id),
      // The shortest of its names: "Yonkers" over "Yonkers, NY".
      name: group.map((stop) => stop.name).filter(Boolean).sort((a, b) => a.length - b.length)[0] ?? "",
      x: places.reduce((sum, [x]) => sum + x, 0) / places.length,
      // Down the page, like everything drawn from it.
      y: -places.reduce((sum, [, y]) => sum + y, 0) / places.length,
    });
  }

  const sequences = routes.map((route) =>
    primaryStopIds(route)
      .map((id) => nodeOf.get(id))
      .filter((node): node is number => node !== undefined)
      .filter((node, i, all) => node !== all[i - 1])
  );
  const links = new Map<number, Set<number>>();
  const link = (a: number, b: number) => {
    links.set(a, (links.get(a) ?? new Set()).add(b));
    links.set(b, (links.get(b) ?? new Set()).add(a));
  };
  for (const sequence of sequences) sequence.slice(1).forEach((node, i) => link(sequence[i], node));

  // Longest hops first: once an express is threaded, its own hop stops counting as
  // a link, so a longer express can't be routed along a shorter one's shortcut.
  const hops = [...links]
    .flatMap(([a, near]) => [...near].filter((b) => a < b).map((b): [number, number] => [a, b]))
    .sort((p, q) => distance(nodes[q[0]], nodes[q[1]]) - distance(nodes[p[0]], nodes[p[1]]));
  const threaded = new Map<string, number[]>();
  for (const [a, b] of hops) {
    const path = corridor(a, b, nodes, links);
    if (!path) continue;
    threaded.set(edgeKey(a, b), path);
    links.get(a)!.delete(b);
    links.get(b)!.delete(a);
  }

  const lines = routes.map((route, r): NetworkLine => {
    const sequence = sequences[r];
    const passed = new Set(sequence);
    const line: NetworkLine = {
      routeId: route.id,
      name: route.name,
      color: route.routeColor,
      nodes: sequence.slice(0, 1),
      calls: sequence.slice(0, 1).map(() => true),
    };
    // A threaded corridor can itself hold a threaded hop.
    const extend = (from: number, to: number) => {
      const path = threaded.get(edgeKey(from, to));
      if (!path) {
        line.nodes.push(to);
        line.calls.push(passed.has(to));
        return;
      }
      const forward = path[0] === from ? path : [...path].reverse();
      forward.slice(1).forEach((node, i) => extend(forward[i], node));
    };
    sequence.slice(1).forEach((node, i) => extend(sequence[i], node));
    return line;
  });

  const edges = new Map<string, NetworkEdge>();
  lines.forEach((line, l) =>
    line.nodes.slice(1).forEach((node, i) => {
      const a = Math.min(node, line.nodes[i]);
      const b = Math.max(node, line.nodes[i]);
      const edge = edges.get(edgeKey(a, b)) ?? { a, b, lines: [] };
      if (!edge.lines.includes(l)) edge.lines.push(l);
      edges.set(edgeKey(a, b), edge);
    })
  );
  return { nodes, edges: [...edges.values()], lines };
}
