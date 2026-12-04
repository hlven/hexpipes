// Inline config editors. Structured forms for common kinds, raw JSON for everything.
import { useEffect, useId, useState } from 'react';
import type { ReactNode } from 'react';
import { Github, LoaderCircle, Plus, Radio, RotateCcw, Trash2, Upload } from 'lucide-react';
import { AGG_KINDS, PARAM_TYPES, PREDICATE_OPS } from '@hexpipes/engine';
import type {
  AggKind,
  Aggregation,
  Json,
  ParamNode,
  ParamType,
  ParamValue,
  PipeGraph,
  PipeNode,
  Predicate,
  PredicateOp,
} from '@hexpipes/engine';
import { formatJsonInline, parseLooseValue } from '../lib/nodeKinds';
import { SelectField } from '../components/SelectField';
import { GITHUB_QUICK_REPOS } from '../io/liveFetch';
import type { SourceFeedMeta } from '../state/store';

type Edit = (config: unknown, historyKey?: string) => void;

const OP_LABEL: { [K in PredicateOp]: string } = {
  eq: 'equals',
  neq: 'not equal',
  gt: '>',
  gte: '≥',
  lt: '<',
  lte: '≤',
  contains: 'contains',
  not_contains: 'not contains',
  regex: 'regex',
  in: 'in list',
  exists: 'exists',
  not_exists: 'missing',
};

/** Text field holding a loosely typed JSON value; keeps the user's raw text while typing. */
function LooseInput(props: { value: Json | undefined; onChange(value: Json): void; label: string; placeholder?: string }) {
  const [text, setText] = useState(formatJsonInline(props.value));
  useEffect(() => {
    setText((prev) => (JSON.stringify(parseLooseValue(prev)) === JSON.stringify(props.value ?? '') ? prev : formatJsonInline(props.value)));
  }, [props.value]);
  return (
    <input
      className="field field--mono"
      value={text}
      aria-label={props.label}
      placeholder={props.placeholder}
      onChange={(e) => {
        setText(e.target.value);
        props.onChange(parseLooseValue(e.target.value));
      }}
    />
  );
}

function Row(props: { label: string; children: ReactNode; htmlFor?: string }) {
  return (
    <div className="form-row">
      <label className="form-row__label" htmlFor={props.htmlFor}>
        {props.label}
      </label>
      <div className="form-row__control">{props.children}</div>
    </div>
  );
}

function Seg<T extends string>(props: { value: T; options: readonly T[]; onChange(value: T): void; label: string }) {
  return (
    <div className="seg" role="radiogroup" aria-label={props.label}>
      {props.options.map((o) => (
        <button
          key={o}
          type="button"
          role="radio"
          aria-checked={props.value === o}
          className={'seg__btn' + (props.value === o ? ' is-active' : '')}
          onClick={() => props.onChange(o)}
        >
          {o}
        </button>
      ))}
    </div>
  );
}

function FilterEditor(props: { node: Extract<PipeNode, { kind: 'filter' }>; edit: Edit }) {
  const { config } = props.node;
  const preds = Array.isArray(config.predicates) ? config.predicates : [];
  const key = 'cfg:' + props.node.id;
  const setPred = (i: number, next: Predicate, field: string) =>
    props.edit({ ...config, predicates: preds.map((p, j) => (j === i ? next : p)) }, key + ':' + i + ':' + field);
  return (
    <div className="editor">
      <Row label="Match">
        <Seg
          label="Combinator"
          value={config.combinator}
          options={['and', 'or'] as const}
          onChange={(combinator) => props.edit({ ...config, combinator })}
        />
        <span className="form-hint">{config.combinator === 'and' ? 'every predicate' : 'any predicate'}</span>
      </Row>
      <ol className="pred-list">
        {preds.map((p, i) => {
          const unary = p.op === 'exists' || p.op === 'not_exists';
          const n = i + 1;
          return (
            <li key={i} className="pred-card" data-testid="pred-card">
              <div className="pred-card__row">
                <input
                  className="field field--mono"
                  value={p.field}
                  title={p.field}
                  aria-label={'Predicate ' + n + ' field'}
                  placeholder="field.path"
                  spellCheck={false}
                  onChange={(e) => setPred(i, { ...p, field: e.target.value }, 'field')}
                />
                <SelectField
                  value={p.op}
                  aria-label={'Predicate ' + n + ' operator'}
                  onChange={(e) => {
                    const op = e.target.value as PredicateOp;
                    const next: Predicate = { field: p.field, op };
                    if (op !== 'exists' && op !== 'not_exists') next.value = p.value ?? (op === 'in' ? [] : '');
                    setPred(i, next, 'op');
                  }}
                >
                  {PREDICATE_OPS.map((op) => (
                    <option key={op} value={op}>
                      {OP_LABEL[op]}
                    </option>
                  ))}
                </SelectField>
                <button
                  type="button"
                  className="icon-btn icon-btn--danger"
                  aria-label={'Remove predicate ' + n}
                  title={'Remove predicate ' + n}
                  onClick={() => props.edit({ ...config, predicates: preds.filter((_, j) => j !== i) })}
                >
                  <Trash2 size={13} aria-hidden="true" />
                </button>
              </div>
              {unary ? (
                <p className="pred-card__note">Checks field presence — no value needed</p>
              ) : (
                <div className="pred-card__value">
                  <span className="pred-card__label" aria-hidden="true">
                    {p.op === 'in' ? 'List' : 'Value'}
                  </span>
                  <LooseInput
                    label={'Predicate ' + n + (p.op === 'in' ? ' list' : ' value')}
                    value={p.value}
                    placeholder={p.op === 'in' ? '["a", "b"]' : p.op === 'regex' ? 'pattern' : 'value or {{param}}'}
                    onChange={(value) => setPred(i, { ...p, value }, 'value')}
                  />
                </div>
              )}
            </li>
          );
        })}
      </ol>
      <button
        type="button"
        className="btn btn--ghost btn--sm"
        onClick={() => props.edit({ ...config, predicates: [...preds, { field: 'id', op: 'exists' }] })}
      >
        <Plus size={13} aria-hidden="true" />
        Add predicate
      </button>
    </div>
  );
}

function SortEditor(props: { node: Extract<PipeNode, { kind: 'sort' }>; edit: Edit }) {
  const { config } = props.node;
  const id = useId();
  const key = 'cfg:' + props.node.id;
  return (
    <div className="editor">
      <Row label="Field" htmlFor={id + 'f'}>
        <input id={id + 'f'} className="field field--mono" value={config.field} onChange={(e) => props.edit({ ...config, field: e.target.value }, key + ':field')} />
      </Row>
      <Row label="Direction">
        <Seg label="Direction" value={config.direction} options={['asc', 'desc'] as const} onChange={(direction) => props.edit({ ...config, direction })} />
      </Row>
      <Row label="Limit" htmlFor={id + 'l'}>
        <input
          id={id + 'l'}
          className="field field--mono"
          inputMode="numeric"
          placeholder="no limit"
          value={config.limit === undefined ? '' : String(config.limit)}
          onChange={(e) => {
            const raw = e.target.value.trim();
            const next: { [key: string]: unknown } = { ...config };
            if (raw === '') {
              delete next.limit;
              delete next.slice;
            } else {
              next.limit = /^\d+$/.test(raw) ? Number(raw) : raw;
            }
            props.edit(next, key + ':limit');
          }}
        />
      </Row>
      {config.limit !== undefined ? (
        <Row label="Keep">
          <Seg
            label="Slice end"
            value={config.slice ?? 'head'}
            options={['head', 'tail'] as const}
            onChange={(slice) => props.edit(slice === 'head' ? { ...config, slice: undefined } : { ...config, slice })}
          />
          <span className="form-hint">{config.slice === 'tail' ? 'last items' : 'first items'}</span>
        </Row>
      ) : null}
    </div>
  );
}

function DedupeEditor(props: { node: Extract<PipeNode, { kind: 'dedupe' }>; edit: Edit }) {
  const { config } = props.node;
  const id = useId();
  return (
    <div className="editor">
      <Row label="Key field" htmlFor={id}>
        <input id={id} className="field field--mono" value={config.field} onChange={(e) => props.edit({ ...config, field: e.target.value }, 'cfg:' + props.node.id + ':field')} />
      </Row>
      <Row label="Keep">
        <Seg label="Keep" value={config.keep} options={['first', 'last'] as const} onChange={(keep) => props.edit({ ...config, keep })} />
      </Row>
    </div>
  );
}

function coerceParam(type: ParamType, value: ParamValue): ParamValue {
  if (type === 'number') {
    const n = Number(value);
    return Number.isFinite(n) ? n : 0;
  }
  if (type === 'boolean') return value === true || value === 'true';
  return String(value);
}

function ParamEditor(props: { node: ParamNode; edit: Edit }) {
  const { config } = props.node;
  const id = useId();
  const key = 'cfg:' + props.node.id;
  const enumText = Array.isArray(config.enum) ? config.enum.map(String).join(', ') : '';
  const [enumDraft, setEnumDraft] = useState(enumText);
  useEffect(() => setEnumDraft(enumText), [enumText]);
  return (
    <div className="editor">
      <Row label="Name" htmlFor={id + 'n'}>
        <input id={id + 'n'} className="field field--mono" value={config.name} onChange={(e) => props.edit({ ...config, name: e.target.value }, key + ':name')} />
      </Row>
      <Row label="Type">
        <Seg
          label="Type"
          value={config.type}
          options={PARAM_TYPES}
          onChange={(type) => {
            const next: { [key: string]: unknown } = { ...config, type, default: coerceParam(type, config.default) };
            if (Array.isArray(config.enum)) next.enum = config.enum.map((v) => coerceParam(type, v));
            props.edit(next);
          }}
        />
      </Row>
      <Row label="Default" htmlFor={id + 'd'}>
        {config.type === 'boolean' ? (
          <button
            id={id + 'd'}
            type="button"
            role="switch"
            aria-checked={config.default === true}
            className={'switch' + (config.default === true ? ' is-on' : '')}
            onClick={() => props.edit({ ...config, default: config.default !== true })}
          >
            <span className="switch__knob" aria-hidden="true" />
            <span className="switch__text">{String(config.default === true)}</span>
          </button>
        ) : (
          <LooseInput
            label="Default value"
            value={config.default}
            onChange={(value) => {
              const typed = config.type === 'number' && typeof value === 'number' ? value : config.type === 'string' ? String(value) : value;
              props.edit({ ...config, default: typed }, key + ':default');
            }}
          />
        )}
      </Row>
      <Row label="Description" htmlFor={id + 's'}>
        <input id={id + 's'} className="field" value={config.description} onChange={(e) => props.edit({ ...config, description: e.target.value }, key + ':description')} />
      </Row>
      <Row label="Allowed" htmlFor={id + 'e'}>
        <input
          id={id + 'e'}
          className="field field--mono"
          placeholder="any value (comma-separated list to restrict)"
          value={enumDraft}
          onChange={(e) => {
            setEnumDraft(e.target.value);
            const parts = e.target.value.split(',').map((s) => s.trim()).filter((s) => s !== '');
            const next: { [key: string]: unknown } = { ...config };
            if (parts.length === 0) delete next.enum;
            else next.enum = parts.map((p) => coerceParam(config.type, p));
            props.edit(next, key + ':enum');
          }}
        />
      </Row>
    </div>
  );
}

function OutputEditor(props: { node: Extract<PipeNode, { kind: 'output' }>; edit: Edit }) {
  const { config } = props.node;
  const id = useId();
  return (
    <div className="editor">
      <Row label="Name" htmlFor={id}>
        <input id={id} className="field field--mono" value={config.name} onChange={(e) => props.edit({ ...config, name: e.target.value }, 'cfg:' + props.node.id + ':name')} />
      </Row>
      <Row label="Shape">
        <Seg label="Output shape" value={config.shape} options={['records', 'summary'] as const} onChange={(shape) => props.edit({ ...config, shape })} />
      </Row>
    </div>
  );
}

function GroupEditor(props: { node: Extract<PipeNode, { kind: 'group' }>; edit: Edit }) {
  const { config } = props.node;
  const aggs = Array.isArray(config.aggregations) ? config.aggregations : [];
  const id = useId();
  const key = 'cfg:' + props.node.id;
  const setAgg = (i: number, next: Aggregation, field: string) =>
    props.edit({ ...config, aggregations: aggs.map((a, j) => (j === i ? next : a)) }, key + ':' + i + ':' + field);
  return (
    <div className="editor">
      <Row label="Group by" htmlFor={id}>
        <input id={id} className="field field--mono" value={config.by} onChange={(e) => props.edit({ ...config, by: e.target.value }, key + ':by')} />
      </Row>
      <ol className="pred-list">
        {aggs.map((a, i) => (
          <li key={i} className="pred">
            <input className="field field--mono pred__field" value={a.as} aria-label={'Aggregate ' + (i + 1) + ' output field'} onChange={(e) => setAgg(i, { ...a, as: e.target.value }, 'as')} />
            <SelectField
              value={a.kind}
              aria-label={'Aggregate ' + (i + 1) + ' kind'}
              onChange={(e) => {
                const kind = e.target.value as AggKind;
                const next: Aggregation = { as: a.as, kind };
                if (kind !== 'count') next.field = a.field ?? 'id';
                setAgg(i, next, 'kind');
              }}
            >
              {AGG_KINDS.map((k) => (
                <option key={k} value={k}>
                  {k}
                </option>
              ))}
            </SelectField>
            {a.kind === 'count' ? (
              <span className="pred__value pred__value--none">all records</span>
            ) : (
              <span className="pred__value">
                <input className="field field--mono" value={a.field ?? ''} aria-label={'Aggregate ' + (i + 1) + ' source field'} placeholder="field.path" onChange={(e) => setAgg(i, { ...a, field: e.target.value }, 'field')} />
              </span>
            )}
            <button type="button" className="icon-btn icon-btn--danger" aria-label={'Remove aggregate ' + (i + 1)} onClick={() => props.edit({ ...config, aggregations: aggs.filter((_, j) => j !== i) })}>
              <Trash2 size={13} aria-hidden="true" />
            </button>
          </li>
        ))}
      </ol>
      <button type="button" className="btn btn--ghost btn--sm" onClick={() => props.edit({ ...config, aggregations: [...aggs, { as: 'count' + (aggs.length + 1), kind: 'count' }] })}>
        <Plus size={13} aria-hidden="true" />
        Add aggregate
      </button>
    </div>
  );
}

export type SourceTools = {
  liveAvailable: boolean;
  liveEnabled: boolean;
  liveStatus: string | null;
  onToggleLive(on: boolean): void;
  onImport(): void;
  /** Offers the live GitHub repository panel (GitHub triage pipes). */
  githubAvailable?: boolean;
  feed?: SourceFeedMeta;
  onFetchGitHub?(repo: string): void;
  onResetFeed?(): void;
};

/** `Bundled`, `Live · label`, or `Cached · label` for a source's records. */
export function FeedPill(props: { feed: SourceFeedMeta | undefined; compact?: boolean }) {
  const feed = props.feed;
  if (feed?.loading) {
    return (
      <span className="feed-pill feed-pill--busy">
        <LoaderCircle size={11} className="spin" aria-hidden="true" />
        Fetching
      </span>
    );
  }
  if (!feed || feed.mode === 'bundled') return <span className="feed-pill">Bundled</span>;
  const word = feed.mode === 'live' ? 'Live' : 'Cached';
  return (
    <span className={'feed-pill feed-pill--' + feed.mode} title={word + ' data from ' + (feed.label ?? 'a live feed')}>
      <span className="feed-pill__dot" aria-hidden="true" />
      {word}
      {feed.label && !props.compact ? <span className="feed-pill__label">{feed.label}</span> : null}
    </span>
  );
}

/** Live GitHub repository picker for the triage pipe's source node. */
export function GitHubLivePanel(props: { feed: SourceFeedMeta | undefined; onFetch(repo: string): void; onReset(): void }) {
  const { feed } = props;
  const id = useId();
  const [repo, setRepo] = useState(feed?.label && feed.mode !== 'bundled' ? feed.label : 'vitejs/vite');
  const loading = feed?.loading === true;
  const isLive = !!feed && feed.mode !== 'bundled';
  return (
    <section className="live-panel" aria-label="Live GitHub repository" data-testid="github-live-panel">
      <div className="live-panel__head">
        <span className="live-panel__title">
          <Github size={14} aria-hidden="true" />
          Live GitHub repository
        </span>
        <span role="status">
          <FeedPill feed={feed} />
        </span>
      </div>
      <form
        className="live-panel__form"
        onSubmit={(e) => {
          e.preventDefault();
          if (!loading) props.onFetch(repo);
        }}
      >
        <label htmlFor={id} className="sr-only">
          Repository (owner/repo)
        </label>
        <input
          id={id}
          className="field field--mono"
          value={repo}
          placeholder="owner/repo"
          spellCheck={false}
          autoComplete="off"
          aria-describedby={id + '-help'}
          aria-invalid={feed?.error ? true : undefined}
          onChange={(e) => setRepo(e.target.value)}
        />
        <button type="submit" className="btn btn--copper btn--sm" disabled={loading || repo.trim() === ''}>
          {loading ? <LoaderCircle size={13} className="spin" aria-hidden="true" /> : <Radio size={13} aria-hidden="true" />}
          {loading ? 'Fetching…' : 'Fetch live'}
        </button>
      </form>
      <div className="live-panel__quick" role="group" aria-label="Example repositories">
        {GITHUB_QUICK_REPOS.map((r) => (
          <button
            key={r}
            type="button"
            className={'chip-btn' + (feed?.label === r && isLive ? ' is-active' : '')}
            disabled={loading}
            onClick={() => {
              setRepo(r);
              props.onFetch(r);
            }}
          >
            {r}
          </button>
        ))}
      </div>
      {feed?.error ? (
        <p className="form-error" role="alert">
          {feed.error} Your current records are unchanged.
        </p>
      ) : (
        <p id={id + '-help'} className="form-hint">
          Preview loads the latest open issues on page 1 (PRs excluded) into the snapshot. To refresh on every Kiro call, switch Export mode to Live GitHub.
        </p>
      )}
      {isLive ? (
        <button type="button" className="btn btn--ghost btn--sm live-panel__reset" onClick={props.onReset} disabled={loading}>
          <RotateCcw size={13} aria-hidden="true" />
          Reset to bundled
        </button>
      ) : null}
    </section>
  );
}

function SourceEditor(props: { node: Extract<PipeNode, { kind: 'source' }>; tools: SourceTools }) {
  const count = Array.isArray(props.node.config.records) ? props.node.config.records.length : 0;
  const { tools } = props;
  return (
    <div className="editor">
      <Row label="Records">
        <span className="mono-readout">{count} inline</span>
        <FeedPill feed={tools.feed} />
        <button type="button" className="btn btn--ghost btn--sm" onClick={tools.onImport}>
          <Upload size={13} aria-hidden="true" />
          Import JSON
        </button>
      </Row>
      {tools.githubAvailable && tools.onFetchGitHub && tools.onResetFeed ? (
        <GitHubLivePanel feed={tools.feed} onFetch={tools.onFetchGitHub} onReset={tools.onResetFeed} />
      ) : null}
      {tools.liveAvailable ? <HnLiveToggle tools={tools} /> : null}
    </div>
  );
}

/** The HN Algolia live feed switch with its status. */
export function HnLiveToggle(props: { tools: Pick<SourceTools, 'liveEnabled' | 'liveStatus' | 'onToggleLive' | 'feed'> }) {
  const { tools } = props;
  return (
    <section className="live-panel" aria-label="Live feed: HN Algolia" data-testid="hn-live-panel">
      <div className="live-panel__head">
        <span className="live-panel__title">
          <Radio size={14} aria-hidden="true" />
          Live feed: HN Algolia
        </span>
        <span role="status">
          <FeedPill feed={tools.feed} />
        </span>
      </div>
      <div className="live-panel__form">
        <button
          type="button"
          role="switch"
          aria-checked={tools.liveEnabled}
          className={'switch' + (tools.liveEnabled ? ' is-on' : '')}
          onClick={() => tools.onToggleLive(!tools.liveEnabled)}
        >
          <span className="switch__knob" aria-hidden="true" />
          <span className="switch__text">{tools.liveEnabled ? 'Live front page' : 'Use live front page'}</span>
        </button>
      </div>
      {tools.liveStatus ? <p className="form-hint">{tools.liveStatus}</p> : <p className="form-hint">Fetches the current HN front page from the browser. Turning it off restores the bundled stories.</p>}
    </section>
  );
}
function UnionInfo(props: { node: PipeNode; graph: PipeGraph }) {
  const incoming = props.graph.edges.filter((e) => e.target === props.node.id).map((e) => e.id).sort();
  return (
    <div className="editor">
      <p className="form-hint">Concatenates incoming streams in ascending wire id order:</p>
      <ol className="mono-list">
        {incoming.length ? incoming.map((id) => <li key={id}>{id}</li>) : <li>No incoming wires yet</li>}
      </ol>
    </div>
  );
}

/** Collapsible raw JSON editor for any node config. */
function RawConfigEditor(props: { node: PipeNode; edit: Edit; defaultOpen: boolean }) {
  const serialized = JSON.stringify(props.node.config, null, 2);
  const [text, setText] = useState(serialized);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!dirty) setText(serialized);
  }, [serialized, dirty]);
  useEffect(() => {
    setDirty(false);
    setError(null);
  }, [props.node.id]);
  const apply = () => {
    try {
      const parsed: unknown = JSON.parse(text);
      setError(null);
      setDirty(false);
      props.edit(parsed);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  return (
    <details className="raw" open={props.defaultOpen}>
      <summary>Raw JSON config</summary>
      <textarea
        className="field field--mono raw__text"
        spellCheck={false}
        value={text}
        aria-label={'Raw JSON config for ' + props.node.id}
        rows={Math.min(16, Math.max(4, text.split('\n').length))}
        onChange={(e) => {
          setText(e.target.value);
          setDirty(true);
        }}
        onKeyDown={(e) => {
          if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
            e.preventDefault();
            apply();
          }
        }}
      />
      <div className="raw__bar">
        {error ? <span className="form-error">Invalid JSON: {error}</span> : <span className="form-hint">Ctrl+Enter applies and re-runs the pipe.</span>}
        <button type="button" className="btn btn--ghost btn--sm" disabled={!dirty} onClick={() => { setText(serialized); setDirty(false); setError(null); }}>
          Revert
        </button>
        <button type="button" className="btn btn--copper btn--sm" disabled={!dirty} onClick={apply}>
          Apply
        </button>
      </div>
    </details>
  );
}

export function NodeConfigEditor(props: { node: PipeNode; graph: PipeGraph; edit: Edit; sourceTools: SourceTools }) {
  const { node, edit } = props;
  let structured: ReactNode = null;
  switch (node.kind) {
    case 'filter':
      structured = <FilterEditor node={node} edit={edit} />;
      break;
    case 'sort':
      structured = <SortEditor node={node} edit={edit} />;
      break;
    case 'dedupe':
      structured = <DedupeEditor node={node} edit={edit} />;
      break;
    case 'param':
      structured = <ParamEditor node={node} edit={edit} />;
      break;
    case 'output':
      structured = <OutputEditor node={node} edit={edit} />;
      break;
    case 'group':
      structured = <GroupEditor node={node} edit={edit} />;
      break;
    case 'source':
      structured = <SourceEditor node={node} tools={props.sourceTools} />;
      break;
    case 'union':
      structured = <UnionInfo node={node} graph={props.graph} />;
      break;
    case 'transform':
      structured = null;
      break;
  }
  return (
    <div className="config">
      {structured}
      <RawConfigEditor key={node.id} node={node} edit={edit} defaultOpen={node.kind === 'transform'} />
    </div>
  );
}
