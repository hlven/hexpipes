// Node modules: raised instrument cards with brass jacks and a live meter strip.
import { memo } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import type { NodeTrace, PipeGraph, PipeNode, RuntimeParams } from '@hexpipes/engine';
import { KIND_META, summarizeNode } from '../lib/nodeKinds';
import { KindIcon } from '../lib/icons';
import { NODE_H, NODE_W } from '../lib/geometry';
import type { Point } from '../lib/geometry';
import type { ErrorMarks, Focus, Lineage } from './analysis';
import type { SourceFeedMeta } from '../state/store';

type Props = {
  graph: PipeGraph;
  positions: Map<string, Point>;
  nodeTraces: { [nodeId: string]: NodeTrace };
  ran: boolean;
  params: RuntimeParams;
  marks: ErrorMarks;
  selectedNode: string | null;
  lineage: Lineage | null;
  /** Node whose output jack is being wired from. */
  wiringFrom: string | null;
  /** Node whose input jack the draft wire currently snaps to. */
  snapTarget: string | null;
  flashNodes: Set<string>;
  /** Provenance of each source node's records. */
  sourceFeeds?: { [nodeId: string]: SourceFeedMeta };
  onNodePointerDown(event: ReactPointerEvent, nodeId: string): void;
  onOutputPointerDown(event: ReactPointerEvent, nodeId: string): void;
  /** Keyboard path: arm a wire from this output jack. */
  onOutputArm(nodeId: string): void;
  onInputClick(nodeId: string): void;
  onHover(focus: Focus): void;
  onSelect(nodeId: string): void;
  onNudge(nodeId: string, dx: number, dy: number): void;
};

/** Concise timing for meters and badges: `38 µs`, `0.2 ms`, `2.7 ms`, `14 ms`. */
export function formatMs(ms: number): string {
  if (ms <= 0) return '0 ms';
  if (ms < 0.05) return Math.max(1, Math.round(ms * 1000)) + ' µs';
  if (ms < 10) return ms.toFixed(1) + ' ms';
  return ms.toFixed(0) + ' ms';
}

/** Footer provenance for a source card: Bundled, Live, or Cached, with the feed label. */
function Provenance(props: { feed: SourceFeedMeta | undefined }) {
  const feed = props.feed;
  if (feed?.loading) return <span className="node__prov node__prov--busy">Fetching…</span>;
  if (!feed || feed.mode === 'bundled') return <span className="node__prov">Bundled</span>;
  const word = feed.mode === 'live' ? 'Live' : 'Cached';
  return (
    <span className={'node__prov node__prov--' + feed.mode} title={word + ' data from ' + (feed.label ?? 'a live feed')}>
      {word}
      {feed.label ? ' · ' + feed.label : ''}
    </span>
  );
}

/** Thin survival bar: patina share kept, cinnabar share dropped. */
function SurvivalBar(props: { trace: NodeTrace }) {
  const { inCount, droppedCount } = props.trace;
  const kept = Math.max(0, Math.min(1, (inCount - droppedCount) / inCount));
  const pct = Math.round(kept * 100);
  return (
    <span className="node__survival" role="img" aria-label={pct + '% of records kept, ' + (100 - pct) + '% dropped'} title={pct + '% kept · ' + droppedCount + ' dropped'}>
      <span className="node__survival-kept" style={{ transform: 'scaleX(' + kept + ')' }} />
    </span>
  );
}

function Meter(props: { node: PipeNode; trace: NodeTrace | undefined; ran: boolean; paramValue: unknown; feed?: SourceFeedMeta }) {
  const { node, trace, ran } = props;
  if (node.kind === 'param') {
    return (
      <span className="meter__cell">
        <span className="meter__label">value</span>
        <b>{JSON.stringify(props.paramValue)}</b>
      </span>
    );
  }
  if (!ran || !trace) {
    return <span className="meter__cell meter__cell--muted">Not run · fix errors to execute</span>;
  }
  return (
    <>
      {node.kind !== 'source' ? (
        <span className="meter__cell">
          <span className="meter__label">in</span>
          <b>{trace.inCount}</b>
        </span>
      ) : null}
      {node.kind !== 'source' ? <span className="meter__arrow">→</span> : null}
      <span className="meter__cell">
        <span className="meter__label">{node.kind === 'output' ? 'result' : 'out'}</span>
        <b>{trace.outCount}</b>
      </span>
      {trace.droppedCount > 0 ? <span className="meter__drop" title={trace.droppedCount + ' records dropped'}>−{trace.droppedCount}</span> : null}
      {node.kind === 'source' ? <Provenance feed={props.feed} /> : null}
      <span className="meter__ms">{formatMs(trace.durationMs)}</span>
    </>
  );
}

const OPERATOR_KINDS = new Set<PipeNode['kind']>(['filter', 'transform', 'dedupe', 'sort', 'group', 'union']);

export const NodeLayer = memo(function NodeLayer(props: Props) {
  const { graph, positions, nodeTraces, ran, marks, selectedNode, lineage, wiringFrom, snapTarget, flashNodes } = props;
  return (
    <div className="node-layer">
      {graph.nodes.map((node) => {
        const p = positions.get(node.id) as Point;
        const meta = KIND_META[node.kind];
        const trace = nodeTraces[node.id];
        const errored = marks.nodes.has(node.id);
        const selected = selectedNode === node.id;
        const dim = lineage !== null && !lineage.nodes.has(node.id);
        const paramValue =
          node.kind === 'param'
            ? Object.prototype.hasOwnProperty.call(props.params, node.config.name)
              ? props.params[node.config.name]
              : node.config.default
            : undefined;
        const classes = [
          'node',
          'node--' + node.kind,
          selected ? 'is-selected' : '',
          errored ? 'is-error' : '',
          dim ? 'is-dim' : '',
          flashNodes.has(node.id) ? 'is-flash' : '',
          wiringFrom === node.id ? 'is-wiring' : '',
        ]
          .filter(Boolean)
          .join(' ');
        const summary = summarizeNode(node);
        return (
          <div
            key={node.id}
            className={classes}
            style={{ transform: 'translate3d(' + p.x + 'px,' + p.y + 'px,0)', width: NODE_W, height: NODE_H }}
            data-node-id={node.id}
            role="button"
            tabIndex={0}
            aria-pressed={selected}
            aria-label={meta.label + ' node ' + node.id + (trace ? ', ' + trace.outCount + ' records out' : '')}
            onPointerDown={(e) => props.onNodePointerDown(e, node.id)}
            onPointerEnter={() => props.onHover({ type: 'node', id: node.id })}
            onPointerLeave={() => props.onHover(null)}
            onKeyDown={(e) => {
              if (e.target !== e.currentTarget) return;
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                props.onSelect(node.id);
              }
              const step = e.shiftKey ? 40 : 10;
              const nudge: { [key: string]: [number, number] } = {
                ArrowLeft: [-step, 0],
                ArrowRight: [step, 0],
                ArrowUp: [0, -step],
                ArrowDown: [0, step],
              };
              const d = nudge[e.key];
              if (d) {
                e.preventDefault();
                props.onNudge(node.id, d[0], d[1]);
              }
            }}
          >
            <div className="node__head">
              <span className="node__icon">
                <KindIcon kind={node.kind} />
              </span>
              <span className="node__kind">{meta.label}</span>
              <span className="node__id" title={node.id}>
                {node.id}
              </span>
            </div>
            <div className="node__summary" title={summary}>
              {summary}
            </div>
            <span className="node__accent" aria-hidden="true" />
            <div className="node__meter">
              <Meter node={node} trace={trace} ran={ran} paramValue={paramValue} feed={props.sourceFeeds?.[node.id]} />
            </div>
            {OPERATOR_KINDS.has(node.kind) && trace && trace.inCount > 0 && trace.droppedCount > 0 ? <SurvivalBar trace={trace} /> : null}
            {meta.hasInput ? (
              <button
                type="button"
                className={'jack jack--in' + (snapTarget === node.id ? ' is-snap' : '')}
                data-jack="in"
                data-node-id={node.id}
                aria-label={'Connect into ' + node.id}
                title={wiringFrom ? 'Connect port' : 'Input port'}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  props.onInputClick(node.id);
                }}
              />
            ) : null}
            {meta.hasOutput ? (
              <button
                type="button"
                className={'jack jack--out' + (wiringFrom === node.id ? ' is-active' : '')}
                data-jack="out"
                data-node-id={node.id}
                aria-label={'Connect port from ' + node.id}
                title="Drag to an input port, or click then click an input"
                onPointerDown={(e) => {
                  e.stopPropagation();
                  props.onOutputPointerDown(e, node.id);
                }}
                onClick={(e) => e.stopPropagation()}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    e.stopPropagation();
                    props.onOutputArm(node.id);
                  }
                }}
              />
            ) : null}
          </div>
        );
      })}
    </div>
  );
});
