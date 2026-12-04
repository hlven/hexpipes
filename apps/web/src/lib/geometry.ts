// World-space geometry shared by the node layer and the conduit layer.
import type { PipeGraph, PipeNode } from '@hexpipes/engine';

export const NODE_W = 220;
export const NODE_H = 104;
/** Vertical position of both jacks, measured from the node's top edge. */
export const JACK_Y = 52;

export type Point = { x: number; y: number };
export type View = { x: number; y: number; k: number };

export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 2;

export function nodePosition(node: PipeNode, index: number): Point {
  return node.position ?? { x: 80 + (index % 4) * 260, y: 80 + Math.floor(index / 4) * 160 };
}

export function positionsOf(graph: PipeGraph): Map<string, Point> {
  const map = new Map<string, Point>();
  graph.nodes.forEach((node, i) => map.set(node.id, nodePosition(node, i)));
  return map;
}

export function outputJack(p: Point): Point {
  return { x: p.x + NODE_W, y: p.y + JACK_Y };
}

export function inputJack(p: Point): Point {
  return { x: p.x, y: p.y + JACK_Y };
}

export type Bezier = { d: string; mid: Point; length: number };

/**
 * A conduit from an output jack to an input jack.
 *
 * Forward wires are a horizontal-tangent cubic Bezier. A backward wire (the
 * target sits left of the source, as on the return from the top row to the
 * second row) is routed like a patch cable along the bench: out to the right,
 * along a horizontal run beside the target module, and in from the left, so
 * it never cuts diagonally across the modules between them.
 */
export function conduitPath(a: Point, b: Point): Bezier {
  const r = (n: number) => Math.round(n * 10) / 10;
  if (b.x < a.x - 24) {
    const bend = 46;
    const clearance = 32;
    let runY: number;
    if (b.y - a.y >= NODE_H + 40) runY = b.y - JACK_Y - clearance; // target below: run just above it
    else if (a.y - b.y >= NODE_H + 40) runY = b.y + (NODE_H - JACK_Y) + clearance; // target above: run just below it
    else runY = Math.max(a.y, b.y) + (NODE_H - JACK_Y) + clearance + 8; // same band: run underneath both
    const outX = a.x + bend;
    const inX = b.x - bend;
    const d =
      'M' + r(a.x) + ' ' + r(a.y) +
      ' C' + r(outX) + ' ' + r(a.y) + ' ' + r(outX) + ' ' + r(runY) + ' ' + r(a.x) + ' ' + r(runY) +
      ' L' + r(b.x) + ' ' + r(runY) +
      ' C' + r(inX) + ' ' + r(runY) + ' ' + r(inX) + ' ' + r(b.y) + ' ' + r(b.x) + ' ' + r(b.y);
    const bendLength = (y0: number, y1: number) => Math.abs(y1 - y0) + bend * 0.75;
    return {
      d,
      mid: { x: (a.x + b.x) / 2, y: runY },
      length: bendLength(a.y, runY) + (a.x - b.x) + bendLength(runY, b.y),
    };
  }
  const dx = Math.max(56, Math.abs(b.x - a.x) * 0.5);
  const c1 = { x: a.x + dx, y: a.y };
  const c2 = { x: b.x - dx, y: b.y };
  const mid = { x: (a.x + 3 * c1.x + 3 * c2.x + b.x) / 8, y: (a.y + 3 * c1.y + 3 * c2.y + b.y) / 8 };
  // Control-polygon average: a close, cheap length estimate for pulse timing.
  const chord = Math.hypot(b.x - a.x, b.y - a.y);
  const poly = Math.hypot(c1.x - a.x, c1.y - a.y) + Math.hypot(c2.x - c1.x, c2.y - c1.y) + Math.hypot(b.x - c2.x, b.y - c2.y);
  return {
    d: 'M' + r(a.x) + ' ' + r(a.y) + ' C' + r(c1.x) + ' ' + r(c1.y) + ' ' + r(c2.x) + ' ' + r(c2.y) + ' ' + r(b.x) + ' ' + r(b.y),
    mid,
    length: (chord + poly) / 2,
  };
}

export function clampZoom(k: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, k));
}

/**
 * The view that frames every node inside a viewport of `width` × `height`.
 * `maxZoom` caps the zoom for small graphs.
 * With `minZoom`, a graph too wide to fit stays readable: it is shown at
 * `minZoom`, left-aligned so the sources are visible, and centred vertically.
 */
export function fitView(graph: PipeGraph, width: number, height: number, padding = 72, minZoom = MIN_ZOOM, maxZoom = 1.1): View {
  if (graph.nodes.length === 0 || width <= 0 || height <= 0) return { x: 0, y: 0, k: 1 };
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of positionsOf(graph).values()) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x + NODE_W);
    maxY = Math.max(maxY, p.y + NODE_H);
  }
  const w = maxX - minX;
  const h = maxY - minY;
  const fitK = clampZoom(Math.min((width - padding * 2) / w, (height - padding * 2) / h, maxZoom));
  if (fitK < minZoom) {
    const k = clampZoom(minZoom);
    return { x: padding - minX * k, y: (height - h * k) / 2 - minY * k, k };
  }
  const k = fitK;
  return { x: (width - w * k) / 2 - minX * k, y: (height - h * k) / 2 - minY * k, k };
}

export function screenToWorld(view: View, sx: number, sy: number): Point {
  return { x: (sx - view.x) / view.k, y: (sy - view.y) / view.k };
}
