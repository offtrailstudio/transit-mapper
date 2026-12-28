import { edgeKey, Network } from "./network";
import { hopPoints, LatticeLayout } from "./lattice";

/**
 * Decides, wherever lines share a corridor, which runs beside which. Lines keep
 * their places along the whole corridor, and leave from the side they turn
 * towards, so bands only cross when the lines really do.
 */

/** Where a line sits across a hop: bands to the right of the hop's middle, looking from `a` to `b`. */
export type Slots = Map<number, number>[];

type Run = { edges: { edge: number; forward: boolean }[]; order: number[]; first: number };

/** Every order of a small group. Five lines is 120, and more than five is searched by swaps. */
function permutations(items: number[]): number[][] {
  if (items.length < 2) return [items];
  return items.flatMap((item, i) => permutations([...items.slice(0, i), ...items.slice(i + 1)]).map((rest) => [item, ...rest]));
}

function rearrangements(order: number[]): number[][] {
  if (order.length <= 5) return permutations([...order].sort((a, b) => a - b));
  const moved: number[][] = [];
  for (let from = 0; from < order.length; from++) {
    for (let to = 0; to < order.length; to++) {
      if (from === to) continue;
      const next = [...order];
      next.splice(to, 0, ...next.splice(from, 1));
      moved.push(next);
    }
  }
  return moved;
}

export function arrangeBands(network: Network, layout: LatticeLayout): Slots {
  const { edges, lines, nodes } = network;
  const incident: number[][] = nodes.map(() => []);
  edges.forEach(({ a, b }, e) => {
    incident[a].push(e);
    incident[b].push(e);
  });
  const indexOf = new Map(edges.map(({ a, b }, e) => [edgeKey(a, b), e]));

  // Which hop each line takes next, at each stop. A line through a stop twice keeps both.
  const passes: { line: number; first: number; second: number }[][] = nodes.map(() => []);
  lines.forEach((line, l) => {
    for (let i = 1; i < line.nodes.length - 1; i++) {
      const first = indexOf.get(edgeKey(line.nodes[i - 1], line.nodes[i]))!;
      const second = indexOf.get(edgeKey(line.nodes[i], line.nodes[i + 1]))!;
      if (first !== second) passes[line.nodes[i]].push({ line: l, first, second });
    }
  });

  // Hops whose lines all carry on together make one run, arranged once.
  const runOf: { run: number; forward: boolean }[] = [];
  const runs: Run[] = [];
  const partner = (e: number, node: number): number | null => {
    const through = passes[node].filter((p) => p.first === e || p.second === e);
    if (through.length !== edges[e].lines.length) return null;
    const next = new Set(through.map((p) => (p.first === e ? p.second : p.first)));
    if (next.size !== 1) return null;
    const [other] = next;
    return edges[other].lines.length === edges[e].lines.length ? other : null;
  };
  edges.forEach((edge, start) => {
    if (runOf[start]) return;
    const run: Run = { edges: [], order: [...edge.lines].sort((a, b) => a - b), first: 0 };
    const index = runs.push(run) - 1;
    const add = (e: number, forward: boolean) => {
      runOf[e] = { run: index, forward };
      run.edges.push({ edge: e, forward });
    };
    add(start, true);
    for (const outward of [true, false]) {
      let e = start;
      let node = outward ? edge.b : edge.a;
      for (let next = partner(e, node); next !== null && !runOf[next]; next = partner(e, node)) {
        // Forward when the run, walked from its start's `a` to `b`, crosses this hop the same way.
        const entersAtA = edges[next].a === node;
        add(next, outward ? entersAtA : !entersAtA);
        node = entersAtA ? edges[next].b : edges[next].a;
        e = next;
      }
    }
    run.first = -(run.order.length - 1) / 2;
  });

  /** A line's place across a hop, counted rightwards for someone leaving `node` along it. */
  const placeLeaving = (e: number, node: number, line: number, byRank: boolean) => {
    const { run, forward } = runOf[e];
    const rank = runs[run].order.indexOf(line) + (byRank ? -(runs[run].order.length - 1) / 2 : runs[run].first);
    return (edges[e].a === node) === forward ? rank : -rank;
  };

  const heading = (e: number, node: number) => {
    const { a, b } = edges[e];
    const path = hopPoints(layout.positions[a], layout.positions[b], layout.shapes[e]);
    const [from, to] = a === node ? [path[0], path[1]] : [path[path.length - 1], path[path.length - 2]];
    return Math.atan2(to[1] - from[1], to[0] - from[0]);
  };
  const headings = nodes.map((_, n) => new Map(incident[n].map((e) => [e, heading(e, n)])));
  /** How far round to the right a line turns at a stop, from -180 to 180. */
  const turn = (node: number, from: number, to: number) => {
    const angle = headings[node].get(to)! - (headings[node].get(from)! + Math.PI);
    return Math.atan2(Math.sin(angle), Math.cos(angle));
  };

  /** Bands that have to cross at a stop, given everyone's current places. */
  const crossingsAt = (node: number) => {
    const here = passes[node];
    let crossings = 0;
    for (let i = 0; i < here.length; i++) {
      for (let j = i + 1; j < here.length; j++) {
        const p = here[i];
        const q = here[j];
        if (p.line === q.line) continue;
        for (const shared of [p.first, p.second]) {
          if (shared !== q.first && shared !== q.second) continue;
          const pNext = shared === p.first ? p.second : p.first;
          const qNext = shared === q.first ? q.second : q.first;
          // Arriving along the shared hop, so its places read the other way round.
          const before = -placeLeaving(shared, node, p.line, true) + placeLeaving(shared, node, q.line, true);
          const after =
            pNext === qNext
              ? placeLeaving(pNext, node, p.line, true) - placeLeaving(qNext, node, q.line, true)
              : turn(node, shared, pNext) - turn(node, shared, qNext);
          if (before * after < 0) crossings += pNext === qNext ? 0.5 : 1;
        }
      }
    }
    // A line that ends between two that carry on leaves a hole for them to close.
    for (const e of incident[node]) {
      const through = new Set(here.filter((p) => p.first === e || p.second === e).map((p) => p.line));
      const { order } = runs[runOf[e].run];
      order.forEach((line, i) => {
        if (through.has(line)) return;
        if (order.slice(0, i).some((l) => through.has(l)) && order.slice(i + 1).some((l) => through.has(l))) crossings += 0.4;
      });
    }
    return crossings;
  };

  const endsOf = runs.map((run) => [...new Set(run.edges.flatMap(({ edge }) => [edges[edge].a, edges[edge].b]))]);
  /** Tries every arrangement of one run at a time until nothing helps. */
  const settle = (fixed: number) => {
    for (let sweep = 0, improved = true; improved && sweep < 12; sweep++) {
      improved = false;
      runs.forEach((run, r) => {
        if (run.order.length < 2 || r === fixed) return;
        const cost = () => endsOf[r].reduce((sum, node) => sum + crossingsAt(node), 0);
        let best = run.order;
        let bestCost = cost();
        if (bestCost === 0) return;
        for (const order of rearrangements(run.order)) {
          run.order = order;
          const next = cost();
          if (next < bestCost - 1e-9) {
            best = order;
            bestCost = next;
            improved = true;
          }
        }
        run.order = best;
      });
    }
  };
  settle(-1);
  // Moving a line across often only pays once the corridors either side follow suit,
  // so hold each corridor in a new order, let the rest settle around it, and compare.
  const allCrossings = () => nodes.reduce((sum, _, node) => sum + (passes[node].length > 0 ? crossingsAt(node) : 0), 0);
  let fewest = allCrossings();
  for (let again = true, tries = 0; again && fewest > 0 && tries < 3; tries++) {
    again = false;
    runs.forEach((run, r) => {
      if (run.order.length < 2 || fewest === 0) return;
      const trials = run.order.length <= 3 ? rearrangements(run.order) : run.order.flatMap((_, from) =>
        [0, run.order.length - 1].map((to) => {
          const next = [...run.order];
          next.splice(to, 0, ...next.splice(from, 1));
          return next;
        })
      );
      for (const order of trials) {
        const saved = runs.map((other) => other.order);
        run.order = order;
        settle(r);
        settle(-1);
        const crossings = allCrossings();
        if (crossings < fewest - 1e-9) {
          fewest = crossings;
          again = true;
        } else {
          runs.forEach((other, i) => (other.order = saved[i]));
        }
      }
    });
  }

  // Slide each corridor sideways so the lines that carry on past its ends carry on
  // straight, rather than stepping over to stay centred.
  const stepCost = (r: number) => {
    let cost = 0.12 * Math.abs(runs[r].first + (runs[r].order.length - 1) / 2);
    for (const node of endsOf[r]) {
      for (const { line, first, second } of passes[node]) {
        if (runOf[first].run !== r && runOf[second].run !== r) continue;
        cost += Math.abs(placeLeaving(first, node, line, false) + placeLeaving(second, node, line, false));
      }
    }
    return cost;
  };
  for (let sweep = 0; sweep < 12; sweep++) {
    runs.forEach((run, r) => {
      const centred = -(run.order.length - 1) / 2;
      let best = run.first;
      let bestCost = stepCost(r);
      for (let step = -run.order.length * 2; step <= run.order.length * 2; step++) {
        run.first = centred + step / 2;
        const cost = stepCost(r);
        if (cost < bestCost - 1e-9) {
          best = run.first;
          bestCost = cost;
        }
      }
      run.first = best;
    });
  }

  return edges.map((edge, e) => {
    const { run, forward } = runOf[e];
    return new Map(
      edge.lines.map((line) => {
        const place = runs[run].first + runs[run].order.indexOf(line);
        return [line, forward ? place : -place];
      })
    );
  });
}
