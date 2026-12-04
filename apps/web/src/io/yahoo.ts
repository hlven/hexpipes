// Yahoo! Pipes resurrection helpers for the Studio: the legacy JSON preview
// and a two-row display layout. Translation itself lives in @hexpipes/engine.
import type { PipeGraph, PipeNode, YahooImportReport } from '@hexpipes/engine';
import { NODE_W } from '../lib/geometry';

/** File name used for the bundled 2008 sample, also shown in the resurrection card. */
export const CLASSIC_YAHOO_FILE_NAME = 'tech-feed-aggregator-2008.pipe.json';

export type Resurrection = {
  report: YahooImportReport;
  /** Pretty-printed `PIPE.working` (or the bare `{ modules, wires }` graph). */
  legacyJson: string;
  fileName: string;
  /** The resurrected graph's id. The card only shows while this graph is loaded. */
  graphId: string;
};

function isObject(value: unknown): value is { [key: string]: unknown } {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The legacy working graph as readable JSON. `PIPE.working` was often a JSON string. */
export function legacyWorkingJson(value: unknown): string {
  let working: unknown = value;
  if (isObject(value) && isObject(value.PIPE)) {
    working = value.PIPE.working;
    if (typeof working === 'string') {
      try {
        working = JSON.parse(working);
      } catch {
        return working as string;
      }
    }
  }
  return JSON.stringify(working, null, 2);
}

const FLOW_TOP_Y = 200;
const FLOW_BOTTOM_Y = 414;
const PARAM_STEP = 130;
/** Gap between modules joined by a record wire. */
const WIRE_GAP = 60;
/** Wider gap where a parameter wire lands, so its `name = value` pill stays clear. */
const PARAM_GAP = 150;
const MAX_ROW = 4;

/**
 * Wraps a single long record row into two rows, like the bundled presets, so
 * the pipe fits a 1440px screen at a readable zoom. Parameters stack in the
 * first column above the flow. Other layouts are returned unchanged.
 * Positions never affect execution output.
 */
export function frameTwoRows(graph: PipeGraph): PipeGraph {
  const flow = graph.nodes.filter((n) => n.kind !== 'param');
  const params = graph.nodes.filter((n) => n.kind === 'param');
  if (flow.length <= MAX_ROW || flow.some((n) => !n.position)) return graph;
  const y0 = flow[0]?.position?.y;
  if (flow.some((n) => n.position?.y !== y0)) return graph;

  const paramIds = new Set(params.map((n) => n.id));
  const fedByParam = new Set(graph.edges.filter((e) => paramIds.has(e.source)).map((e) => e.target));
  const ordered = flow.slice().sort((a, b) => (a.position?.x ?? 0) - (b.position?.x ?? 0));
  const topCount = Math.ceil(ordered.length / 2);
  const placed = new Map<string, { x: number; y: number }>();
  const placeRow = (row: PipeNode[], y: number) => {
    let x = 0;
    row.forEach((node, i) => {
      if (i > 0) x += NODE_W + (fedByParam.has(node.id) ? PARAM_GAP : WIRE_GAP);
      placed.set(node.id, { x, y });
    });
  };
  placeRow(ordered.slice(0, topCount), FLOW_TOP_Y);
  placeRow(ordered.slice(topCount), FLOW_BOTTOM_Y);
  const stacked = params.slice().sort((a, b) => (a.position?.x ?? 0) - (b.position?.x ?? 0));
  // The last param sits just above the flow; earlier ones stack upward.
  stacked.forEach((node, i) => placed.set(node.id, { x: 0, y: FLOW_TOP_Y - PARAM_STEP * (stacked.length - i) }));

  return { ...graph, nodes: graph.nodes.map((n) => ({ ...n, position: placed.get(n.id) ?? n.position })) as PipeNode[] };
}
