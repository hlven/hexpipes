import { describe, expect, it } from 'vitest';
import { NODE_KINDS, executePipe, serializePipe } from '@hexpipes/engine';
import type { PipeGraph } from '@hexpipes/engine';
import { createInitialState, createStudioStore, effectiveParams, liveParams, studioReducer } from '../src/state/store';
import type { StudioState } from '../src/state/store';
import { setLiveFetch } from '../src/state/actions';
import { DEFAULT_PRESET_ID, PRESETS } from '../src/presets';

function edgeKeys(graph: PipeGraph): string[] {
  return graph.edges.map((e) => e.id + ':' + e.source + '>' + e.target).sort();
}

function outputRecords(state: StudioState): unknown[] {
  const out = state.lastResult.output as { records?: unknown[] } | unknown[] | null;
  if (Array.isArray(out)) return out;
  return out?.records ?? [];
}

describe('presets', () => {
  it('bundles the four presets in fixed order with GitHub Issue Triage first', () => {
    expect(PRESETS.map((p) => p.id)).toEqual(['github-issue-triage', 'cve-advisory-digest', 'hn-signal-alchemist', 'incident-log-autopsy']);
    expect(DEFAULT_PRESET_ID).toBe('github-issue-triage');
    for (const preset of PRESETS) {
      expect(preset.graph.nodes.some((n) => n.kind === 'param')).toBe(true);
      expect(executePipe(preset.graph).errors).toEqual([]);
    }
  });
});

describe('initial state', () => {
  it('opens GitHub Issue Triage already executed, with a trace on every edge', () => {
    const state = createInitialState();
    expect(state.presetId).toBe('github-issue-triage');
    expect(state.validationErrors).toEqual([]);
    expect(state.lastResult.order.length).toBe(state.graph.nodes.length);
    for (const edge of state.graph.edges) expect(state.lastResult.edgeTraces[edge.id]).toBeDefined();
    expect(state.lastResult.output).toEqual(executePipe(state.graph).output);
  });
});

describe('connect and the cycle guard', () => {
  it('rejects a cycle-forming connection with the exact validator message and adds no edge', () => {
    const before = createInitialState();
    const after = studioReducer(before, { type: 'connect', source: 'rank', target: 'open-labeled' });
    expect(after.notice?.tone).toBe('error');
    expect(after.notice?.message).toBe('Cycle detected: latest-sync -> triage-card -> rank -> open-labeled -> latest-sync');
    expect(after.rejectedCycle).toEqual(['latest-sync', 'triage-card', 'rank', 'open-labeled', 'latest-sync']);
    expect(edgeKeys(after.graph)).toEqual(edgeKeys(before.graph));
    expect(after.past).toHaveLength(0);
    expect(after.runRevision).toBe(before.runRevision);
  });

  it('rejects a self-loop', () => {
    const after = studioReducer(createInitialState(), { type: 'connect', source: 'rank', target: 'rank' });
    expect(after.notice?.message).toBe('Cycle detected: rank -> rank');
  });

  it('adds a valid edge, replacing the cable in an occupied single-input jack, and re-executes', () => {
    let state = createInitialState();
    state = studioReducer(state, { type: 'connect', source: 'open-labeled', target: 'triage-card' });
    expect(state.graph.edges.some((e) => e.source === 'open-labeled' && e.target === 'triage-card')).toBe(true);
    expect(state.graph.edges.some((e) => e.source === 'latest-sync' && e.target === 'triage-card')).toBe(false);
    expect(state.runRevision).toBe(2);
    expect(state.notice?.tone).toBe('success');
    // latest-sync now feeds nothing but the pipe still runs.
    expect(state.validationErrors).toEqual([]);
  });

  it('refuses to wire into a node without an input port', () => {
    const state = studioReducer(createInitialState(), { type: 'connect', source: 'rank', target: 'issues' });
    expect(state.notice?.message).toBe('issues has no input port.');
  });
});

describe('editing', () => {
  it('deleteSelection removes a node and every attached edge, then re-executes', () => {
    let state = createInitialState();
    state = studioReducer(state, { type: 'select', selection: { type: 'node', id: 'latest-sync' } });
    state = studioReducer(state, { type: 'deleteSelection' });
    expect(state.graph.nodes.some((n) => n.id === 'latest-sync')).toBe(false);
    expect(state.graph.edges.some((e) => e.source === 'latest-sync' || e.target === 'latest-sync')).toBe(false);
    expect(state.selection).toBeNull();
    expect(state.runRevision).toBe(2);
    expect(state.validationErrors.map((e) => e.code)).toContain('INPUT_ARITY');
  });

  it('deleteSelection removes a selected edge', () => {
    let state = createInitialState();
    state = studioReducer(state, { type: 'select', selection: { type: 'edge', id: 'e7-sort-output' } });
    state = studioReducer(state, { type: 'deleteSelection' });
    expect(state.graph.edges.some((e) => e.id === 'e7-sort-output')).toBe(false);
    expect(state.lastResult.output).toBeNull();
  });

  it('setParam re-executes with the new argument', () => {
    const before = createInitialState();
    const after = studioReducer(before, { type: 'setParam', name: 'label', value: 'docs' });
    expect(after.runRevision).toBe(before.runRevision + 1);
    expect(after.lastResult.output).toEqual(executePipe(after.graph, { label: 'docs' }).output);
    expect(after.lastResult.output).not.toEqual(before.lastResult.output);
    expect(effectiveParams(after.graph, after.params)).toEqual({ label: 'docs', minPriority: 3 });
  });

  it('surfaces PARAM_TYPE_MISMATCH for a wrongly typed argument', () => {
    const state = studioReducer(createInitialState(), { type: 'setParam', name: 'minPriority', value: 'high' });
    expect(state.validationErrors[0]?.code).toBe('PARAM_TYPE_MISMATCH');
    expect(state.lastResult.output).toBeNull();
  });

  it('editConfig re-executes the graph', () => {
    const before = createInitialState();
    const rank = before.graph.nodes.find((n) => n.id === 'rank');
    if (!rank || rank.kind !== 'sort') throw new Error('rank missing');
    const after = studioReducer(before, { type: 'editConfig', id: 'rank', config: { ...rank.config, limit: 2 } });
    expect(outputRecords(after)).toHaveLength(2);
    expect(after.past).toHaveLength(1);
  });

  it('coalesces keystroke edits that share a history key', () => {
    let state = createInitialState();
    const rank = state.graph.nodes.find((n) => n.id === 'rank');
    if (!rank || rank.kind !== 'sort') throw new Error('rank missing');
    state = studioReducer(state, { type: 'editConfig', id: 'rank', config: { ...rank.config, field: 't' }, historyKey: 'k' });
    state = studioReducer(state, { type: 'editConfig', id: 'rank', config: { ...rank.config, field: 'tr' }, historyKey: 'k' });
    expect(state.past).toHaveLength(1);
  });

  it('moveNode updates the position without re-executing', () => {
    const before = createInitialState();
    const after = studioReducer(before, { type: 'moveNode', id: 'rank', position: { x: 10, y: 20 } });
    expect(after.graph.nodes.find((n) => n.id === 'rank')?.position).toEqual({ x: 10, y: 20 });
    expect(after.runRevision).toBe(before.runRevision);
    expect(after.lastResult).toBe(before.lastResult);
  });

  it('addNode creates unique ids with valid default configs for all nine kinds', () => {
    let state = createInitialState();
    for (const kind of NODE_KINDS) state = studioReducer(state, { type: 'addNode', kind, position: { x: 0, y: 0 } });
    state = studioReducer(state, { type: 'addNode', kind: 'filter', position: { x: 0, y: 0 } });
    const ids = state.graph.nodes.map((n) => n.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toContain('filter-1');
    expect(ids).toContain('filter-2');
    expect(state.validationErrors.filter((e) => e.code === 'INVALID_CONFIG' || e.code === 'DUPLICATE_PARAM_NAME')).toEqual([]);
    expect(state.selection).toEqual({ type: 'node', id: 'filter-2' });
  });
});

describe('presets, import, history', () => {
  it('loadPreset replaces the graph, resets params, and requests a fit', () => {
    let state = createInitialState();
    state = studioReducer(state, { type: 'setParam', name: 'label', value: 'docs' });
    state = studioReducer(state, { type: 'loadPreset', id: 'incident-log-autopsy' });
    expect(state.graph.id).toBe('incident-log-autopsy');
    expect(state.presetId).toBe('incident-log-autopsy');
    expect(state.params).toEqual({});
    expect(state.fitRequest).toBe(2);
    expect(state.validationErrors).toEqual([]);
  });

  it('importJson replaces the target source records and leaves them alone on error', () => {
    let state = createInitialState();
    state = studioReducer(state, { type: 'importJson', text: '{"items":[{"number":1,"labels":["bug"],"priority":5,"state":"open"}]}', fileName: 'x.json' });
    const issues = state.graph.nodes.find((n) => n.id === 'issues');
    expect(issues?.kind === 'source' && issues.config.records).toHaveLength(1);
    const errored = studioReducer(state, { type: 'importJson', text: 'nope', fileName: 'broken.json' });
    expect(errored.notice?.message).toMatch(/^broken\.json is not valid JSON/);
    expect(errored.graph).toBe(state.graph);
  });

  it('importPipe loads a serialized pipe and reports serializer errors', () => {
    const cve = PRESETS[1]?.graph as PipeGraph;
    let state = studioReducer(createInitialState(), { type: 'importPipe', text: serializePipe(cve), fileName: 'cve.hexpipe.json' });
    expect(state.graph.id).toBe('cve-advisory-digest');
    state = studioReducer(state, { type: 'importPipe', text: '{"version":2}', fileName: 'v2.hexpipe.json' });
    expect(state.notice?.tone).toBe('error');
    expect(state.notice?.message).toMatch(/^v2\.hexpipe\.json: /);
    expect(state.graph.id).toBe('cve-advisory-digest');
  });

  it('undo and redo walk the history stack', () => {
    let state = createInitialState();
    const original = state.graph;
    state = studioReducer(state, { type: 'select', selection: { type: 'node', id: 'rank' } });
    state = studioReducer(state, { type: 'deleteSelection' });
    state = studioReducer(state, { type: 'loadPreset', id: 'hn-signal-alchemist' });
    state = studioReducer(state, { type: 'undo' });
    expect(state.graph.nodes.some((n) => n.id === 'rank')).toBe(false);
    state = studioReducer(state, { type: 'undo' });
    expect(state.graph).toBe(original);
    expect(state.lastResult.output).toEqual(executePipe(original).output);
    state = studioReducer(state, { type: 'redo' });
    state = studioReducer(state, { type: 'redo' });
    expect(state.graph.id).toBe('hn-signal-alchemist');
    expect(studioReducer(state, { type: 'redo' })).toBe(state);
  });

  it('marks a verified parity stale after a graph change', () => {
    let state = createInitialState();
    state = studioReducer(state, { type: 'setParity', parity: { status: 'verified', outputHash: 'abc' } });
    state = studioReducer(state, { type: 'setParam', name: 'minPriority', value: 4 });
    expect(state.parity).toEqual({ status: 'stale' });
    expect(state.artifact).toBeNull();
  });

  it('only passes params that exist in the graph to the engine', () => {
    const graph = createInitialState().graph;
    expect(liveParams(graph, { label: 'docs', gone: 1 })).toEqual({ label: 'docs' });
  });
});

describe('live fetch', () => {
  it('stores fetched hits as the source records and restores the samples when turned off', async () => {
    const store = createStudioStore();
    store.dispatch({ type: 'loadPreset', id: 'hn-signal-alchemist' });
    const sample = store.getState().graph.nodes.find((n) => n.id === 'hn-stories');
    const hits = [{ objectID: '1', title: 'Live', url: 'https://x', points: 500, num_comments: 40, author: 'a', created_at: 'now' }];
    await setLiveFetch(store, true, async () => ({ ok: true, records: hits }));
    const live = store.getState().graph.nodes.find((n) => n.id === 'hn-stories');
    expect(live?.kind === 'source' && live.config.records).toEqual(hits);
    expect(store.getState().liveFetch.status).toBe('live');
    await setLiveFetch(store, false);
    expect(store.getState().graph.nodes.find((n) => n.id === 'hn-stories')).toEqual(sample);
  });

  it('keeps the bundled records and switches the toggle off on failure', async () => {
    const store = createStudioStore();
    store.dispatch({ type: 'loadPreset', id: 'hn-signal-alchemist' });
    const graph = store.getState().graph;
    await setLiveFetch(store, true, async () => ({ ok: false, message: 'HN Algolia fetch timed out after 10 s' }));
    expect(store.getState().graph).toBe(graph);
    expect(store.getState().liveFetch.enabled).toBe(false);
    expect(store.getState().notice?.message).toContain('timed out');
  });
});
