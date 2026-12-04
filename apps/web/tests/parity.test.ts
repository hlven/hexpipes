import { describe, expect, it } from 'vitest';
import { executePipe } from '@hexpipes/engine';
import type { Json, PipeGraph, ValidationError } from '@hexpipes/engine';
import { compareRuns } from '../src/parity/runCompiled';
import { computeContextSavings, runMcpSession } from '../src/parity/runMcpSession';
import type { McpModuleLoader } from '../src/parity/runMcpSession';
import { PRESETS, clonePresetGraph } from '../src/presets';
import { NODE_W, conduitPath, fitView } from '../src/lib/geometry';

// jsdom has no Blob module URLs; a data: URL loads the same module text as a real ES module.
const dataUrlLoader: McpModuleLoader = (text) =>
  import(/* @vite-ignore */ 'data:text/javascript;base64,' + Buffer.from(text, 'utf8').toString('base64'));

describe('runMcpSession', () => {
  it('runs the 4-step JSON-RPC session and verifies parity with executePipe', async () => {
    const graph = clonePresetGraph('github-issue-triage');
    const args = { label: 'bug', minPriority: 3 };
    const report = await runMcpSession(graph, args, dataUrlLoader);
    expect(report.steps.map((s) => s.method)).toEqual(['initialize', 'notifications/initialized', 'tools/list', 'tools/call']);
    expect(report.steps.every((s) => s.ok)).toBe(true);

    const [init, notify, list, call] = report.steps;
    expect(init?.request).toMatchObject({ method: 'initialize', params: { protocolVersion: '2025-11-25', clientInfo: { name: 'kiro-cli', version: '3.8.1' } } });
    expect(init?.response).toMatchObject({ jsonrpc: '2.0', id: 1, result: { protocolVersion: '2025-11-25', serverInfo: { name: 'github-issue-triage' } } });
    expect(notify?.response).toBeNull();
    expect(list?.response).toMatchObject({ id: 2, result: { tools: [{ name: report.toolName, inputSchema: { type: 'object' } }] } });
    expect(call?.request).toMatchObject({ id: 3, params: { name: report.toolName, arguments: args } });
    expect(call?.latencyMs).toBeGreaterThanOrEqual(0);

    expect(report.isError).toBe(false);
    expect(report.parity.parity).toBe(true);
    expect(report.output).toEqual(executePipe(graph, args).output);
  });

  it('reports a tool error for an argument the pipe rejects, matching executePipe', async () => {
    const graph = clonePresetGraph('github-issue-triage');
    const report = await runMcpSession(graph, { label: 'not-a-label' }, dataUrlLoader);
    expect(report.isError).toBe(true);
    expect(report.parity.parity).toBe(true);
    expect(report.steps[3]?.ok).toBe(false);
    expect(report.steps[3]?.check).toMatch(/PARAM_ENUM_MISMATCH/);
  });

  it('throws when the graph does not compile', async () => {
    const graph: PipeGraph = { ...clonePresetGraph('github-issue-triage'), edges: [] };
    await expect(runMcpSession(graph, {}, dataUrlLoader)).rejects.toThrow(/INPUT_ARITY|OUTPUT/);
  });
});

describe('computeContextSavings', () => {
  it('counts exact UTF-8 bytes and estimates tokens at 4 bytes each', () => {
    const records = [{ t: 'héllo ✓' }];
    const graph: PipeGraph = {
      version: 1,
      id: 'p',
      name: 'p',
      description: '',
      nodes: [
        { id: 's', kind: 'source', config: { records } },
        { id: 'o', kind: 'output', config: { name: 'o', shape: 'records' } },
      ],
      edges: [{ id: 'e', source: 's', target: 'o' }],
    };
    const sourceText = JSON.stringify(records);
    const sourceBytes = new TextEncoder().encode(sourceText).length;
    // é is 2 bytes, ✓ is 3, so bytes exceed characters by 3.
    expect(sourceBytes).toBe(sourceText.length + 3);
    const output: Json = [{ t: 'x' }];
    const savings = computeContextSavings(graph, output);
    expect(savings.sourceBytes).toBe(sourceBytes);
    expect(savings.outputBytes).toBe(JSON.stringify(output).length);
    expect(savings.reductionPct).toBe(Math.round((1 - savings.outputBytes / sourceBytes) * 100));
    expect(savings.estSourceTokens).toBe(Math.ceil(sourceBytes / 4));
    expect(savings.estOutputTokens).toBe(Math.ceil(savings.outputBytes / 4));
  });

  it('sums every source node and reports a real reduction for the GitHub preset', () => {
    const graph = clonePresetGraph('cve-advisory-digest');
    const sources = graph.nodes.filter((n) => n.kind === 'source');
    expect(sources.length).toBeGreaterThan(1);
    const output = executePipe(graph, {}).output;
    const savings = computeContextSavings(graph, output);
    const expected = sources.reduce((sum, n) => sum + (n.kind === 'source' ? new TextEncoder().encode(JSON.stringify(n.config.records)).length : 0), 0);
    expect(savings.sourceBytes).toBe(expected);
    expect(savings.reductionPct).toBeGreaterThan(0);
  });
});

const mismatch: ValidationError = { code: 'PARAM_TYPE_MISMATCH', message: 'Parameter label expects string' };

describe('compareRuns', () => {
  it('passes identical errors and outputs', () => {
    const report = compareRuns({ output: { records: [] }, errors: [] }, { output: { records: [] }, errors: [] });
    expect(report.parity).toBe(true);
  });

  it('never equates an errored null output with a valid null output', () => {
    const report = compareRuns({ output: null, errors: [] }, { output: null, errors: [mismatch] });
    expect(report).toEqual({ parity: false, firstDifferingPath: '/errors/0' });
  });

  it('reports the first differing error code', () => {
    const report = compareRuns(
      { output: null, errors: [mismatch] },
      { output: null, errors: [{ code: 'PARAM_ENUM_MISMATCH', message: 'x' }] },
    );
    expect(report).toEqual({ parity: false, firstDifferingPath: '/errors/0/code' });
  });

  it('compares outputs once the errors match', () => {
    const report = compareRuns({ output: { a: 1 }, errors: [] }, { output: { a: 2 }, errors: [] });
    expect(report).toEqual({ parity: false, firstDifferingPath: '/a' });
  });
});

describe('preset framing', () => {
  // 1440 x 900 window: 196px tray, 380px dock, 52px strip.
  const canvas = { w: 1440 - 196 - 380, h: 900 - 52 };

  it.each(PRESETS.map((p) => [p.label, p] as const))('%s frames at a readable zoom with every module in view', (_label, preset) => {
    const view = fitView(preset.graph, canvas.w, canvas.h, 44, 0.25, 0.85);
    expect(view.k).toBeGreaterThanOrEqual(0.68);
    expect(view.k).toBeLessThanOrEqual(0.85);
    for (const node of preset.graph.nodes) {
      const p = node.position ?? { x: 0, y: 0 };
      expect(view.x + p.x * view.k).toBeGreaterThanOrEqual(0);
      expect(view.x + (p.x + NODE_W) * view.k).toBeLessThanOrEqual(canvas.w);
    }
  });
});

describe('conduitPath', () => {
  it('routes a backward wire through the gap above the target instead of across modules', () => {
    const path = conduitPath({ x: 870, y: 252 }, { x: 0, y: 466 });
    expect(path.mid).toEqual({ x: 435, y: 382 });
    expect(path.d).toContain(' L0 382');
  });
});
