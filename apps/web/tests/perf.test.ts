// Re-execution smoke test for Requirement 16.5. It reports the timing and
// does not fail CI on it: shared runners vary too much for a hard budget.
import { describe, expect, it } from 'vitest';
import type { PipeEdge, PipeGraph, PipeNode, Record } from '@hexpipes/engine';
import { createInitialState, studioReducer } from '../src/state/store';

function presetSizedGraph(): PipeGraph {
  const records: Record[] = Array.from({ length: 1000 }, (_, i) => ({
    id: i,
    team: 'team-' + (i % 12),
    title: 'Record ' + i,
    score: (i * 37) % 101,
    tags: i % 3 === 0 ? ['hot', 'bug'] : ['cold'],
  }));
  const nodes: PipeNode[] = [
    { id: 'n00-source', kind: 'source', config: { records } },
    { id: 'n01-min', kind: 'param', config: { name: 'minScore', type: 'number', default: 10, description: 'Minimum score' } },
  ];
  const edges: PipeEdge[] = [{ id: 'e-min', source: 'n01-min', target: 'n02-filter' }];
  const chain: PipeNode[] = [
    { id: 'n02-filter', kind: 'filter', config: { combinator: 'and', predicates: [{ field: 'score', op: 'gte', value: '{{minScore}}' }] } },
  ];
  for (let i = 0; i < 7; i++) {
    chain.push({ id: 'n1' + i + '-transform', kind: 'transform', config: { operations: [{ op: 'template', target: 'label' + i, template: '{{team}}/{{id}}' }] } });
    chain.push({ id: 'n2' + i + '-filter', kind: 'filter', config: { combinator: 'or', predicates: [{ field: 'tags', op: 'contains', value: 'hot' }, { field: 'score', op: 'gt', value: i }] } });
  }
  chain.push({ id: 'n30-dedupe', kind: 'dedupe', config: { field: 'id', keep: 'first' } });
  chain.push({ id: 'n31-sort', kind: 'sort', config: { field: 'score', direction: 'desc' } });
  chain.push({ id: 'n32-output', kind: 'output', config: { name: 'perf', shape: 'records' } });
  let previous = 'n00-source';
  for (const node of chain) {
    edges.push({ id: 'e-' + node.id, source: previous, target: node.id });
    previous = node.id;
  }
  return { version: 1, id: 'perf', name: 'Perf', description: '20 nodes, 1,000 records', nodes: [...nodes, ...chain], edges };
}

describe('re-execution performance', () => {
  it('re-runs a 20-node, 1,000-record graph after a config edit and reports the time', () => {
    const graph = presetSizedGraph();
    expect(graph.nodes).toHaveLength(20);
    let state = { ...createInitialState(), graph };
    state = studioReducer(state, { type: 'setParam', name: 'minScore', value: 10 });
    expect(state.validationErrors).toEqual([]);

    const sort = state.graph.nodes.find((n) => n.id === 'n31-sort');
    if (!sort || sort.kind !== 'sort') throw new Error('sort node missing');
    const runs: number[] = [];
    for (let i = 0; i < 10; i++) {
      const started = performance.now();
      state = studioReducer(state, { type: 'editConfig', id: 'n31-sort', config: { ...sort.config, direction: i % 2 ? 'asc' : 'desc' } });
      runs.push(performance.now() - started);
    }
    expect(state.validationErrors).toEqual([]);
    expect(Array.isArray(state.lastResult.output)).toBe(true);
    const sorted = runs.slice().sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)] ?? 0;
    console.info('[perf] editConfig re-execution on 20 nodes / 1,000 records: median ' + median.toFixed(2) + ' ms, max ' + Math.max(...runs).toFixed(2) + ' ms (target < 50 ms)');
  });
});
