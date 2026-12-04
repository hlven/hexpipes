// Export MCP: the compiled standalone server, live GitHub refresh option, config, Power bundle, downloads, and parity.
import { useEffect, useMemo, useState } from 'react';
import { Download, FileArchive, Radio, ShieldCheck } from 'lucide-react';
import { strToU8, zipSync } from 'fflate';
import { DEFAULT_GITHUB_LIVE_LIMIT, compileStandaloneMcpServer, isValidGithubRepo } from '@hexpipes/engine';
import type { CompiledMcpArtifact, SourceNode } from '@hexpipes/engine';
import { GITHUB_PRESET_ID } from '../presets';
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

function LiveExportConfig(props: {
  source: SourceNode;
  defaultRepo: string;
  onInvalidChange: (invalid: boolean) => void;
}) {
  const { source, defaultRepo, onInvalidChange } = props;
  const store = useStudioStore();
  const live = source.config.live;
  const enabled = live !== undefined;
  const [repo, setRepo] = useState(live?.repo ?? defaultRepo);
  const [limitText, setLimitText] = useState(String(live?.limit ?? DEFAULT_GITHUB_LIVE_LIMIT));

  useEffect(() => {
    if (live?.repo) setRepo(live.repo);
    else if (defaultRepo && isValidGithubRepo(defaultRepo)) setRepo(defaultRepo);
  }, [live?.repo, defaultRepo]);

  useEffect(() => {
    if (live?.limit !== undefined) setLimitText(String(live.limit));
  }, [live?.limit]);

  const trimmedRepo = repo.trim();
  const parsedLimit = /^\d+$/.test(limitText.trim()) ? Number(limitText.trim()) : NaN;
  const limitValid = Number.isInteger(parsedLimit) && parsedLimit >= 1 && parsedLimit <= 100;
  const repoValid = isValidGithubRepo(trimmedRepo);
  const hasInvalidDraft = enabled && (!repoValid || !limitValid);

  useEffect(() => {
    onInvalidChange(hasInvalidDraft);
    return () => onInvalidChange(false);
  }, [hasInvalidDraft, onInvalidChange]);

  const applyLive = (nextRepo: string, nextLimit: number) => {
    store.dispatch({
      type: 'setSourceLive',
      nodeId: source.id,
      live: { kind: 'github-issues', repo: nextRepo, limit: nextLimit },
    });
  };

  return (
    <section className="live-export" aria-label="Export refresh mode" data-testid="live-export-panel">
      <div className="live-export__head">
        <span className="live-export__title">
          <Radio size={13} aria-hidden="true" />
          Export mode
        </span>
        <div className="seg" role="radiogroup" aria-label="Export refresh mode">
          <button
            type="button"
            role="radio"
            aria-checked={!enabled}
            className={'seg__btn' + (!enabled ? ' is-active' : '')}
            onClick={() => store.dispatch({ type: 'setSourceLive', nodeId: source.id, live: null })}
          >
            Snapshot
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={enabled}
            className={'seg__btn' + (enabled ? ' is-active' : '')}
            onClick={() => {
              const targetRepo = repoValid ? trimmedRepo : 'vitejs/vite';
              const targetLimit = limitValid ? parsedLimit : DEFAULT_GITHUB_LIVE_LIMIT;
              setRepo(targetRepo);
              setLimitText(String(targetLimit));
              applyLive(targetRepo, targetLimit);
            }}
          >
            Live GitHub
          </button>
        </div>
      </div>

      {enabled ? (
        <div className="live-export__body">
          <div className="live-export__fields">
            <label className="live-export__field">
              <span>Repository</span>
              <input
                type="text"
                className={'field field--mono' + (!repoValid ? ' is-invalid' : '')}
                value={repo}
                spellCheck={false}
                placeholder="owner/repo"
                aria-label="Live export GitHub repository"
                onChange={(e) => {
                  const next = e.target.value;
                  setRepo(next);
                  const clean = next.trim();
                  if (isValidGithubRepo(clean) && limitValid) {
                    applyLive(clean, parsedLimit);
                  }
                }}
              />
            </label>
            <label className="live-export__field live-export__field--sm">
              <span>Issues (1-100)</span>
              <input
                type="text"
                inputMode="numeric"
                className={'field field--mono' + (!limitValid ? ' is-invalid' : '')}
                value={limitText}
                aria-label="Live export issue limit"
                onChange={(e) => {
                  const next = e.target.value;
                  setLimitText(next);
                  const n = /^\d+$/.test(next.trim()) ? Number(next.trim()) : NaN;
                  if (Number.isInteger(n) && n >= 1 && n <= 100 && repoValid) {
                    applyLive(trimmedRepo, n);
                  }
                }}
              />
            </label>
          </div>
          {!repoValid ? (
            <p className="form-error" role="alert">
              Enter a literal owner/repo slug (for example vitejs/vite) before downloading.
            </p>
          ) : null}
          {!limitValid ? (
            <p className="form-error" role="alert">
              Enter an issue limit between 1 and 100 before downloading.
            </p>
          ) : null}
          <p className="form-hint">
            Every MCP call refreshes the latest open issues on the first API page (PRs excluded) for <code>{live.repo}</code>.
            Set <code>HEXPIPES_OFFLINE=1</code> to run the embedded snapshot. Anonymous GitHub limit: 60 req/hr per IP.
          </p>
        </div>
      ) : (
        <p className="form-hint">
          Snapshot embeds the current records directly inside the exported file. Switch to <strong>Live GitHub</strong> to
          refresh open issues on every Kiro call without re-exporting.
        </p>
      )}
    </section>
  );
}

export function ExportMcpTab() {
  const store = useStudioStore();
  const compiled = useStudio((s) => s.artifact);
  const graph = useStudio((s) => s.graph);
  const presetId = useStudio((s) => s.presetId);
  const sourceFeeds = useStudio((s) => s.sourceFeeds);
  const { parity, run } = useRunParity();
  const [tab, setTab] = useState<FileTab>('server');
  const [liveDraftInvalid, setLiveDraftInvalid] = useState(false);

  useEffect(() => {
    if (!compiled) ensureArtifact(store);
  }, [compiled, store]);

  const effectiveCompiled = useMemo(() => compiled ?? compileStandaloneMcpServer(graph), [compiled, graph]);

  const sources = graph.nodes.filter((n): n is SourceNode => n.kind === 'source');
  const liveNode = sources.find((n) => n.config.live !== undefined);
  const hasLive = liveNode !== undefined;
  const primarySource = liveNode ?? (sources.length === 1 ? sources[0] : undefined);
  const canConfigureLive =
    primarySource !== undefined &&
    (presetId === GITHUB_PRESET_ID || graph.id === GITHUB_PRESET_ID || hasLive);
  const feedLabel = primarySource ? sourceFeeds[primarySource.id]?.label : undefined;
  const defaultRepo = feedLabel && isValidGithubRepo(feedLabel) ? feedLabel : 'vitejs/vite';

  if (!effectiveCompiled.ok) {
    return (
      <div className="dock-pane" data-testid="export-tab">
        <header className="inspect-head">
          <div>
            <div className="inspect-head__title">Fix the pipe to export it</div>
            <div className="inspect-head__sub">The compiler only emits servers for valid graphs.</div>
          </div>
        </header>
        {canConfigureLive && primarySource ? (
          <LiveExportConfig source={primarySource} defaultRepo={defaultRepo} onInvalidChange={setLiveDraftInvalid} />
        ) : null}
        <ul className="errors errors--flat">
          {effectiveCompiled.errors.map((e, i) => (
            <li key={i}>
              <code className="errors__code">{e.code}</code>
              <span className="errors__msg">{e.message}</span>
            </li>
          ))}
        </ul>
      </div>
    );
  }

  const artifact = effectiveCompiled.artifact;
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

      {canConfigureLive && primarySource ? (
        <LiveExportConfig source={primarySource} defaultRepo={defaultRepo} onInvalidChange={setLiveDraftInvalid} />
      ) : null}

      <section className="parity-panel" aria-label="Parity">
        <div className="parity-panel__row">
          <ParityBadge parity={parity} hasLive={hasLive} />
          <button type="button" className="btn btn--ghost btn--sm" onClick={run} disabled={parity.status === 'running'}>
            <ShieldCheck size={13} aria-hidden="true" />
            Verify parity
          </button>
        </div>
        <p className="form-hint">
          {hasLive
            ? 'Runs the embedded runner in this tab against the embedded snapshot and verifies bit-for-bit snapshot parity. Live refresh runs over Node stdio.'
            : 'Loads the runner bytes embedded in ' +
              server.name +
              ' as an ES module in this tab, runs it with the current arguments, and compares its output with the Studio executor.'}
        </p>
      </section>

      <div className="downloads">
        <button
          type="button"
          className="btn btn--copper"
          disabled={liveDraftInvalid}
          title={liveDraftInvalid ? 'Fix invalid live export settings before downloading' : undefined}
          onClick={() => downloadBlob(server.name, server.contents, 'text/javascript')}
        >
          <Download size={14} aria-hidden="true" />
          {hasLive ? 'Download live MCP (.mjs)' : 'Download standalone MCP (.mjs)'}
        </button>
        <button
          type="button"
          className="btn btn--ghost"
          disabled={liveDraftInvalid}
          title={liveDraftInvalid ? 'Fix invalid live export settings before downloading' : undefined}
          onClick={() => downloadBlob(pipe.name, pipe.contents, 'application/json')}
        >
          <Download size={14} aria-hidden="true" />
          Download pipe (.hexpipe.json)
        </button>
        <button
          type="button"
          className="btn btn--ghost"
          disabled={liveDraftInvalid}
          title={liveDraftInvalid ? 'Fix invalid live export settings before downloading' : undefined}
          onClick={() => {
            const zip = buildBundleZip(artifact);
            downloadBlob(graph.id + '-mcp-bundle.zip', zip.slice().buffer, 'application/zip');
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
