// Studio state: one reducer, an external store, and the useStudio hook.
// Every graph or param change re-runs executePipe synchronously, so the
// canvas counts and X-Ray telemetry always come from the latest run.
import { createContext, createElement, useContext, useRef, useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';
import { CLASSIC_2008_YAHOO_PIPE_JSON, executePipe, validateGraph } from '@hexpipes/engine';
import type {
  CompileResult,
  ExecutionResult,
  LiveGithubIssuesSource,
  NodeKind,
  ParamValue,
  PipeEdge,
  PipeGraph,
  PipeNode,
  Record,
  RuntimeParams,
  ValidationError,
} from '@hexpipes/engine';
import { DEFAULT_PRESET_ID, clonePresetGraph, findPreset, hnSampleRecords } from '../presets';
import { KIND_META, createNode, uniqueId } from '../lib/nodeKinds';
import { extractRecords, importPipeText, looksLikeYahooPipe } from '../io/importJson';
import type { ImportPipeResult } from '../io/importJson';
import { CLASSIC_YAHOO_FILE_NAME } from '../io/yahoo';
import type { Resurrection } from '../io/yahoo';
import type { Point } from '../lib/geometry';

export type Selection = { type: 'node'; id: string } | { type: 'edge'; id: string } | null;

export type NoticeTone = 'error' | 'info' | 'success';
export type Notice = { id: number; tone: NoticeTone; message: string };

export type ParityState =
  | { status: 'idle' }
  | { status: 'stale' }
  | { status: 'running' }
  | { status: 'verified'; outputHash: string }
  | { status: 'failed'; firstDifferingPath: string }
  | { status: 'unavailable'; message: string };

export type LiveFetchState = {
  enabled: boolean;
  status: 'idle' | 'loading' | 'live' | 'error';
  message: string | null;
  nodeId: string | null;
  /** The bundled records, restored when live fetch is turned off. */
  backup: Record[] | null;
};

/** Where a source node's records came from. Shown on the canvas card and in the source editor. */
export type SourceFeedMeta = {
  mode: 'bundled' | 'live' | 'cached';
  /** `owner/repo` or `HN Algolia`. */
  label?: string;
  loading?: boolean;
  error?: string | null;
  /** Id of the request in flight; late answers with another id are dropped. */
  requestId?: number;
  /** The records the live fetch wrote, so any later replacement drops the live mark. */
  records?: Record[];
  /** Records to restore with Reset to bundled. */
  bundled?: Record[];
  /** Previous output metadata.repository value, restored on Reset to bundled. */
  prevRepository?: string;
  fetchedAt?: number;
};

export type { Resurrection } from '../io/yahoo';

export type Snapshot = { graph: PipeGraph; params: RuntimeParams; presetId: string | null };

export type StudioState = {
  graph: PipeGraph;
  presetId: string | null;
  /** Param values the user changed; absent names fall back to their defaults. */
  params: RuntimeParams;
  lastResult: ExecutionResult;
  validationErrors: ValidationError[];
  /** Wall-clock time of the last full executePipe call, in milliseconds. */
  lastRunMs: number;
  /** Increments on every re-execution. */
  runRevision: number;
  selection: Selection;
  notice: Notice | null;
  /** Node ids of the most recently rejected cycle, for a brief canvas flash. */
  rejectedCycle: string[] | null;
  parity: ParityState;
  artifact: CompileResult | null;
  liveFetch: LiveFetchState;
  /** Feed state per source node id. Nodes without an entry hold their bundled records. */
  sourceFeeds: { [nodeId: string]: SourceFeedMeta };
  /** Increments when the pipe is replaced, so in-flight fetches for the old pipe are cancelled. */
  feedEpoch: number;
  feedSeq: number;
  past: Snapshot[];
  future: Snapshot[];
  historyKey: string | null;
  /** Increments whenever the canvas should frame the whole graph. */
  fitRequest: number;
  noticeSeq: number;
  /** The last Yahoo! Pipes import. X-Ray shows its card while that graph is loaded. */
  resurrection: Resurrection | null;
};

export type StudioAction =
  | { type: 'addNode'; kind: NodeKind; position: Point }
  | { type: 'moveNode'; id: string; position: Point }
  | { type: 'checkpoint'; key?: string }
  | { type: 'connect'; source: string; target: string }
  | { type: 'deleteSelection' }
  | { type: 'editConfig'; id: string; config: unknown; historyKey?: string }
  | { type: 'setParam'; name: string; value: ParamValue; historyKey?: string }
  | { type: 'resetParams' }
  | { type: 'loadPreset'; id: string }
  | { type: 'importJson'; text: string; fileName: string; nodeId?: string }
  | { type: 'importPipe'; text: string; fileName: string }
  | { type: 'resurrectYahooPipe' }
  | { type: 'liveFetchStart'; nodeId: string }
  | { type: 'liveFetchSuccess'; records: Record[] }
  | { type: 'liveFetchFailure'; message: string }
  | { type: 'liveFetchOff' }
  | { type: 'githubFetchStart'; nodeId: string; repo: string; requestId: number }
  | { type: 'githubFetchSuccess'; nodeId: string; requestId: number; repo: string; records: Record[]; cached: boolean; fetchedAt: number }
  | { type: 'githubFetchFailure'; nodeId: string; requestId: number; message: string; silent?: boolean }
  | { type: 'resetSourceFeed'; nodeId: string }
  | { type: 'setSourceLive'; nodeId: string; live: LiveGithubIssuesSource | null }
  | { type: 'setParity'; parity: ParityState }
  | { type: 'setArtifact'; artifact: CompileResult | null }
  | { type: 'select'; selection: Selection }
  | { type: 'undo' }
  | { type: 'redo' }
  | { type: 'notify'; tone: NoticeTone; message: string }
  | { type: 'dismissNotice'; id: number }
  | { type: 'requestFit' };

const HISTORY_LIMIT = 100;

const LIVE_OFF: LiveFetchState = { enabled: false, status: 'idle', message: null, nodeId: null, backup: null };

function now(): number {
  const perf = (globalThis as { performance?: { now(): number } }).performance;
  return perf ? perf.now() : 0;
}

/** Overrides for params that still exist in the graph; those are the MCP `arguments`. */
export function liveParams(graph: PipeGraph, params: RuntimeParams): RuntimeParams {
  const names = new Set<string>();
  for (const node of graph.nodes) if (node.kind === 'param') names.add(node.config.name);
  const out: RuntimeParams = {};
  for (const key of Object.keys(params).sort()) {
    if (names.has(key)) out[key] = params[key] as ParamValue;
  }
  return out;
}

/** Every param's effective value: override or declared default, in name order. */
export function effectiveParams(graph: PipeGraph, params: RuntimeParams): RuntimeParams {
  const out: RuntimeParams = {};
  const paramNodes = graph.nodes.filter((n): n is Extract<PipeNode, { kind: 'param' }> => n.kind === 'param');
  for (const node of paramNodes.slice().sort((a, b) => (a.config.name < b.config.name ? -1 : 1))) {
    const name = node.config.name;
    out[name] = Object.prototype.hasOwnProperty.call(params, name) ? (params[name] as ParamValue) : node.config.default;
  }
  return out;
}

function execute(graph: PipeGraph, params: RuntimeParams) {
  const started = now();
  const lastResult = executePipe(graph, liveParams(graph, params));
  return { lastResult, validationErrors: lastResult.errors, lastRunMs: now() - started };
}

function stalenessOf(parity: ParityState): ParityState {
  return parity.status === 'idle' ? parity : { status: 'stale' };
}

function pruneSelection(selection: Selection, graph: PipeGraph): Selection {
  if (!selection) return null;
  if (selection.type === 'node') return graph.nodes.some((n) => n.id === selection.id) ? selection : null;
  return graph.edges.some((e) => e.id === selection.id) ? selection : null;
}

function notice(state: StudioState, tone: NoticeTone, message: string): Pick<StudioState, 'notice' | 'noticeSeq'> {
  const id = state.noticeSeq + 1;
  return { notice: { id, tone, message }, noticeSeq: id };
}

function snapshot(state: StudioState): Snapshot {
  return { graph: state.graph, params: state.params, presetId: state.presetId };
}

/** Pushes the current state onto the undo stack unless the same coalescing key is still active. */
function pushHistory(state: StudioState, key: string | null = null): Pick<StudioState, 'past' | 'future' | 'historyKey'> {
  if (key !== null && key === state.historyKey) return { past: state.past, future: [], historyKey: key };
  return { past: [...state.past, snapshot(state)].slice(-HISTORY_LIMIT), future: [], historyKey: key };
}

/** Applies a new graph and params, re-executes, and invalidates derived artifacts. */
function commit(state: StudioState, graph: PipeGraph, params: RuntimeParams, extra: Partial<StudioState> = {}): StudioState {
  const next: StudioState = {
    ...state,
    graph,
    params,
    ...execute(graph, params),
    runRevision: state.runRevision + 1,
    artifact: null,
    parity: stalenessOf(state.parity),
    rejectedCycle: null,
    ...extra,
  };
  return { ...next, selection: pruneSelection(next.selection, graph), sourceFeeds: pruneFeeds(next.sourceFeeds, graph) };
}

/** Drops live marks whose node is gone or whose records were replaced since the fetch. */
function pruneFeeds(feeds: StudioState['sourceFeeds'], graph: PipeGraph): StudioState['sourceFeeds'] {
  let changed = false;
  const out: StudioState['sourceFeeds'] = {};
  for (const [id, meta] of Object.entries(feeds)) {
    const records = sourceRecords(graph, id);
    const stale = records === null || (meta.mode !== 'bundled' && meta.records !== undefined && meta.records !== records);
    if (stale && !meta.loading) {
      changed = true;
      continue;
    }
    out[id] = meta;
  }
  return changed ? out : feeds;
}

function replaceNode(graph: PipeGraph, id: string, update: (node: PipeNode) => PipeNode): PipeGraph {
  return { ...graph, nodes: graph.nodes.map((n) => (n.id === id ? update(n) : n)) };
}

function uniqueEdgeId(graph: PipeGraph, source: string, target: string): string {
  const taken = new Set(graph.edges.map((e) => e.id));
  const base = 'e-' + source + '-' + target;
  return taken.has(base) ? uniqueId(base, taken) : base;
}

function setSourceRecords(graph: PipeGraph, nodeId: string, records: Record[]): PipeGraph {
  return replaceNode(graph, nodeId, (n) => (n.kind === 'source' ? { ...n, config: { ...n.config, records } } : n));
}

function sourceRecords(graph: PipeGraph, nodeId: string): Record[] | null {
  const node = graph.nodes.find((n) => n.id === nodeId);
  return node && node.kind === 'source' ? node.config.records : null;
}

/** The source node an import or live fetch should write to. */
export function targetSourceId(state: Pick<StudioState, 'graph' | 'selection'>): string | null {
  const { graph, selection } = state;
  if (selection?.type === 'node') {
    const selected = graph.nodes.find((n) => n.id === selection.id);
    if (selected?.kind === 'source') return selected.id;
  }
  return graph.nodes.find((n) => n.kind === 'source')?.id ?? null;
}

export function createInitialState(presetId: string = DEFAULT_PRESET_ID): StudioState {
  const graph = clonePresetGraph(presetId);
  return {
    graph,
    presetId,
    params: {},
    ...execute(graph, {}),
    runRevision: 1,
    selection: null,
    notice: null,
    rejectedCycle: null,
    parity: { status: 'idle' },
    artifact: null,
    liveFetch: LIVE_OFF,
    sourceFeeds: {},
    feedEpoch: 0,
    feedSeq: 0,
    past: [],
    future: [],
    historyKey: null,
    fitRequest: 1,
    noticeSeq: 0,
    resurrection: null,
  };
}

/** Builds a clean initial state from a previously saved workspace draft. */
export function createStateFromDraft(draft: {
  graph: PipeGraph;
  params: RuntimeParams;
  presetId: string | null;
  resurrection: Resurrection | null;
}): StudioState {
  return {
    ...createInitialState(DEFAULT_PRESET_ID),
    graph: draft.graph,
    presetId: draft.presetId,
    params: draft.params,
    ...execute(draft.graph, draft.params),
    resurrection: draft.resurrection,
  };
}

function plural(n: number, word: string): string {
  return n + ' ' + word + (n === 1 ? '' : 's');
}

/** Replaces the pipe with an imported one (native or resurrected Yahoo!), frames it, and selects nothing. */
function loadImportedPipe(state: StudioState, imported: ImportPipeResult, fileName: string): StudioState {
  if (!imported.ok) return { ...state, ...notice(state, 'error', imported.message) };
  const { graph, errors, yahoo } = imported;
  const resurrection: Resurrection | null = yahoo ? { ...yahoo, fileName, graphId: graph.id } : null;
  let message: string;
  if (yahoo) {
    message = 'Resurrected ' + plural(Object.keys(yahoo.report.nodeIdMap).length, 'Yahoo! Pipes module') + ' into HEXPIPES';
    if (errors.length) message += ' with ' + plural(errors.length, 'validation error') + '. See X-Ray.';
  } else {
    message = errors.length
      ? 'Loaded ' + fileName + ' with ' + plural(errors.length, 'validation error') + '. See X-Ray.'
      : 'Loaded ' + graph.name + ' from ' + fileName;
  }
  return commit({ ...state, ...pushHistory(state), liveFetch: LIVE_OFF, sourceFeeds: {}, feedEpoch: state.feedEpoch + 1 }, graph, {}, {
    presetId: !yahoo && findPreset(graph.id) ? graph.id : null,
    selection: null,
    fitRequest: state.fitRequest + 1,
    resurrection,
    ...notice(state, errors.length ? 'error' : 'success', message),
  });
}

export function studioReducer(state: StudioState, action: StudioAction): StudioState {
  switch (action.type) {
    case 'addNode': {
      const node = createNode(action.kind, state.graph, action.position);
      const graph = { ...state.graph, nodes: [...state.graph.nodes, node] };
      return commit({ ...state, ...pushHistory(state) }, graph, state.params, {
        selection: { type: 'node', id: node.id },
        ...notice(state, 'info', 'Added ' + node.id + (KIND_META[node.kind].hasInput ? '. Connect its input port.' : '.')),
      });
    }

    case 'moveNode': {
      // Positions never change output: no re-execution, no parity invalidation.
      const graph = replaceNode(state.graph, action.id, (n) => ({ ...n, position: { x: action.position.x, y: action.position.y } }));
      return { ...state, graph, artifact: null };
    }

    case 'checkpoint':
      return { ...state, ...pushHistory(state, action.key ?? null) };

    case 'connect': {
      const { source, target } = action;
      const from = state.graph.nodes.find((n) => n.id === source);
      const to = state.graph.nodes.find((n) => n.id === target);
      if (!from || !to) return state;
      if (!KIND_META[from.kind].hasOutput) return { ...state, ...notice(state, 'error', from.id + ' has no output port.') };
      if (!KIND_META[to.kind].hasInput) return { ...state, ...notice(state, 'error', to.id + ' has no input port.') };
      if (state.graph.edges.some((e) => e.source === source && e.target === target)) {
        return { ...state, ...notice(state, 'info', source + ' is already connected to ' + target + '.') };
      }
      // A patch cable into an occupied single-input jack replaces the old cable.
      const kindOf = (id: string) => state.graph.nodes.find((n) => n.id === id)?.kind;
      const replaced =
        from.kind === 'param' || to.kind === 'union'
          ? []
          : state.graph.edges.filter((e) => e.target === target && kindOf(e.source) !== 'param');
      const edge: PipeEdge = { id: uniqueEdgeId(state.graph, source, target), source, target };
      const graph: PipeGraph = {
        ...state.graph,
        edges: [...state.graph.edges.filter((e) => !replaced.includes(e)), edge],
      };
      const cycle = validateGraph(graph).find((e) => e.code === 'CYCLE_DETECTED');
      if (cycle) {
        return { ...state, ...notice(state, 'error', cycle.message), rejectedCycle: cycle.cyclePath ?? [source, target] };
      }
      const message =
        'Connected ' + source + ' → ' + target + (replaced.length ? ' (replaced the wire from ' + replaced.map((e) => e.source).join(', ') + ')' : '');
      return commit({ ...state, ...pushHistory(state) }, graph, state.params, notice(state, 'success', message));
    }

    case 'deleteSelection': {
      const sel = state.selection;
      if (!sel) return state;
      let graph: PipeGraph;
      if (sel.type === 'node') {
        graph = {
          ...state.graph,
          nodes: state.graph.nodes.filter((n) => n.id !== sel.id),
          edges: state.graph.edges.filter((e) => e.source !== sel.id && e.target !== sel.id),
        };
      } else {
        graph = { ...state.graph, edges: state.graph.edges.filter((e) => e.id !== sel.id) };
      }
      if (graph.nodes.length === state.graph.nodes.length && graph.edges.length === state.graph.edges.length) return state;
      return commit({ ...state, ...pushHistory(state) }, graph, state.params, {
        selection: null,
        ...notice(state, 'info', 'Removed ' + sel.id),
      });
    }

    case 'editConfig': {
      const node = state.graph.nodes.find((n) => n.id === action.id);
      if (!node) return state;
      const graph = replaceNode(state.graph, action.id, (n) => ({ ...n, config: action.config } as PipeNode));
      return commit({ ...state, ...pushHistory(state, action.historyKey ?? null) }, graph, state.params);
    }

    case 'setParam': {
      const params = { ...state.params, [action.name]: action.value };
      return commit({ ...state, ...pushHistory(state, action.historyKey ?? 'param:' + action.name) }, state.graph, params);
    }

    case 'resetParams':
      if (Object.keys(state.params).length === 0) return state;
      return commit({ ...state, ...pushHistory(state) }, state.graph, {});

    case 'loadPreset': {
      const preset = findPreset(action.id);
      if (!preset) return state;
      const graph = clonePresetGraph(action.id);
      return commit({ ...state, ...pushHistory(state), liveFetch: LIVE_OFF, sourceFeeds: {}, feedEpoch: state.feedEpoch + 1 }, graph, {}, {
        presetId: preset.id,
        selection: null,
        fitRequest: state.fitRequest + 1,
        notice: null,
        resurrection: null,
      });
    }

    case 'importJson': {
      // A Yahoo! Pipes export is a pipe, not records: resurrect it instead.
      if (looksLikeYahooPipe(action.text)) {
        return loadImportedPipe(state, importPipeText(action.text, action.fileName, { seedRecords: hnSampleRecords() }), action.fileName);
      }
      const nodeId = action.nodeId ?? targetSourceId(state);
      if (!nodeId) return { ...state, ...notice(state, 'error', 'Add a source node before importing ' + action.fileName + '.') };
      const extracted = extractRecords(action.text, action.fileName);
      if (!extracted.ok) return { ...state, ...notice(state, 'error', extracted.message) };
      const graph = setSourceRecords(state.graph, nodeId, extracted.records);
      return commit({ ...state, ...pushHistory(state) }, graph, state.params, {
        selection: { type: 'node', id: nodeId },
        ...notice(state, 'success', 'Loaded ' + extracted.records.length + ' records from ' + extracted.from + ' into ' + nodeId),
      });
    }

    case 'importPipe':
      return loadImportedPipe(state, importPipeText(action.text, action.fileName, { seedRecords: hnSampleRecords() }), action.fileName);

    case 'resurrectYahooPipe':
      return loadImportedPipe(state, importPipeText(CLASSIC_2008_YAHOO_PIPE_JSON, CLASSIC_YAHOO_FILE_NAME, { seedRecords: hnSampleRecords() }), CLASSIC_YAHOO_FILE_NAME);

    case 'liveFetchStart': {
      const backup = state.liveFetch.backup ?? sourceRecords(state.graph, action.nodeId);
      const prev = state.sourceFeeds[action.nodeId];
      return {
        ...state,
        liveFetch: { enabled: true, status: 'loading', message: 'Fetching HN Algolia…', nodeId: action.nodeId, backup },
        sourceFeeds: { ...state.sourceFeeds, [action.nodeId]: { ...(prev ?? { mode: 'bundled' }), label: 'HN Algolia', loading: true, error: null } },
      };
    }

    case 'liveFetchSuccess': {
      const live = state.liveFetch;
      if (!live.enabled || !live.nodeId) return state;
      const graph = setSourceRecords(state.graph, live.nodeId, action.records);
      return commit(state, graph, state.params, {
        liveFetch: { ...live, status: 'live', message: action.records.length + ' live stories from HN Algolia' },
        sourceFeeds: {
          ...state.sourceFeeds,
          [live.nodeId]: { mode: 'live', label: 'HN Algolia', loading: false, error: null, records: action.records, bundled: live.backup ?? undefined },
        },
        ...notice(state, 'success', 'Fetched ' + action.records.length + ' live stories into ' + live.nodeId),
      });
    }

    case 'liveFetchFailure': {
      // Keep the bundled sample records and turn the toggle off.
      return {
        ...state,
        liveFetch: { ...LIVE_OFF, status: 'error', message: action.message },
        sourceFeeds: state.liveFetch.nodeId
          ? { ...state.sourceFeeds, [state.liveFetch.nodeId]: { mode: 'bundled', label: 'HN Algolia', loading: false, error: action.message } }
          : state.sourceFeeds,
        ...notice(state, 'error', action.message + '. Kept the bundled sample records.'),
      };
    }

    case 'liveFetchOff': {
      const live = state.liveFetch;
      if (live.nodeId && live.backup && live.status === 'live') {
        const graph = setSourceRecords(state.graph, live.nodeId, live.backup);
        const sourceFeeds = { ...state.sourceFeeds };
        delete sourceFeeds[live.nodeId];
        return commit(state, graph, state.params, { liveFetch: LIVE_OFF, sourceFeeds, ...notice(state, 'info', 'Restored the bundled sample records') });
      }
      const sourceFeeds = { ...state.sourceFeeds };
      if (live.nodeId) delete sourceFeeds[live.nodeId];
      return { ...state, liveFetch: LIVE_OFF, sourceFeeds };
    }

    case 'githubFetchStart': {
      if (sourceRecords(state.graph, action.nodeId) === null) return state;
      const prev = state.sourceFeeds[action.nodeId] ?? { mode: 'bundled' as const };
      return {
        ...state,
        feedSeq: Math.max(state.feedSeq, action.requestId),
        sourceFeeds: { ...state.sourceFeeds, [action.nodeId]: { ...prev, loading: true, error: null, requestId: action.requestId, label: prev.mode === 'bundled' ? action.repo : prev.label } },
      };
    }

    case 'githubFetchSuccess': {
      const prev = state.sourceFeeds[action.nodeId];
      const current = sourceRecords(state.graph, action.nodeId);
      if (!prev || prev.requestId !== action.requestId || current === null) return state;
      const bundled = prev.mode === 'bundled' ? current : prev.bundled;
      const outputNode = state.graph.nodes.find((n) => n.kind === 'output');
      const currentRepo =
        outputNode?.kind === 'output' && typeof outputNode.config.metadata?.repository === 'string'
          ? outputNode.config.metadata.repository
          : undefined;
      const prevRepository = prev.mode === 'bundled' ? currentRepo : prev.prevRepository;
      let graph = setSourceRecords(state.graph, action.nodeId, action.records);
      if (outputNode?.kind === 'output' && currentRepo !== undefined) {
        graph = replaceNode(graph, outputNode.id, (n) =>
          n.kind === 'output' ? { ...n, config: { ...n.config, metadata: { ...n.config.metadata, repository: action.repo } } } : n,
        );
      }
      const meta: SourceFeedMeta = {
        mode: action.cached ? 'cached' : 'live',
        label: action.repo,
        loading: false,
        error: null,
        records: action.records,
        bundled,
        prevRepository,
        fetchedAt: action.fetchedAt,
      };
      const verb = action.cached ? 'Loaded ' + action.records.length + ' cached issues' : 'Fetched ' + action.records.length + ' live issues';
      return commit(state, graph, state.params, {
        sourceFeeds: { ...state.sourceFeeds, [action.nodeId]: meta },
        ...notice(state, 'success', verb + ' from ' + action.repo + ' into ' + action.nodeId),
      });
    }

    case 'githubFetchFailure': {
      const prev = state.sourceFeeds[action.nodeId];
      if (!prev || prev.requestId !== action.requestId) return state;
      // Records stay as they were: a failed fetch never overwrites data.
      const meta: SourceFeedMeta = { ...prev, loading: false, error: action.silent ? null : action.message };
      return {
        ...state,
        sourceFeeds: { ...state.sourceFeeds, [action.nodeId]: meta },
        ...(action.silent ? {} : notice(state, 'error', action.message)),
      };
    }

    case 'resetSourceFeed': {
      const prev = state.sourceFeeds[action.nodeId];
      if (!prev) return state;
      const sourceFeeds = { ...state.sourceFeeds };
      delete sourceFeeds[action.nodeId];
      const liveFetch = state.liveFetch.nodeId === action.nodeId ? LIVE_OFF : state.liveFetch;
      if (!prev.bundled || prev.mode === 'bundled') return { ...state, sourceFeeds, liveFetch };
      let graph = setSourceRecords(state.graph, action.nodeId, prev.bundled);
      const outputNode = graph.nodes.find((n) => n.kind === 'output');
      if (outputNode?.kind === 'output' && prev.prevRepository !== undefined) {
        graph = replaceNode(graph, outputNode.id, (n) =>
          n.kind === 'output' ? { ...n, config: { ...n.config, metadata: { ...n.config.metadata, repository: prev.prevRepository! } } } : n,
        );
      }
      return commit(state, graph, state.params, { sourceFeeds, liveFetch, ...notice(state, 'info', 'Restored the bundled sample records in ' + action.nodeId) });
    }

    case 'setSourceLive': {
      const target = state.graph.nodes.find((n) => n.id === action.nodeId);
      if (!target || target.kind !== 'source') return state;
      const graph = replaceNode(state.graph, action.nodeId, (n) => {
        if (n.kind !== 'source') return n;
        const nextConfig = { records: n.config.records, ...(action.live ? { live: action.live } : {}) };
        return { ...n, config: nextConfig };
      });
      return commit({ ...state, ...pushHistory(state, 'live:' + action.nodeId) }, graph, state.params);
    }

    case 'setParity':
      return { ...state, parity: action.parity };

    case 'setArtifact':
      return { ...state, artifact: action.artifact };

    case 'select':
      return { ...state, selection: pruneSelection(action.selection, state.graph), historyKey: null };

    case 'undo': {
      const previous = state.past[state.past.length - 1];
      if (!previous) return state;
      const fitRequest = previous.graph.id !== state.graph.id ? state.fitRequest + 1 : state.fitRequest;
      return commit(state, previous.graph, previous.params, {
        presetId: previous.presetId,
        past: state.past.slice(0, -1),
        future: [snapshot(state), ...state.future].slice(0, HISTORY_LIMIT),
        historyKey: null,
        fitRequest,
      });
    }

    case 'redo': {
      const next = state.future[0];
      if (!next) return state;
      const fitRequest = next.graph.id !== state.graph.id ? state.fitRequest + 1 : state.fitRequest;
      return commit(state, next.graph, next.params, {
        presetId: next.presetId,
        past: [...state.past, snapshot(state)].slice(-HISTORY_LIMIT),
        future: state.future.slice(1),
        historyKey: null,
        fitRequest,
      });
    }

    case 'notify':
      return { ...state, ...notice(state, action.tone, action.message) };

    case 'dismissNotice':
      return state.notice?.id === action.id ? { ...state, notice: null } : state;

    case 'requestFit':
      return { ...state, fitRequest: state.fitRequest + 1 };
  }
}

export type StudioStore = {
  getState(): StudioState;
  dispatch(action: StudioAction): void;
  subscribe(listener: () => void): () => void;
};

export function createStudioStore(initial: StudioState = createInitialState()): StudioStore {
  let state = initial;
  const listeners = new Set<() => void>();
  return {
    getState: () => state,
    dispatch(action) {
      const next = studioReducer(state, action);
      if (next === state) return;
      state = next;
      for (const listener of [...listeners]) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

const StudioContext = createContext<StudioStore | null>(null);

export function StudioProvider(props: { store: StudioStore; children: ReactNode }) {
  return createElement(StudioContext.Provider, { value: props.store }, props.children);
}

export function useStudioStore(): StudioStore {
  const store = useContext(StudioContext);
  if (!store) throw new Error('useStudio must be used inside <StudioProvider>');
  return store;
}

/** Subscribes to a slice of Studio state. Re-renders only when the slice changes (Object.is). */
export function useStudio<T>(selector: (state: StudioState) => T): T {
  const store = useStudioStore();
  const selectorRef = useRef(selector);
  selectorRef.current = selector;
  return useSyncExternalStore(
    store.subscribe,
    () => selectorRef.current(store.getState()),
    () => selectorRef.current(store.getState()),
  );
}

export function useDispatch(): StudioStore['dispatch'] {
  return useStudioStore().dispatch;
}
