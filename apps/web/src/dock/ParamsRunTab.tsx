// Params & Run: a form generated from param nodes, with the exact MCP call it maps to.
import { RotateCcw } from 'lucide-react';
import { toolNameFor } from '@hexpipes/engine';
import type { ParamNode } from '@hexpipes/engine';
import { effectiveParams, useStudio, useStudioStore } from '../state/store';
import { ParamControl } from '../components/ParamControl';
import { CodeBlock } from './CodeBlock';
import { splitOutput } from './XRayTab';

export function ParamsRunTab() {
  const store = useStudioStore();
  const graph = useStudio((s) => s.graph);
  const params = useStudio((s) => s.params);
  const result = useStudio((s) => s.lastResult);
  const paramNodes = graph.nodes
    .filter((n): n is ParamNode => n.kind === 'param')
    .slice()
    .sort((a, b) => (a.config.name < b.config.name ? -1 : a.config.name > b.config.name ? 1 : 0));
  const values = effectiveParams(graph, params);
  const toolName = toolNameFor(graph.id);
  const request = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: toolName, arguments: values } };
  const argText = Object.entries(values)
    .map(([k, v]) => k + '=' + JSON.stringify(v).replace(/"/g, "'"))
    .join(', ');
  const kiro = 'kiro-cli chat "Call the ' + toolName + ' tool' + (argText ? ' with ' + argText : '') + ' and summarize the result"';
  const paramErrors = result.errors.filter((e) => e.code === 'PARAM_TYPE_MISMATCH' || e.code === 'PARAM_ENUM_MISMATCH');
  const otherErrors = result.errors.filter((e) => !paramErrors.includes(e));
  const out = splitOutput(result.output);

  return (
    <div className="dock-pane" data-testid="params-tab">
      <header className="inspect-head">
        <div>
          <div className="inspect-head__title">Tool arguments</div>
          <div className="inspect-head__sub">
            Each param node becomes a typed argument of <code>{toolName}</code>. Changes re-run the pipe instantly.
          </div>
        </div>
      </header>

      {paramNodes.length === 0 ? (
        <p className="records__empty">This pipe has no param nodes, so the tool takes no arguments. Add a Param module to expose one.</p>
      ) : (
        <form className="param-form" onSubmit={(e) => e.preventDefault()}>
          {paramNodes.map((node) => {
            const name = node.config.name;
            const error = paramErrors.find((e) => e.nodeId === node.id);
            const id = 'param-' + node.id;
            return (
              <div key={node.id} className={'param-field' + (error ? ' is-invalid' : '')}>
                <div className="param-field__head">
                  <label htmlFor={id} className="param-field__name">
                    {name}
                  </label>
                  <span className="param-field__type">{node.config.enum ? 'enum' : node.config.type}</span>
                </div>
                <ParamControl
                  id={id}
                  node={node}
                  value={values[name] ?? node.config.default}
                  invalid={!!error}
                  describedBy={id + '-desc'}
                  onChange={(value) => store.dispatch({ type: 'setParam', name, value })}
                />
                <p id={id + '-desc'} className={error ? 'form-error' : 'form-hint'} role={error ? 'alert' : undefined}>
                  {error ? error.code + ': ' + error.message : node.config.description + ' · default ' + JSON.stringify(node.config.default)}
                </p>
              </div>
            );
          })}
          <div className="param-form__bar">
            <span className="form-hint">
              {result.order.length ? out.records.length + ' records out' : otherErrors.length ? 'Pipe has errors, see X-Ray' : 'Not run'}
            </span>
            <button type="button" className="btn btn--ghost btn--sm" disabled={Object.keys(params).length === 0} onClick={() => store.dispatch({ type: 'resetParams' })}>
              <RotateCcw size={13} aria-hidden="true" />
              Reset to defaults
            </button>
          </div>
        </form>
      )}

      <section aria-label="MCP request">
        <h3 className="dock-h">MCP tools/call request</h3>
        <CodeBlock source={JSON.stringify(request, null, 2)} lang="json" title="tools/call" copyLabel="Copy request" />
      </section>
      <section aria-label="kiro-cli invocation">
        <h3 className="dock-h">Invoke from kiro-cli</h3>
        <CodeBlock source={kiro} lang="sh" title="shell" copyLabel="Copy command" />
      </section>
    </div>
  );
}
