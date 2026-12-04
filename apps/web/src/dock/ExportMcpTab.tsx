// Export MCP: the compiled standalone server, its config, the Power bundle, downloads, and parity.
import { useEffect, useState } from 'react';
import { Download, FileArchive, ShieldCheck } from 'lucide-react';
import { strToU8, zipSync } from 'fflate';
import type { CompiledMcpArtifact } from '@hexpipes/engine';
import { useStudio, useStudioStore } from '../state/store';
import { ensureArtifact } from '../state/actions';
import { useRunParity } from '../parity/useRunParity';
import { downloadBlob } from '../lib/browser';
import { ParityBadge } from '../components/ParityBadge';
import { CodeBlock } from './CodeBlock';
import type { CodeLang } from './CodeBlock';

type FileTab = 'server' | 'kiro' | 'schema' | 'power';

const FILE_TABS: { id: FileTab; label: string }[] = [
  { id: 'server', label: 'server.mjs' },
  { id: 'kiro', label: 'mcp.json' },
  { id: 'schema', label: 'inputSchema' },
  { id: 'power', label: 'POWER.md' },
];

/** The zip archive bytes for an artifact, built from its ordered manifest. */
export function buildBundleZip(artifact: CompiledMcpArtifact): Uint8Array {
  const files: { [path: string]: Uint8Array } = {};
  for (const entry of artifact.zipManifest) files[entry.path] = strToU8(entry.contents);
  return zipSync(files, { level: 6 });
}

function fileFor(artifact: CompiledMcpArtifact, tab: FileTab): { title: string; source: string; lang: CodeLang } {
  switch (tab) {
    case 'server':
      return { title: artifact.files.standaloneServer.name, source: artifact.files.standaloneServer.contents, lang: 'js' };
    case 'kiro':
      return { title: artifact.files.kiroMcpSnippet.name, source: artifact.files.kiroMcpSnippet.contents, lang: 'json' };
    case 'schema':
      return { title: 'inputSchema (tools/list)', source: JSON.stringify(artifact.inputSchema, null, 2) + '\n', lang: 'json' };
    case 'power':
      return { title: artifact.files.powerMd.name, source: artifact.files.powerMd.contents, lang: 'md' };
  }
}

export function ExportMcpTab() {
  const store = useStudioStore();
  const compiled = useStudio((s) => s.artifact);
  const graphId = useStudio((s) => s.graph.id);
  const { parity, run } = useRunParity();
  const [tab, setTab] = useState<FileTab>('server');

  useEffect(() => {
    if (!compiled) ensureArtifact(store);
  }, [compiled, store]);

  if (!compiled) {
    return (
      <div className="dock-pane" data-testid="export-tab">
        <p className="form-hint">Compiling {graphId}…</p>
      </div>
    );
  }

  if (!compiled.ok) {
    return (
      <div className="dock-pane" data-testid="export-tab">
        <header className="inspect-head">
          <div>
            <div className="inspect-head__title">Fix the pipe to export it</div>
            <div className="inspect-head__sub">The compiler only emits servers for valid graphs.</div>
          </div>
        </header>
        <ul className="errors errors--flat">
          {compiled.errors.map((e, i) => (
            <li key={i}>
              <code className="errors__code">{e.code}</code>
              <span className="errors__msg">{e.message}</span>
            </li>
          ))}
        </ul>
      </div>
    );
  }

  const artifact = compiled.artifact;
  const file = fileFor(artifact, tab);
  const server = artifact.files.standaloneServer;
  const pipe = artifact.files.pipeJson;

  return (
    <div className="dock-pane" data-testid="export-tab">
      <header className="inspect-head">
        <div>
          <div className="inspect-head__title">Standalone MCP server</div>
          <div className="inspect-head__sub">
            Tool <code>{artifact.toolName}</code> · zero dependencies · runs with plain <code>node {server.name}</code>
          </div>
        </div>
      </header>

      <section className="parity-panel" aria-label="Parity">
        <div className="parity-panel__row">
          <ParityBadge parity={parity} />
          <button type="button" className="btn btn--ghost btn--sm" onClick={run} disabled={parity.status === 'running'}>
            <ShieldCheck size={13} aria-hidden="true" />
            Verify parity
          </button>
        </div>
        <p className="form-hint">
          Loads the runner bytes embedded in {server.name} as an ES module in this tab, runs it with the current arguments, and
          compares its output with the Studio executor.
        </p>
      </section>

      <div className="downloads">
        <button type="button" className="btn btn--copper" onClick={() => downloadBlob(server.name, server.contents, 'text/javascript')}>
          <Download size={14} aria-hidden="true" />
          Download standalone MCP (.mjs)
        </button>
        <button type="button" className="btn btn--ghost" onClick={() => downloadBlob(pipe.name, pipe.contents, 'application/json')}>
          <Download size={14} aria-hidden="true" />
          Download pipe (.hexpipe.json)
        </button>
        <button
          type="button"
          className="btn btn--ghost"
          onClick={() => {
            const zip = buildBundleZip(artifact);
            downloadBlob(graphId + '-mcp-bundle.zip', zip.slice().buffer, 'application/zip');
          }}
        >
          <FileArchive size={14} aria-hidden="true" />
          Download full bundle (.zip)
        </button>
      </div>

      <div className="file-tabs" role="tablist" aria-label="Generated files">
        {FILE_TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            className={'file-tabs__btn' + (tab === t.id ? ' is-active' : '')}
            onClick={() => setTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>
      <CodeBlock source={file.source} lang={file.lang} title={file.title} maxHeight={460} />

      <section aria-label="Bundle contents">
        <h3 className="dock-h">Bundle contents</h3>
        <ul className="mono-list">
          {artifact.zipManifest.map((entry) => (
            <li key={entry.path}>
              <span>{entry.path}</span>
              <span className="mono-list__meta">{(entry.contents.length / 1024).toFixed(1)} KB</span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
