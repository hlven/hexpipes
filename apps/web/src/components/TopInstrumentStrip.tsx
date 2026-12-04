// 52px instrument strip: wordmark, presets, param quick-bar, import, parity, export.
import { FileJson, PanelRightClose, PanelRightOpen, PlugZap, ShieldCheck, Upload } from 'lucide-react';
import type { ParamNode } from '@hexpipes/engine';
import { PRESETS } from '../presets';
import { effectiveParams, useStudio, useStudioStore } from '../state/store';
import { useUi } from '../state/ui';
import { useRunParity } from '../parity/useRunParity';
import { ParityBadge } from './ParityBadge';
import { ParamControl } from './ParamControl';

/** Inline controls shown in the strip on wide screens; the rest live in the dock. */
const QUICK_PARAMS = 1;

export function TopInstrumentStrip() {
  const store = useStudioStore();
  const ui = useUi();
  const presetId = useStudio((s) => s.presetId);
  const graph = useStudio((s) => s.graph);
  const params = useStudio((s) => s.params);
  const { parity, run } = useRunParity();
  const paramNodes = graph.nodes.filter((n): n is ParamNode => n.kind === 'param');
  const hasLive = graph.nodes.some((n) => n.kind === 'source' && n.config.live !== undefined);
  const values = effectiveParams(graph, params);

  return (
    <header className="strip" role="banner">
      <div className="strip__brand">
        <svg className="strip__mark" viewBox="0 0 32 32" aria-hidden="true">
          <path d="M16 4.5 26 10.25v11.5L16 27.5 6 21.75v-11.5L16 4.5Z" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
          <path d="M9.5 19.5c4 0 4-7 8-7h5" fill="none" stroke="var(--copper)" strokeWidth="2.4" strokeLinecap="round" />
          <circle cx="22.5" cy="12.5" r="2.3" fill="var(--patina)" />
        </svg>
        <span className="wordmark">HEXPIPES</span>
      </div>

      <nav className="strip__presets" aria-label="Presets">
        {PRESETS.map((preset) => (
          <button
            key={preset.id}
            type="button"
            className={'pill' + (presetId === preset.id ? ' is-active' : '')}
            aria-pressed={presetId === preset.id}
            title={preset.graph.name + ': ' + preset.graph.description}
            onClick={() => store.dispatch({ type: 'loadPreset', id: preset.id })}
          >
            {preset.label}
          </button>
        ))}
      </nav>

      {paramNodes.length > 0 ? (
        <div className="strip__params" aria-label="Live parameters">
          {/* Wide screens: one inline control. Narrower screens: only the pill, so nothing can overlap. */}
          <div className="strip__params-inline">
            {paramNodes.slice(0, QUICK_PARAMS).map((node) => {
              const controlId = 'strip-param-' + node.id;
              return (
                <div key={node.id} className="quick-param" title={node.config.description}>
                  <label htmlFor={controlId} className="quick-param__name">
                    {node.config.name}
                  </label>
                  <ParamControl
                    id={controlId}
                    compact
                    node={node}
                    value={values[node.config.name] ?? node.config.default}
                    onChange={(value) => store.dispatch({ type: 'setParam', name: node.config.name, value })}
                  />
                </div>
              );
            })}
            {paramNodes.length > QUICK_PARAMS ? (
              <button type="button" className="link-btn" onClick={() => ui.show('params')}>
                +{paramNodes.length - QUICK_PARAMS} more
              </button>
            ) : null}
          </div>
          <button
            type="button"
            className="pill pill--params"
            onClick={() => ui.show('params')}
            title="Open Params & Run in the dock"
          >
            Params ({paramNodes.length})
          </button>
        </div>
      ) : null}

      <div className="strip__actions">
        <button
          type="button"
          className="btn btn--ghost"
          aria-label="Import JSON"
          onClick={() => ui.openImport.current('auto')}
          title="Import records (.json) or a pipe (.hexpipe.json)"
        >
          <Upload size={14} aria-hidden="true" />
          <span className="btn__label">Import JSON</span>
        </button>
        <button type="button" className="btn btn--ghost" aria-label="Run parity" onClick={run} title="Run the compiled MCP runner in the browser and compare outputs">
          <ShieldCheck size={14} aria-hidden="true" />
          <span className="btn__label">Run parity</span>
        </button>
        <span className="strip__badge">
          <ParityBadge parity={parity} compact hasLive={hasLive} />
        </span>
        <button
          type="button"
          className="btn btn--ghost btn--mcp"
          aria-label="Test MCP"
          onClick={ui.requestMcpRun}
          title="Run a live MCP handshake against the compiled server in this tab"
        >
          <PlugZap size={14} aria-hidden="true" />
          <span className="btn__label">Test MCP</span>
        </button>
        <button type="button" className="btn btn--copper" onClick={() => ui.show('export')}>
          <FileJson size={14} aria-hidden="true" />
          Export MCP
        </button>
        <button
          type="button"
          className="icon-btn"
          onClick={() => ui.setDockOpen(!ui.dockOpen)}
          aria-label={ui.dockOpen ? 'Hide inspector dock' : 'Show inspector dock'}
          aria-expanded={ui.dockOpen}
          title={ui.dockOpen ? 'Hide dock' : 'Show dock'}
        >
          {ui.dockOpen ? <PanelRightClose size={16} aria-hidden="true" /> : <PanelRightOpen size={16} aria-hidden="true" />}
        </button>
      </div>
    </header>
  );
}
