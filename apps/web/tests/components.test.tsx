import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { executePipe } from '@hexpipes/engine';
import type { CompiledMcpArtifact, Json, RuntimeParams } from '@hexpipes/engine';
import type { ParityRun } from '../src/parity/runCompiled';

// The browser loads the compiled runner from a Blob module URL, which jsdom
// cannot do. The mock stands in for that loader; parity logic stays real.
const runner = vi.hoisted(() => ({
  tamper: false,
}));

vi.mock('../src/parity/runCompiled', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/parity/runCompiled')>();
  const runCompiled = async (artifact: CompiledMcpArtifact, params: RuntimeParams): Promise<ParityRun> => {
    const graph = JSON.parse(artifact.files.pipeJson.contents);
    const result = executePipe(graph, params);
    const output = result.output as { records: Json[] } | null;
    if (!runner.tamper || !output) return { output, errors: result.errors };
    return { output: { ...output, records: [{ tampered: true }, ...output.records.slice(1)] } as Json, errors: result.errors };
  };
  return {
    ...actual,
    runCompiled,
    verifyParity: (artifact: CompiledMcpArtifact, expected: ParityRun, params: RuntimeParams) =>
      actual.verifyParity(artifact, expected, params, runCompiled),
  };
});

import { App } from '../src/App';
import { createStudioStore } from '../src/state/store';

function renderStudio() {
  const store = createStudioStore();
  const utils = render(<App store={store} />);
  return { store, ...utils };
}

beforeEach(() => {
  runner.tamper = false;
});

describe('Studio shell', () => {
  it('opens GitHub Issue Triage with a record count pill on every edge', () => {
    const { store, container } = renderStudio();
    expect(screen.getByRole('button', { name: 'GitHub triage' })).toHaveAttribute('aria-pressed', 'true');
    const state = store.getState();
    const pills = [...container.querySelectorAll('[data-edge-id]')];
    expect(pills).toHaveLength(state.graph.edges.length);
    for (const pill of pills) {
      const id = pill.getAttribute('data-edge-id') as string;
      const edge = state.graph.edges.find((e) => e.id === id);
      const text = pill.querySelector('.conduit__pill text')?.textContent;
      const fromParam = state.graph.nodes.find((n) => n.id === edge?.source)?.kind === 'param';
      if (fromParam) expect(text).toMatch(/ = /);
      else expect(text).toBe(String(state.lastResult.edgeTraces[id]?.recordCount));
    }
    expect(container.querySelectorAll('.node')).toHaveLength(state.graph.nodes.length);
    expect(screen.getByText('HEXPIPES')).toBeInTheDocument();
  });

  it('switches presets from the strip', () => {
    const { store } = renderStudio();
    fireEvent.click(screen.getByRole('button', { name: 'Incident autopsy' }));
    expect(store.getState().graph.id).toBe('incident-log-autopsy');
    expect(screen.getByRole('button', { name: 'Incident autopsy' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('adds a module from the tray by clicking it', () => {
    const { store } = renderStudio();
    const before = store.getState().graph.nodes.length;
    fireEvent.click(screen.getByRole('button', { name: 'Add Dedupe node' }));
    expect(store.getState().graph.nodes).toHaveLength(before + 1);
    expect(store.getState().selection).toEqual({ type: 'node', id: 'dedupe-1' });
  });
});

describe('cycle guard', () => {
  it('shows the validator message when a click-to-connect would form a cycle', () => {
    const { store, container } = renderStudio();
    const out = container.querySelector('[data-node-id="rank"] .jack--out') as HTMLElement;
    fireEvent.keyDown(out, { key: 'Enter' });
    expect(screen.getByText(/Wiring from/)).toHaveTextContent('Wiring from rank');
    const into = container.querySelector('[data-node-id="open-labeled"] .jack--in') as HTMLElement;
    fireEvent.click(into);
    expect(screen.getByRole('alert')).toHaveTextContent('Cycle detected: latest-sync -> triage-card -> rank -> open-labeled -> latest-sync');
    expect(store.getState().graph.edges.some((e) => e.source === 'rank' && e.target === 'open-labeled')).toBe(false);
  });

  it('removes the selection with Delete', () => {
    const { store, container } = renderStudio();
    fireEvent.pointerDown(container.querySelector('[data-node-id="latest-sync"]') as HTMLElement, { button: 0, pointerId: 1 });
    fireEvent.pointerUp(window, { pointerId: 1 });
    fireEvent.keyDown(window, { key: 'Delete' });
    expect(store.getState().graph.nodes.some((n) => n.id === 'latest-sync')).toBe(false);
  });
});

describe('X-Ray', () => {
  it('toggles between Table and JSON views of the pipe output', () => {
    renderStudio();
    const pane = screen.getByTestId('xray-tab');
    expect(within(pane).getByRole('table')).toBeInTheDocument();
    fireEvent.click(within(pane).getByRole('tab', { name: 'JSON' }));
    expect(within(pane).queryByRole('table')).toBeNull();
    expect(pane.querySelector('.code__body')?.textContent).toContain('"headline"');
  });

  it('shows node telemetry and edits a filter predicate inline', () => {
    const { store, container } = renderStudio();
    fireEvent.pointerDown(container.querySelector('[data-node-id="open-labeled"]') as HTMLElement, { button: 0, pointerId: 2 });
    fireEvent.pointerUp(window, { pointerId: 2 });
    const pane = screen.getByTestId('xray-tab');
    const trace = store.getState().lastResult.nodeTraces['open-labeled'];
    expect(within(pane).getByText('Dropped').nextSibling).toHaveTextContent(String(trace?.droppedCount));
    const before = store.getState().runRevision;
    fireEvent.click(within(pane).getByRole('button', { name: 'Remove predicate 2' }));
    expect(store.getState().runRevision).toBe(before + 1);
  });
});

describe('Params & Run', () => {
  it('renders a control per param and shows a type mismatch beside the input', () => {
    const { store } = renderStudio();
    fireEvent.click(screen.getByRole('tab', { name: /Params & Run/ }));
    const pane = screen.getByTestId('params-tab');
    const label = within(pane).getByLabelText('label');
    expect(label.tagName).toBe('SELECT');
    fireEvent.change(label, { target: { value: '4' } });
    expect(store.getState().params).toEqual({ label: 'security' });
    const minPriority = within(pane).getByLabelText('minPriority');
    expect(minPriority.tagName).toBe('INPUT');
    fireEvent.change(minPriority, { target: { value: 'high' } });
    expect(within(pane).getByRole('alert')).toHaveTextContent('PARAM_TYPE_MISMATCH');
    expect(pane.querySelector('.code__body')?.textContent).toContain('"method": "tools/call"');
  });
});

describe('import', () => {
  it('shows an error naming the file when the import is not valid JSON', async () => {
    const { store } = renderStudio();
    const input = screen.getByTestId('import-input') as HTMLInputElement;
    const file = new File(['not json at all'], 'bad.json', { type: 'application/json' });
    const records = store.getState().graph.nodes.find((n) => n.id === 'issues');
    await act(async () => {
      fireEvent.change(input, { target: { files: [file] } });
      await new Promise((r) => setTimeout(r, 10));
    });
    expect(screen.getByRole('alert')).toHaveTextContent(/bad\.json is not valid JSON/);
    expect(store.getState().graph.nodes.find((n) => n.id === 'issues')).toBe(records);
  });
});

describe('parity badge', () => {
  it('shows Parity verified after Run parity', async () => {
    renderStudio();
    fireEvent.click(screen.getByRole('tab', { name: 'Export MCP' }));
    const pane = await screen.findByTestId('export-tab');
    expect(within(pane).getAllByText('github-issue-triage-mcp.mjs').length).toBeGreaterThan(0);
    await act(async () => {
      fireEvent.click(within(pane).getByRole('button', { name: 'Verify parity' }));
      await new Promise((r) => setTimeout(r, 10));
    });
    expect(within(pane).getByText(/Parity verified · /)).toBeInTheDocument();
  });

  it('shows Parity failed with the first differing path', async () => {
    runner.tamper = true;
    renderStudio();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Run parity' }));
      await new Promise((r) => setTimeout(r, 10));
    });
    expect(screen.getByText(/^Parity failed · \/records\/0\//)).toBeInTheDocument();
  });
});
