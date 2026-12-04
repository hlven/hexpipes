// X-Ray: telemetry, config editing, and payloads for the selected node or wire.
// Reads only from the latest ExecutionResult; nothing here re-runs a node.
import { useState } from 'react';
import { AlertTriangle, ArrowRight, History, PlugZap, RotateCcw } from 'lucide-react';
import type { ExecutionResult, Json, PipeGraph, PipeNode, Record, ValidationError } from '@hexpipes/engine';
import { effectiveParams, useStudio, useStudioStore } from '../state/store';
import { useUi } from '../state/ui';
import { fetchGitHubLive, setLiveFetch } from '../state/actions';
import { DEFAULT_PRESET_ID, GITHUB_PRESET_ID, HN_PRESET_ID } from '../presets';
import { KIND_META } from '../lib/nodeKinds';
import { KindIcon } from '../lib/icons';
import { formatMs } from '../canvas/NodeLayer';
import { GitHubLivePanel, HnLiveToggle, NodeConfigEditor } from './NodeConfigEditor';
import type { SourceTools } from './NodeConfigEditor';
import { RecordsView } from './RecordsView';
import { CodeBlock } from './CodeBlock';
import { CLASSIC_YAHOO_FILE_NAME } from '../io/yahoo';
import type { Resurrection } from '../io/yahoo';
import type { RecordsViewMode } from './RecordsView';

function isRecordList(value: unknown): value is Record[] {
  return Array.isArray(value) && value.every((v) => typeof v === 'object' && v !== null && !Array.isArray(v));
}

/** Splits a pipe output into its summary object (if any) and its records. */
export function splitOutput(output: Json | null): { summary: { [key: string]: Json } | null; records: Record[] } {
  if (isRecordList(output)) return { summary: null, records: output };
  if (output && typeof output === 'object' && !Array.isArray(output)) {
    const summary = output.summary;
    const records = output.records;
    return {
      summary: summary && typeof summary === 'object' && !Array.isArray(summary) ? summary : null,
      records: isRecordList(records) ? records : [],
    };
  }
  return { summary: null, records: [] };
}

function inputRecords(graph: PipeGraph, result: ExecutionResult, nodeId: string): Record[] {
  const kinds = new Map(graph.nodes.map((n) => [n.id, n.kind]));
  return graph.edges
    .filter((e) => e.target === nodeId && kinds.get(e.source) !== 'param')
    .map((e) => e.id)
    .sort()
    .flatMap((id) => result.edgeTraces[id]?.records ?? []);
}

function Telemetry(props: { cells: { label: string; value: string; tone?: 'drop' | 'ok' | 'muted' }[] }) {
  return (
    <dl className="telemetry">
      {props.cells.map((c) => (
        <div key={c.label} className={'telemetry__cell' + (c.tone ? ' telemetry__cell--' + c.tone : '')}>
          <dt>{c.label}</dt>
          <dd>{c.value}</dd>
        </div>
      ))}
    </dl>
  );
}

function ErrorList(props: { errors: ValidationError[] }) {
  const store = useStudioStore();
  if (props.errors.length === 0) return null;
  return (
    <section className="errors" aria-label="Validation errors">
      <h3 className="dock-h">
        <AlertTriangle size={14} aria-hidden="true" /> {props.errors.length === 1 ? '1 error' : props.errors.length + ' errors'}
      </h3>
      <ul>
        {props.errors.map((error, i) => {
          const target = error.nodeId
            ? ({ type: 'node', id: error.nodeId } as const)
            : error.edgeId
              ? ({ type: 'edge', id: error.edgeId } as const)
              : error.cyclePath?.[0]
                ? ({ type: 'node', id: error.cyclePath[0] } as const)
                : null;
          return (
            <li key={i}>
              <code className="errors__code">{error.code}</code>
              {target ? (
                <button type="button" className="errors__msg link-btn" onClick={() => store.dispatch({ type: 'select', selection: target })}>
                  {error.message}
                </button>
              ) : (
                <span className="errors__msg">{error.message}</span>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** Source tools for one source node: live feeds, import, and its feed status. */
function useSourceTools(nodeId: string | null): SourceTools {
  const store = useStudioStore();
  const ui = useUi();
  const presetId = useStudio((s) => s.presetId);
  const graphId = useStudio((s) => s.graph.id);
  const live = useStudio((s) => s.liveFetch);
  const feed = useStudio((s) => (nodeId ? s.sourceFeeds[nodeId] : undefined));
  return {
    liveAvailable: presetId === HN_PRESET_ID || graphId === HN_PRESET_ID,
    liveEnabled: live.enabled,
    liveStatus: live.message,
    onToggleLive: (on) => void setLiveFetch(store, on),
    onImport: () => ui.openImport.current('records'),
    githubAvailable: presetId === GITHUB_PRESET_ID || graphId === GITHUB_PRESET_ID,
    feed,
    onFetchGitHub: (repo) => {
      if (nodeId) void fetchGitHubLive(store, nodeId, repo);
    },
    onResetFeed: () => {
      if (nodeId) store.dispatch({ type: 'resetSourceFeed', nodeId });
    },
  };
}

/** Live data controls on the overview, so a live feed is one click from landing. */
function LiveDataShortcut(props: { graph: PipeGraph }) {
  const store = useStudioStore();
  const sourceId = props.graph.nodes.find((n) => n.kind === 'source')?.id ?? null;
  const tools = useSourceTools(sourceId);
  if (!sourceId || (!tools.githubAvailable && !tools.liveAvailable)) return null;
  return (
    <section className="live-shortcut" aria-label="Live data">
      <div className="live-shortcut__head">
        <h3 className="dock-h">Live data</h3>
        <button type="button" className="link-btn live-shortcut__open" onClick={() => store.dispatch({ type: 'select', selection: { type: 'node', id: sourceId } })}>
          Open {sourceId}
        </button>
      </div>
      {tools.githubAvailable && tools.onFetchGitHub && tools.onResetFeed ? (
        <GitHubLivePanel feed={tools.feed} onFetch={tools.onFetchGitHub} onReset={tools.onResetFeed} />
      ) : (
        <HnLiveToggle tools={tools} />
      )}
    </section>
  );
}

function NodeInspector(props: { node: PipeNode; graph: PipeGraph; result: ExecutionResult; errors: ValidationError[] }) {
  const { node, graph, result } = props;
  const store = useStudioStore();
  const params = useStudio((s) => s.params);
  const sourceTools = useSourceTools(node.kind === 'source' ? node.id : null);
  const [stream, setStream] = useState<'out' | 'in'>('out');
  const [mode, setMode] = useState<RecordsViewMode>('table');
  const trace = result.nodeTraces[node.id];
  const meta = KIND_META[node.kind];
  const nodeErrors = props.errors.filter((e) => e.nodeId === node.id);

  const cells: { label: string; value: string; tone?: 'drop' | 'ok' | 'muted' }[] = trace
    ? [
        { label: 'In', value: String(trace.inCount) },
        { label: 'Out', value: String(trace.outCount), tone: 'ok' },
        { label: 'Dropped', value: String(trace.droppedCount), tone: trace.droppedCount > 0 ? 'drop' : 'muted' },
        { label: 'Time', value: formatMs(trace.durationMs) },
      ]
    : [
        { label: 'In', value: '—', tone: 'muted' },
        { label: 'Out', value: '—', tone: 'muted' },
        { label: 'Dropped', value: '—', tone: 'muted' },
        { label: 'Time', value: 'not run', tone: 'muted' },
      ];

  const showStreams = node.kind !== 'param' && node.kind !== 'source';
  const records = stream === 'in' && showStreams ? inputRecords(graph, result, node.id) : trace?.records ?? [];
  const value = node.kind === 'param' ? effectiveParams(graph, params)[node.config.name] : undefined;

  return (
    <>
      <header className="inspect-head">
        <span className={'inspect-head__icon inspect-head__icon--' + node.kind}>
          <KindIcon kind={node.kind} size={16} />
        </span>
        <div>
          <div className="inspect-head__title">{node.id}</div>
          <div className="inspect-head__sub">{meta.label} · {meta.hint}</div>
        </div>
      </header>
      <Telemetry cells={cells} />
      {node.kind === 'param' ? (
        <p className="form-hint">
          Resolved value <code>{JSON.stringify(value)}</code>. Downstream configs read it as <code>{'{{' + node.config.name + '}}'}</code>.
        </p>
      ) : null}
      {nodeErrors.length ? <ErrorList errors={nodeErrors} /> : null}
      <section aria-label="Configuration">
        <h3 className="dock-h">Configuration</h3>
        <NodeConfigEditor
          node={node}
          graph={graph}
          edit={(config, historyKey) => store.dispatch({ type: 'editConfig', id: node.id, config, historyKey })}
          sourceTools={sourceTools}
        />
      </section>
      {node.kind !== 'param' ? (
        <section aria-label="Records">
          {showStreams ? (
            <div className="seg seg--wide" role="tablist" aria-label="Stream">
              <button type="button" role="tab" aria-selected={stream === 'out'} className={'seg__btn' + (stream === 'out' ? ' is-active' : '')} onClick={() => setStream('out')}>
                Output
              </button>
              <button type="button" role="tab" aria-selected={stream === 'in'} className={'seg__btn' + (stream === 'in' ? ' is-active' : '')} onClick={() => setStream('in')}>
                Input
              </button>
            </div>
          ) : null}
          <RecordsView records={records} label={stream === 'in' && showStreams ? 'Input records' : 'Output records'} mode={mode} onModeChange={setMode} />
        </section>
      ) : null}
    </>
  );
}

function EdgeInspector(props: { edgeId: string; graph: PipeGraph; result: ExecutionResult }) {
  const store = useStudioStore();
  const params = useStudio((s) => s.params);
  const edge = props.graph.edges.find((e) => e.id === props.edgeId);
  if (!edge) return null;
  const trace = props.result.edgeTraces[edge.id];
  const source = props.graph.nodes.find((n) => n.id === edge.source);
  const isParam = source?.kind === 'param';
  const sel = (id: string) => store.dispatch({ type: 'select', selection: { type: 'node', id } });
  return (
    <>
      <header className="inspect-head">
        <div>
          <div className="inspect-head__title inspect-head__route">
            <button type="button" className="link-btn" onClick={() => sel(edge.source)}>{edge.source}</button>
            <ArrowRight size={14} aria-hidden="true" />
            <button type="button" className="link-btn" onClick={() => sel(edge.target)}>{edge.target}</button>
          </div>
          <div className="inspect-head__sub">Wire {edge.id}</div>
        </div>
      </header>
      {isParam && source.kind === 'param' ? (
        <>
          <Telemetry cells={[{ label: 'Carries', value: '{{' + source.config.name + '}}' }, { label: 'Value', value: JSON.stringify(effectiveParams(props.graph, params)[source.config.name]), tone: 'ok' }]} />
          <p className="form-hint">Parameter wires carry a value, not records.</p>
        </>
      ) : (
        <>
          <Telemetry cells={[{ label: 'Records', value: trace ? String(trace.recordCount) : '—', tone: trace ? 'ok' : 'muted' }]} />
          <RecordsView records={trace?.records ?? []} label="Records on this wire" />
        </>
      )}
    </>
  );
}

/** Migration report for a resurrected Yahoo! Pipes export, beside the live patchbay. */
function ResurrectionCard(props: { resurrection: Resurrection; graph: PipeGraph }) {
  const ui = useUi();
  const { report, legacyJson, fileName } = props.resurrection;
  const mapped = Object.keys(report.nodeIdMap).length;
  const classic = fileName === CLASSIC_YAHOO_FILE_NAME;
  return (
    <section className="resurrection" aria-label="Yahoo! Pipes resurrection" data-testid="resurrection-card">
      <div className="resurrection__head">
        <span className="badge badge--ok">
          <span className="badge__dot" aria-hidden="true" />
          {classic ? '2008-format Yahoo! Pipe reconstruction' : 'Resurrected from Yahoo! Pipes'}
        </span>
        <span className="resurrection__file" title={fileName}>{fileName}</span>
      </div>
      <dl className="kv resurrection__kv">
        <div>
          <dt>Modules</dt>
          <dd>
            {mapped} sw-* → {props.graph.nodes.length} HEXPIPES nodes
          </dd>
        </div>
        <div>
          <dt>Format</dt>
          <dd>{report.format === 'pipe-info' ? 'pipe.info?_out=json' : 'modules + wires'}</dd>
        </div>
        <div>
          <dt>Source URLs</dt>
          <dd>
            {report.sourceUrls.length === 0 ? (
              'none'
            ) : (
              <ul className="resurrection__urls">
                {report.sourceUrls.map((url) => (
                  <li key={url} title={url}>{url}</li>
                ))}
              </ul>
            )}
          </dd>
        </div>
        {report.skippedModules.length ? (
          <div>
            <dt>Skipped</dt>
            <dd>{report.skippedModules.join(', ')}</dd>
          </div>
        ) : null}
      </dl>
      {report.warnings.length ? (
        <ul className="resurrection__warnings" aria-label="Migration warnings">
          {report.warnings.map((w, i) => (
            <li key={i}>
              <AlertTriangle size={13} aria-hidden="true" /> {w}
            </li>
          ))}
        </ul>
      ) : (
        <p className="resurrection__ready">0 warnings · ready for MCP export</p>
      )}
      <details className="resurrection__legacy">
        <summary>Original Yahoo! Pipes JSON (PIPE.working)</summary>
        <CodeBlock source={legacyJson} lang="json" title="PIPE.working" maxHeight={280} copyLabel="Copy JSON" />
      </details>
      <button type="button" className="btn btn--ghost btn--sm btn--mcp resurrection__test" onClick={ui.requestMcpRun}>
        <PlugZap size={13} aria-hidden="true" />
        Test resurrected MCP
      </button>
    </section>
  );
}

function PipeOverview(props: { graph: PipeGraph; result: ExecutionResult }) {
  const { graph, result } = props;
  const store = useStudioStore();
  const ui = useUi();
  const presetId = useStudio((s) => s.presetId);
  const resurrection = useStudio((s) => (s.resurrection?.graphId === graph.id ? s.resurrection : null));
  const { summary, records } = splitOutput(result.output);
  const totalMs = Object.values(result.nodeTraces).reduce((sum, t) => sum + t.durationMs, 0);
  const sources = graph.nodes.filter((n) => n.kind === 'source');
  const inCount = sources.reduce((sum, n) => sum + (result.nodeTraces[n.id]?.outCount ?? 0), 0);
  return (
    <>
      <header className="inspect-head">
        <div className="inspect-head__main">
          <div className="inspect-head__title">{graph.name}</div>
          <div className="inspect-head__sub">{graph.description}</div>
        </div>
        <div className="inspect-head__actions">
          {presetId && !resurrection ? (
            <button
              type="button"
              className="btn btn--ghost btn--sm inspect-head__action"
              aria-label="Resurrect 2008 Yahoo! Pipe"
              title="Import a 2008-format Yahoo! Pipes JSON reconstruction and rebuild it as a HEXPIPES pipe"
              onClick={() => {
                store.dispatch({ type: 'resurrectYahooPipe' });
                ui.show('xray');
              }}
            >
              <History size={13} aria-hidden="true" />
              Resurrect 2008
            </button>
          ) : (
            <button
              type="button"
              className="btn btn--ghost btn--sm"
              title="Reset workspace and saved draft back to the default preset"
              onClick={() => store.dispatch({ type: 'loadPreset', id: presetId ?? DEFAULT_PRESET_ID })}
            >
              <RotateCcw size={13} aria-hidden="true" />
              Reset to preset
            </button>
          )}
        </div>
      </header>
      {resurrection ? <ResurrectionCard resurrection={resurrection} graph={graph} /> : null}
      <Telemetry
        cells={[
          { label: 'Sourced', value: result.order.length ? String(inCount) : '—' },
          { label: 'Output', value: result.order.length ? String(records.length) : '—', tone: 'ok' },
          { label: 'Nodes', value: String(graph.nodes.length) },
          { label: 'Engine', value: result.order.length ? formatMs(totalMs) : 'not run', tone: result.order.length ? undefined : 'muted' },
        ]}
      />
      {summary ? (
        <section aria-label="Output summary">
          <h3 className="dock-h">Summary</h3>
          <dl className="kv">
            {Object.entries(summary).map(([k, v]) => (
              <div key={k}>
                <dt>{k}</dt>
                <dd>{typeof v === 'string' ? v : JSON.stringify(v)}</dd>
              </div>
            ))}
          </dl>
        </section>
      ) : null}
      <LiveDataShortcut graph={graph} />
      <RecordsView records={records} label="Pipe output" />
      <p className="form-hint">Select a node or wire on the canvas to inspect what flows through it.</p>
    </>
  );
}

export function XRayTab() {
  const graph = useStudio((s) => s.graph);
  const result = useStudio((s) => s.lastResult);
  const selection = useStudio((s) => s.selection);
  const errors = useStudio((s) => s.validationErrors);
  const node = selection?.type === 'node' ? graph.nodes.find((n) => n.id === selection.id) : undefined;
  return (
    <div className="dock-pane" data-testid="xray-tab">
      {!node ? <ErrorList errors={errors} /> : null}
      {node ? (
        <NodeInspector key={node.id} node={node} graph={graph} result={result} errors={errors} />
      ) : selection?.type === 'edge' ? (
        <EdgeInspector edgeId={selection.id} graph={graph} result={result} />
      ) : (
        <PipeOverview graph={graph} result={result} />
      )}
    </div>
  );
}
