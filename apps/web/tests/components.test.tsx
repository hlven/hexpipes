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

// Test MCP loads the compiled session module from a Blob URL; jsdom loads the same text from a data: URL.
vi.mock('../src/parity/runMcpSession', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/parity/runMcpSession')>();
  const loader = (text: string) => import(/* @vite-ignore */ 'data:text/javascript;base64,' + Buffer.from(text, 'utf8').toString('base64'));
  return {
    ...actual,
    runMcpSession: (graph: Parameters<typeof actual.runMcpSession>[0], args: RuntimeParams) => actual.runMcpSession(graph, args, loader),
  };
});

import { App } from '../src/App';
import { createStudioStore } from '../src/state/store';
import { DRAFT_STORAGE_KEY, clearStudioDraft } from '../src/state/persistence';
import { SelectField } from '../src/components/SelectField';

function renderStudio() {
  const store = createStudioStore();
  const utils = render(<App store={store} />);
  return { store, ...utils };
}

beforeEach(() => {
  runner.tamper = false;
  clearStudioDraft();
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
    fireEvent.click(screen.getByRole('tab', { name: /^Params/ }));
    const pane = screen.getByTestId('params-tab');
    const label = within(pane).getByLabelText('label');
    expect(label).toHaveAttribute('role', 'combobox');
    fireEvent.click(label);
    fireEvent.click(screen.getByRole('option', { name: 'security' }));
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
    fireEvent.click(screen.getByRole('tab', { name: 'Export' }));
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

describe('form controls', () => {
  it('SelectField renders one native select with a single decorative chevron', () => {
    const { container } = render(
      <SelectField aria-label="Operator" defaultValue="b">
        <option value="a">equals</option>
        <option value="b">not contains</option>
      </SelectField>,
    );
    const select = screen.getByRole('combobox', { name: 'Operator' });
    expect(select.tagName).toBe('BUTTON');
    expect(select).toHaveAttribute('data-value', 'b');
    expect(select).toHaveTextContent('not contains');
    const wrap = container.querySelector('.select-wrap') as HTMLElement;
    expect(wrap.querySelectorAll('svg')).toHaveLength(1);
    expect(wrap.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
    fireEvent.click(select);
    expect(screen.getByRole('listbox', { name: 'Operator' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('option', { name: 'equals' }));
    expect(select).toHaveAttribute('data-value', 'a');
  });

  it('portals the top-strip quick param select menu to document.body and picks options cleanly', () => {
    const { store, container } = renderStudio();
    const banner = container.querySelector('header.strip') as HTMLElement;
    const stripSelect = within(banner).getByRole('combobox', { name: 'label' });
    expect(stripSelect).toHaveTextContent('bug');
    fireEvent.click(stripSelect);
    const listbox = screen.getByRole('listbox', { name: 'label' });
    expect(listbox.parentElement).toBe(document.body);
    expect(banner.contains(listbox)).toBe(false);
    fireEvent.click(within(listbox).getByRole('option', { name: 'security' }));
    expect(store.getState().params).toEqual({ label: 'security' });
    expect(screen.queryByRole('listbox', { name: 'label' })).toBeNull();
    expect(stripSelect).toHaveTextContent('security');
  });

  it('renders filter predicates as two-line cards with full field and value inputs', () => {
    const { container } = renderStudio();
    fireEvent.pointerDown(container.querySelector('[data-node-id="open-labeled"]') as HTMLElement, { button: 0, pointerId: 3 });
    fireEvent.pointerUp(window, { pointerId: 3 });
    const pane = screen.getByTestId('xray-tab');
    const cards = within(pane).getAllByTestId('pred-card');
    expect(cards).toHaveLength(4);
    const first = cards[0] as HTMLElement;
    expect(within(first).getByRole('textbox', { name: 'Predicate 1 field' })).toHaveValue('labels');
    expect(within(first).getByRole('combobox', { name: 'Predicate 1 operator' })).toHaveAttribute('data-value', 'contains');
    expect(within(first).getByRole('textbox', { name: 'Predicate 1 value' })).toHaveValue('{{label}}');
    const last = cards[3] as HTMLElement;
    expect(within(last).getByText(/Checks field presence/)).toBeInTheDocument();
    expect(within(last).queryByRole('textbox', { name: /value/ })).toBeNull();
  });
});

describe('Test MCP', () => {
  it('runs a live handshake from the strip and shows the payload reduction and protocol trace', async () => {
    renderStudio();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Test MCP' }));
      await new Promise((r) => setTimeout(r, 50));
    });
    const pane = screen.getByTestId('mcp-tab');
    expect(screen.getByRole('tab', { name: 'Test MCP' })).toHaveAttribute('aria-selected', 'true');
    expect(within(pane).getByTestId('savings-badge')).toHaveTextContent(/^−\d+% payload$/);
    expect(within(pane).getByText('Raw source')).toBeInTheDocument();
    expect(within(pane).getByText('Parity verified')).toBeInTheDocument();
    for (const method of ['initialize', 'notifications/initialized', 'tools/list', 'tools/call']) {
      expect(within(pane).getByTestId('mcp-step-' + method)).toHaveClass('is-ok');
    }
    const call = within(pane).getByTestId('mcp-step-tools/call');
    expect(within(call).getByRole('button', { expanded: true })).toBeInTheDocument();
    expect(call.textContent).toContain('"jsonrpc": "2.0"');
    expect(within(pane).getByTestId('mcp-step-initialize').querySelector('.mcp-step__wire')).toBeNull();
  });
});

describe('Yahoo! Pipes resurrection', () => {
  it('resurrects the 2008 pipe from the tray, shows the migration card, and passes Test MCP', async () => {
    const { store } = renderStudio();
    const tray = screen.getByRole('complementary', { name: 'Module tray' });
    fireEvent.click(within(tray).getByRole('button', { name: 'Resurrect 2008 Yahoo! Pipe' }));
    const state = store.getState();
    expect(state.graph.id).toBe('TechFeedAggregator2008');
    expect(state.validationErrors).toEqual([]);
    expect(state.selection).toBeNull();

    const xray = screen.getByTestId('xray-tab');
    const card = within(xray).getByTestId('resurrection-card');
    expect(within(card).getByText('2008-format Yahoo! Pipe reconstruction')).toBeInTheDocument();
    expect(within(card).getByText('8 sw-* → 7 HEXPIPES nodes')).toBeInTheDocument();
    expect(within(card).getByText('http://news.ycombinator.com/rss')).toBeInTheDocument();
    expect(within(card).getByText('0 warnings · ready for MCP export')).toBeInTheDocument();
    expect(within(card).getByText('Original Yahoo! Pipes JSON (PIPE.working)')).toBeInTheDocument();
    const legacy = card.querySelector('.resurrection__legacy pre')?.textContent ?? '';
    expect(legacy).toContain('"modules"');
    expect(legacy).toContain('"wires"');
    expect(legacy).toContain('"RULE_1_value"');
    // The header shortcut hides while the resurrected pipe is shown.
    expect(within(xray).queryByRole('button', { name: 'Resurrect 2008 Yahoo! Pipe' })).toBeNull();

    await act(async () => {
      fireEvent.click(within(card).getByRole('button', { name: 'Test resurrected MCP' }));
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(screen.getByRole('tab', { name: 'Test MCP' })).toHaveAttribute('aria-selected', 'true');
    const pane = screen.getByTestId('mcp-tab');
    for (const method of ['initialize', 'notifications/initialized', 'tools/list', 'tools/call']) {
      expect(within(pane).getByTestId('mcp-step-' + method)).toHaveClass('is-ok');
    }
    expect(within(pane).getByText('Parity verified')).toBeInTheDocument();
  });

  it('offers the shortcut on a preset overview and clears the card when a preset loads', () => {
    renderStudio();
    const xray = () => screen.getByTestId('xray-tab');
    fireEvent.click(within(xray()).getByRole('button', { name: 'Resurrect 2008 Yahoo! Pipe' }));
    expect(within(xray()).getByTestId('resurrection-card')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'HN signal' }));
    expect(within(xray()).queryByTestId('resurrection-card')).toBeNull();
  });
});

describe('live data', () => {
  it('shows the live GitHub repository panel on the GitHub triage overview only', () => {
    renderStudio();
    const panel = within(screen.getByTestId('xray-tab')).getByTestId('github-live-panel');
    expect(within(panel).getByLabelText('Repository (owner/repo)')).toHaveValue('vitejs/vite');
    expect(within(panel).getByRole('button', { name: 'Fetch live' })).toBeEnabled();
    expect(within(panel).getByRole('button', { name: 'facebook/react' })).toBeInTheDocument();
    expect(within(panel).getByText('Bundled')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'CVE digest' }));
    expect(within(screen.getByTestId('xray-tab')).queryByTestId('github-live-panel')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'HN signal' }));
    expect(within(screen.getByTestId('xray-tab')).getByTestId('hn-live-panel')).toBeInTheDocument();
  });

  it('labels the source card with its provenance', () => {
    const { container } = renderStudio();
    expect(container.querySelector('[data-node-id="issues"] .node__prov')).toHaveTextContent('Bundled');
  });

  it('toggles Live GitHub export mode in Export tab, embeds live refresh, and labels Snapshot parity verified', async () => {
    const { store } = renderStudio();
    fireEvent.click(screen.getByRole('tab', { name: 'Export' }));
    const pane = await screen.findByTestId('export-tab');
    expect(within(pane).getByRole('button', { name: 'Download standalone MCP (.mjs)' })).toBeInTheDocument();
    const livePanel = within(pane).getByTestId('live-export-panel');
    fireEvent.click(within(livePanel).getByRole('radio', { name: 'Live GitHub' }));
    expect(within(livePanel).getByLabelText('Live export GitHub repository')).toHaveValue('vitejs/vite');
    expect(within(pane).getByRole('button', { name: 'Download live MCP (.mjs)' })).toBeEnabled();
    // Invalid limit (e.g. 101) disables downloads so stale settings cannot be exported.
    fireEvent.change(within(livePanel).getByLabelText('Live export issue limit'), { target: { value: '101' } });
    expect(within(pane).getByRole('button', { name: 'Download live MCP (.mjs)' })).toBeDisabled();
    fireEvent.change(within(livePanel).getByLabelText('Live export issue limit'), { target: { value: '30' } });
    expect(within(pane).getByRole('button', { name: 'Download live MCP (.mjs)' })).toBeEnabled();
    const compiled = store.getState().artifact;
    expect(compiled?.ok).toBe(true);
    if (compiled?.ok) {
      expect(compiled.artifact.files.standaloneServer.contents).toContain('liveFetchGithubIssues');
      expect(compiled.artifact.files.standaloneServer.contents).toContain('HEXPIPES_OFFLINE');
    }
    await act(async () => {
      fireEvent.click(within(pane).getByRole('button', { name: 'Verify parity' }));
      await new Promise((r) => setTimeout(r, 10));
    });
    expect(within(pane).getByText(/Snapshot parity verified · /)).toBeInTheDocument();
  });

  it('persists an imported Yahoo! Pipe draft in localStorage across reload and resets cleanly', () => {
    const first = render(<App />);
    const tray = screen.getByRole('complementary', { name: 'Module tray' });
    fireEvent.click(within(tray).getByRole('button', { name: 'Resurrect 2008 Yahoo! Pipe' }));
    expect(window.localStorage.getItem(DRAFT_STORAGE_KEY)).toContain('TechFeedAggregator2008');
    first.unmount();

    const reloaded = render(<App />);
    const xray = screen.getByTestId('xray-tab');
    expect(within(xray).getByTestId('resurrection-card')).toBeInTheDocument();
    fireEvent.click(within(xray).getByRole('button', { name: 'Reset to preset' }));
    expect(within(screen.getByTestId('xray-tab')).queryByTestId('resurrection-card')).toBeNull();
    expect(window.localStorage.getItem(DRAFT_STORAGE_KEY)).toContain('github-issue-triage');
    reloaded.unmount();
  });
});
