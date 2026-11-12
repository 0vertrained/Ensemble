/**
 * Where each page of the wiki sits when the wiki is drawn as a graph.
 *
 * Pages that link to each other pull together and all pages push apart,
 * until the picture settles: the usual way such graphs are laid out. Nothing
 * here is random. The same wiki always gives the same picture, so a page is
 * found where it was last time, and the picture can be tested.
 */
import type { WikiGraph } from "../data.js";

export interface Placed {
  id: string;
  title: string;
  missing: boolean;
  degree: number;
  x: number;
  y: number;
}

/** The display's unit: everything on it sits on a grid of this many pixels. */
const UNIT = 3;

export function layout(graph: WikiGraph, width: number, height: number, rounds = 220): Placed[] {
  const count = graph.nodes.length;
  if (count === 0) return [];
  const index = new Map(graph.nodes.map((node, i) => [node.id, i]));
  // Start on a circle, the busiest pages nearest the middle, so the first round already has some shape.
  const order = graph.nodes.map((_, i) => i).sort((a, b) => (graph.nodes[b]?.degree ?? 0) - (graph.nodes[a]?.degree ?? 0) || a - b);
  const x = new Array<number>(count).fill(0);
  const y = new Array<number>(count).fill(0);
  order.forEach((node, rank) => {
    const angle = rank * 2.399963; // the golden angle: no two pages start on the same spoke
    const reach = Math.sqrt((rank + 0.5) / count) * Math.min(width, height) * 0.42;
    x[node] = width / 2 + Math.cos(angle) * reach;
    y[node] = height / 2 + Math.sin(angle) * reach;
  });
  if (count === 1) return [{ ...(graph.nodes[0] as WikiGraph["nodes"][number]), x: snap(width / 2), y: snap(height / 2) }];

  const edges = graph.edges.flatMap((edge) => {
    const from = index.get(edge.from);
    const to = index.get(edge.to);
    return from === undefined || to === undefined || from === to ? [] : [[from, to] as const];
  });
  // How far apart linked pages want to be. A few pages should sit together in the middle, not fill the picture.
  const room = Math.min(132, Math.sqrt((width * height) / count) * 0.8);
  for (let round = 0; round < rounds; round++) {
    const dx = new Array<number>(count).fill(0);
    const dy = new Array<number>(count).fill(0);
    for (let a = 0; a < count; a++) {
      for (let b = a + 1; b < count; b++) {
        let ox = (x[a] as number) - (x[b] as number);
        let oy = (y[a] as number) - (y[b] as number);
        if (ox === 0 && oy === 0) ox = 0.01 * (a - b);
        const far = Math.max(1, Math.hypot(ox, oy));
        const push = (room * room) / far;
        ox = (ox / far) * push;
        oy = (oy / far) * push;
        dx[a] = (dx[a] as number) + ox;
        dy[a] = (dy[a] as number) + oy;
        dx[b] = (dx[b] as number) - ox;
        dy[b] = (dy[b] as number) - oy;
      }
    }
    for (const [from, to] of edges) {
      const ox = (x[from] as number) - (x[to] as number);
      const oy = (y[from] as number) - (y[to] as number);
      const far = Math.max(1, Math.hypot(ox, oy));
      const pull = (far * far) / room;
      dx[from] = (dx[from] as number) - (ox / far) * pull;
      dy[from] = (dy[from] as number) - (oy / far) * pull;
      dx[to] = (dx[to] as number) + (ox / far) * pull;
      dy[to] = (dy[to] as number) + (oy / far) * pull;
    }
    // Each round may move a page less far than the one before, so the picture comes to rest.
    const most = Math.max(1, (Math.min(width, height) / 8) * (1 - round / rounds));
    for (let node = 0; node < count; node++) {
      // A pull to the middle keeps pages with no links, and groups with no link between them, from drifting off.
      const mx = (dx[node] as number) + (width / 2 - (x[node] as number)) * 0.08;
      const my = (dy[node] as number) + (height / 2 - (y[node] as number)) * 0.14;
      const far = Math.max(1, Math.hypot(mx, my));
      x[node] = (x[node] as number) + (mx / far) * Math.min(far, most);
      y[node] = (y[node] as number) + (my / far) * Math.min(far, most);
    }
  }
  // The picture is wider than it is tall, so turn what settled until its long side lies along the width.
  const meanX = x.reduce((sum, v) => sum + v, 0) / count;
  const meanY = y.reduce((sum, v) => sum + v, 0) / count;
  let xx = 0;
  let yy = 0;
  let xy = 0;
  for (let node = 0; node < count; node++) {
    const ox = (x[node] as number) - meanX;
    const oy = (y[node] as number) - meanY;
    xx += ox * ox;
    yy += oy * oy;
    xy += ox * oy;
  }
  const turn = -0.5 * Math.atan2(2 * xy, xx - yy);
  for (let node = 0; node < count; node++) {
    const ox = (x[node] as number) - meanX;
    const oy = (y[node] as number) - meanY;
    x[node] = ox * Math.cos(turn) - oy * Math.sin(turn);
    y[node] = ox * Math.sin(turn) + oy * Math.cos(turn);
  }
  // Fit what settled into the picture: centred, shrunk if it spilled over, and never stretched far past its size.
  const left = Math.min(...x);
  const top = Math.min(...y);
  const wide = Math.max(1, Math.max(...x) - left);
  const tall = Math.max(1, Math.max(...y) - top);
  const scale = Math.min((width - 2 * MARGIN_X) / wide, (height - MARGIN_TOP - MARGIN_BOTTOM) / tall, 1.25);
  const offsetX = (width - wide * scale) / 2;
  const offsetY = MARGIN_TOP + (height - MARGIN_TOP - MARGIN_BOTTOM - tall * scale) / 2;
  return graph.nodes.map((node, i) => ({ ...node, x: snap(offsetX + ((x[i] as number) - left) * scale), y: snap(offsetY + ((y[i] as number) - top) * scale) }));
}

/** Room kept clear at the sides for a page's name, above for its square, and below for the name under it. */
const MARGIN_X = 84;
const MARGIN_TOP = 24;
const MARGIN_BOTTOM = 48;

const snap = (value: number): number => Math.round(value / UNIT) * UNIT;

/** The pages one step away from a page, in either direction. */
export function neighbours(graph: WikiGraph, id: string): Set<string> {
  const near = new Set<string>();
  for (const edge of graph.edges) {
    if (edge.from === id) near.add(edge.to);
    if (edge.to === id) near.add(edge.from);
  }
  return near;
}

/** A page and everything one step from it: the graph a page shows of itself. */
export function around(graph: WikiGraph, id: string): WikiGraph {
  const keep = neighbours(graph, id);
  keep.add(id);
  return { nodes: graph.nodes.filter((node) => keep.has(node.id)), edges: graph.edges.filter((edge) => keep.has(edge.from) && keep.has(edge.to)) };
}

/**
 * A page's title as it fits under its node: whole, or cut after a whole word. Nothing is added to mark the cut,
 * so that what is drawn is still part of the name the link is known by, which someone who steers by voice says
 * to press it. The whole title is shown when the node is chosen.
 */
export function shortTitle(title: string, most = 26): string {
  if (title.length <= most) return title;
  const cut = title.slice(0, most - 1);
  const space = cut.lastIndexOf(" ");
  // A title that is one long word, or nearly, is cut where it stands.
  return space >= most / 2 ? cut.slice(0, space) : cut.trimEnd();
}
