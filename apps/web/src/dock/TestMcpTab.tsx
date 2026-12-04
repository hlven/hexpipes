// Test MCP: replays the JSON-RPC session kiro-cli would run against the compiled
// server, in this tab, and shows how much payload the pipe keeps out of the model's context.
import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, ChevronRight, LoaderCircle, Play, X } from 'lucide-react';
import type { ParamNode } from '@hexpipes/engine';
import { effectiveParams, useStudio, useStudioStore } from '../state/store';
import { useUi } from '../state/ui';
import { ParamControl } from '../components/ParamControl';
import { computeContextSavings, runMcpSession } from '../parity/runMcpSession';
import type { McpModuleLoader, McpSessionReport, McpStep } from '../parity/runMcpSession';
import { formatMs } from '../canvas/NodeLayer';
import { CodeBlock } from './CodeBlock';

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return bytes + ' B';
  return (bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0) + ' KB';
}

function formatCount(n: number): string {
  return n.toLocaleString('en-US');
}

function SavingsCard(props: { report: McpSessionReport | null; stale: boolean }) {
  const graph = useStudio((s) => s.graph);
  const hasVerifiedOutput = !!props.report && !props.stale && props.report.allPassed && !props.report.isError;
  const savings = computeContextSavings(graph, hasVerifiedOutput ? props.report!.output : null);
  return (
    <section className="savings" aria-label="Payload and context reduction">
      <h3 className="dock-h">Payload reaching the model</h3>
      <div className="savings__flow">
        <div className="savings__side">
          <span className="savings__label">Raw source</span>
          <span className="savings__value">{formatBytes(savings.sourceBytes)}</span>
          <span className="savings__tokens">~{formatCount(savings.estSourceTokens)} est. tokens</span>
        </div>
        <ChevronRight size={16} className="savings__arrow" aria-hidden="true" />
        <div className="savings__side">
          <span className="savings__label">MCP output</span>
          <span className="savings__value">{hasVerifiedOutput ? formatBytes(savings.outputBytes) : '—'}</span>
          <span className="savings__tokens">
            {hasVerifiedOutput ? '~' + formatCount(savings.estOutputTokens) + ' est. tokens' : props.stale ? 'pipe changed, run again' : 'awaiting handshake'}
          </span>
        </div>
        {hasVerifiedOutput && savings.sourceBytes > 0 ? (
          <span className={'badge savings__badge' + (savings.reductionPct > 0 ? ' badge--ok' : '')} data-testid="savings-badge">
            {savings.reductionPct > 0 ? '−' + savings.reductionPct + '% payload' : '+' + Math.abs(savings.reductionPct) + '% payload'}
          </span>
        ) : null}
      </div>
      <p className="savings__caption">UTF-8 payload bytes from the verified tools/call reply. Token counts estimate ~4 bytes per token.</p>
    </section>
  );
}

function StepRow(props: { step: McpStep; index: number; defaultOpen: boolean }) {
  const { step, index } = props;
  const [open, setOpen] = useState(props.defaultOpen);
  const id = 'mcp-step-' + index;
  return (
    <li className={'mcp-step' + (step.ok ? ' is-ok' : ' is-err')} data-testid={'mcp-step-' + step.method}>
      <button type="button" className="mcp-step__head" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        <span className="mcp-step__tick" aria-hidden="true">
          {step.ok ? <Check size={12} strokeWidth={3} /> : <X size={12} strokeWidth={3} />}
        </span>
        <span className="mcp-step__name">
          {index + 1}. {step.method}
        </span>
        <span className="mcp-step__ms">{formatMs(step.latencyMs)}</span>
        <ChevronRight size={14} className="mcp-step__chev" aria-hidden="true" />
      </button>
      <p className="mcp-step__check">
        <span className="sr-only">{step.ok ? 'Passed: ' : 'Failed: '}</span>
        {step.check}
      </p>
      {open ? (
        <div id={id} className="mcp-step__wire">
          <CodeBlock source={JSON.stringify(step.request, null, 2)} lang="json" title="Request" copyLabel="Copy request" maxHeight={180} />
          <CodeBlock
            source={step.response === null ? '// no response (notification)' : JSON.stringify(step.response, null, 2)}
            lang="json"
            title="Response"
            copyLabel="Copy response"
            maxHeight={step.method === 'tools/call' ? 320 : 200}
          />
        </div>
      ) : null}
    </li>
  );
}

type RunState =
  | { status: 'idle' }
  | { status: 'running' }
  | { status: 'done'; report: McpSessionReport; revision: number; ticket: number }
  | { status: 'error'; message: string };

export function TestMcpTab(props: { loader?: McpModuleLoader }) {
  const store = useStudioStore();
  const ui = useUi();
  const graph = useStudio((s) => s.graph);
  const params = useStudio((s) => s.params);
  const revision = useStudio((s) => s.runRevision);
  const [run, setRun] = useState<RunState>({ status: 'idle' });
  const seq = useRef(0);
  const paramNodes = graph.nodes
    .filter((n): n is ParamNode => n.kind === 'param')
    .slice()
    .sort((a, b) => (a.config.name < b.config.name ? -1 : a.config.name > b.config.name ? 1 : 0));
  const values = effectiveParams(graph, params);

  const start = useCallback(() => {
    const state = store.getState();
    const ticket = ++seq.current;
    setRun({ status: 'running' });
    runMcpSession(state.graph, effectiveParams(state.graph, state.params), props.loader)
      .then((report) => {
        if (ticket === seq.current) setRun({ status: 'done', report, revision: state.runRevision, ticket });
      })
      .catch((error: unknown) => {
        if (ticket === seq.current) setRun({ status: 'error', message: error instanceof Error ? error.message : String(error) });
      });
  }, [store, props.loader]);

  // Run once on open, and again whenever the strip's Test MCP button asks for a fresh handshake.
  useEffect(() => {
    start();
  }, [start, ui.mcpRunRequest]);

  const stale = run.status === 'done' && run.revision !== revision;
  const report = run.status === 'done' ? run.report : null;
  const hasLive = graph.nodes.some((n) => n.kind === 'source' && n.config.live !== undefined);

  return (
    <div className="dock-pane" data-testid="mcp-tab">
      <header className="inspect-head">
        <div>
          <div className="inspect-head__title">Live MCP session</div>
          <div className="inspect-head__sub">
            The compiled server answers the four JSON-RPC calls kiro-cli makes, here in the browser, from the same bytes as{' '}
            <code>{graph.id}-mcp.mjs</code>.
          </div>
        </div>
      </header>

      <SavingsCard report={report} stale={stale} />

      <section className="mcp-run" aria-label="Tool arguments">
        {paramNodes.length ? (
          <div className="mcp-run__params">
            {paramNodes.map((node) => {
              const id = 'mcp-param-' + node.id;
              return (
                <div key={node.id} className="mcp-run__param">
                  <label htmlFor={id} className="param-field__name">
                    {node.config.name}
                  </label>
                  <ParamControl
                    id={id}
                    node={node}
                    value={values[node.config.name] ?? node.config.default}
                    onChange={(value) => store.dispatch({ type: 'setParam', name: node.config.name, value })}
                  />
                </div>
              );
            })}
          </div>
        ) : (
          <p className="form-hint">This tool takes no arguments.</p>
        )}
        <div className="mcp-run__bar">
          <button type="button" className="btn btn--copper" onClick={start} disabled={run.status === 'running'}>
            {run.status === 'running' ? <LoaderCircle size={14} className="spin" aria-hidden="true" /> : <Play size={14} aria-hidden="true" />}
            Run live MCP handshake
          </button>
          <span role="status" className="mcp-run__status">
            {run.status === 'running' ? (
              <span className="badge badge--busy">
                <span className="badge__dot" aria-hidden="true" />
                Running…
              </span>
            ) : report ? (
              stale ? (
                <span className="badge">
                  <span className="badge__dot" aria-hidden="true" />
                  Pipe changed, run again
                </span>
              ) : report.allPassed && report.parity.parity && !report.isError ? (
                <span className="badge badge--ok" title={'Output hash ' + report.parity.outputHash}>
                  <span className="badge__dot" aria-hidden="true" />
                  {hasLive ? 'Snapshot parity verified' : 'Parity verified'}
                </span>
              ) : (
                <span className="badge badge--err">
                  <span className="badge__dot" aria-hidden="true" />
                  {report.isError ? 'Tool returned an error' : !report.allPassed ? 'Protocol check failed' : 'Parity failed'}
                </span>
              )
            ) : null}
          </span>
        </div>
        {run.status === 'error' ? (
          <p className="form-error" role="alert">
            Session did not start: {run.message}
          </p>
        ) : null}
      </section>

      {report ? (
        <section aria-label="Protocol trace">
          <h3 className="dock-h">Protocol trace for {report.toolName}</h3>
          <ol className="mcp-steps">
            {report.steps.map((step, i) => (
              <StepRow key={step.method + ':' + (run.status === 'done' ? run.ticket : 0)} step={step} index={i} defaultOpen={step.method === 'tools/call'} />
            ))}
          </ol>
        </section>
      ) : null}
    </div>
  );
}
