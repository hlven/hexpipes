// Copper conduits: cubic Bezier wires, count pills, and packet pulses.
import { memo } from 'react';
import type { EdgeTrace, PipeGraph, RuntimeParams } from '@hexpipes/engine';
import { NODE_H, NODE_W, conduitPath, inputJack, outputJack } from '../lib/geometry';
import type { Point } from '../lib/geometry';
import type { ErrorMarks, Focus, Lineage } from './analysis';

export type WirePreview = { from: Point; to: Point; snapped: boolean };

type Props = {
  graph: PipeGraph;
  positions: Map<string, Point>;
  edgeTraces: { [edgeId: string]: EdgeTrace };
  /** True when the latest run produced traces (the graph is valid). */
  ran: boolean;
  params: RuntimeParams;
  marks: ErrorMarks;
  selectedEdge: string | null;
  lineage: Lineage | null;
  reducedMotion: boolean;
  wire: WirePreview | null;
  onHover(focus: Focus): void;
  onSelect(edgeId: string): void;
};

/** Packet count grows with the log of the record count: 1 record → 1 pulse, 32+ → 6. */
export function pulseCount(recordCount: number): number {
  if (recordCount <= 0) return 0;
  return Math.min(6, 1 + Math.floor(Math.log2(recordCount)));
}

function pillWidth(text: string): number {
  return Math.max(30, text.length * 7.6 + 16);
}

function displayValue(value: unknown): string {
  const text = typeof value === 'string' ? JSON.stringify(value) : String(value);
  return text.length > 18 ? text.slice(0, 17) + '…' : text;
}

export const SvgConduitLayer = memo(function SvgConduitLayer(props: Props) {
  const { graph, positions, edgeTraces, ran, marks, selectedEdge, lineage, reducedMotion, wire } = props;
  const paramByNode = new Map<string, { name: string; value: unknown }>();
  for (const node of graph.nodes) {
    if (node.kind !== 'param') continue;
    const name = node.config.name;
    const value = Object.prototype.hasOwnProperty.call(props.params, name) ? props.params[name] : node.config.default;
    paramByNode.set(node.id, { name, value });
  }

  // Bounds of everything drawn, so the SVG box covers all wires (pointer hit-testing stays inside the box).
  let minX = 0;
  let minY = 0;
  let maxX = 0;
  let maxY = 0;
  for (const p of positions.values()) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x + NODE_W);
    maxY = Math.max(maxY, p.y + NODE_H);
  }
  if (wire) {
    minX = Math.min(minX, wire.to.x);
    minY = Math.min(minY, wire.to.y);
    maxX = Math.max(maxX, wire.to.x);
    maxY = Math.max(maxY, wire.to.y);
  }
  const pad = 400;
  const box = { x: minX - pad, y: minY - pad, w: maxX - minX + pad * 2, h: maxY - minY + pad * 2 };

  return (
    <svg
      className="conduits"
      style={{ left: box.x, top: box.y, width: box.w, height: box.h }}
      viewBox={box.x + ' ' + box.y + ' ' + box.w + ' ' + box.h}
      aria-hidden="false"
      role="group"
      aria-label="Wires"
    >
      {graph.edges.map((edge) => {
        const a = positions.get(edge.source);
        const b = positions.get(edge.target);
        if (!a || !b) return null;
        const path = conduitPath(outputJack(a), inputJack(b));
        const trace = edgeTraces[edge.id];
        const count = trace?.recordCount ?? 0;
        const param = paramByNode.get(edge.source);
        const errored = marks.edges.has(edge.id);
        const selected = selectedEdge === edge.id;
        const dim = lineage !== null && !lineage.edges.has(edge.id);
        const lit = lineage !== null && lineage.edges.has(edge.id);
        const classes = [
          'conduit',
          param ? 'conduit--param' : count > 0 ? 'conduit--live' : 'conduit--idle',
          errored ? 'is-error' : '',
          selected ? 'is-selected' : '',
          dim ? 'is-dim' : '',
          lit ? 'is-lit' : '',
        ]
          .filter(Boolean)
          .join(' ');
        const label = param ? param.name + ' = ' + displayValue(param.value) : ran ? String(count) : '—';
        const w = pillWidth(label);
        const pulses = !param && ran && !reducedMotion ? pulseCount(count) : 0;
        const duration = Math.min(6, Math.max(1.4, path.length / 110));
        return (
          <g
            key={edge.id}
            className={classes}
            data-edge-id={edge.id}
            onPointerEnter={() => props.onHover({ type: 'edge', id: edge.id })}
            onPointerLeave={() => props.onHover(null)}
            onPointerDown={(e) => {
              e.stopPropagation();
            }}
            onClick={(e) => {
              e.stopPropagation();
              props.onSelect(edge.id);
            }}
          >
            <title>{edge.source + ' → ' + edge.target + (param ? ' (parameter)' : ran ? ': ' + count + ' records' : '')}</title>
            <path className="conduit__hit" d={path.d} />
            <path className="conduit__sheath" d={path.d} />
            <path className="conduit__core" d={path.d} />
            {Array.from({ length: pulses }, (_, i) => (
              <g key={i} className="conduit__pulse">
                <circle r={5.5} className="conduit__pulse-glow" />
                <circle r={2.6} className="conduit__pulse-core" />
                <animateMotion
                  dur={duration.toFixed(2) + 's'}
                  begin={'-' + ((i * duration) / pulses).toFixed(2) + 's'}
                  repeatCount="indefinite"
                  path={path.d}
                  calcMode="linear"
                />
              </g>
            ))}
            <g className="conduit__pill" transform={'translate(' + path.mid.x + ' ' + path.mid.y + ')'}>
              <rect x={-w / 2} y={-11} width={w} height={22} rx={11} />
              <text textAnchor="middle" dy="0.35em">
                {label}
              </text>
            </g>
          </g>
        );
      })}
      {wire ? (
        <path className={'conduit-draft' + (wire.snapped ? ' is-snapped' : '')} d={conduitPath(wire.from, wire.to).d} />
      ) : null}
    </svg>
  );
});
