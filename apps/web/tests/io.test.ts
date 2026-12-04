import { beforeEach, describe, expect, it } from 'vitest';
import { CLASSIC_2008_YAHOO_PIPE_JSON, executePipe, serializePipe } from '@hexpipes/engine';
import type { Record } from '@hexpipes/engine';
import { extractRecords, importPipeText, looksLikePipe, looksLikeYahooPipe } from '../src/io/importJson';
import { HN_ALGOLIA_URL, clearGitHubCache, derivePriority, fetchGitHubIssues, fetchHnHits } from '../src/io/liveFetch';
import type { GitHubFetchOptions } from '../src/io/liveFetch';
import { PRESETS, hnSampleRecords } from '../src/presets';
import { createStudioStore } from '../src/state/store';
import { fetchGitHubLive } from '../src/state/actions';

describe('extractRecords', () => {
  it('accepts an array of objects', () => {
    const result = extractRecords('[{"a":1},{"a":2}]', 'rows.json');
    expect(result).toEqual({ ok: true, records: [{ a: 1 }, { a: 2 }], from: 'rows.json' });
  });

  it('accepts an object with exactly one array-of-objects property', () => {
    const result = extractRecords('{"meta":{"page":1},"total":2,"hits":[{"id":1}],"tags":["x"]}', 'api.json');
    expect(result).toEqual({ ok: true, records: [{ id: 1 }], from: 'api.json → hits' });
  });

  it('names the file when the JSON is invalid', () => {
    const result = extractRecords('{nope', 'broken.json');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toMatch(/^broken\.json is not valid JSON: /);
  });

  it('names the file when there is no array of objects', () => {
    expect(extractRecords('[1,2,3]', 'numbers.json')).toEqual({ ok: false, message: 'numbers.json contains no array of objects.' });
    expect(extractRecords('{"a":1}', 'object.json')).toEqual({ ok: false, message: 'object.json contains no array of objects.' });
  });

  it('rejects ambiguous objects with more than one record array', () => {
    const result = extractRecords('{"a":[{"x":1}],"b":[{"y":2}]}', 'two.json');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toContain('two.json has more than one array of objects (a, b)');
  });
});

describe('importPipeText', () => {
  it('round-trips a preset through the serializer with zero validation errors', () => {
    const graph = PRESETS[0]?.graph;
    if (!graph) throw new Error('missing preset');
    const result = importPipeText(serializePipe(graph), 'triage.hexpipe.json');
    expect(result).toEqual({ ok: true, graph, errors: [] });
  });

  it('reports serializer errors with the file name', () => {
    const bad = importPipeText('not json', 'bad.hexpipe.json');
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.message).toMatch(/^bad\.hexpipe\.json: /);
    const v2 = importPipeText('{"version":2,"nodes":[],"edges":[]}', 'v2.hexpipe.json');
    expect(v2.ok).toBe(false);
  });

  it('reports validator errors for structurally broken pipes', () => {
    const text = JSON.stringify({ version: 1, id: 'p', name: 'p', description: '', nodes: [], edges: [] });
    const result = importPipeText(text, 'empty.hexpipe.json');
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.errors.map((e) => e.code)).toEqual(['OUTPUT_COUNT']);
  });

  it('detects pipe files by name or shape', () => {
    expect(looksLikePipe('[]', 'x.hexpipe.json')).toBe(true);
    expect(looksLikePipe('{"version":1,"nodes":[],"edges":[]}', 'x.json')).toBe(true);
    expect(looksLikePipe('[{"a":1}]', 'x.json')).toBe(false);
  });
});

describe('fetchHnHits', () => {
  it('returns the hits array as records', async () => {
    let calledWith = '';
    const result = await fetchHnHits(async (url) => {
      calledWith = url;
      return { ok: true, status: 200, json: async () => ({ hits: [{ objectID: '1', title: 'Hello' }] }) };
    });
    expect(calledWith).toBe(HN_ALGOLIA_URL);
    expect(result).toEqual({ ok: true, records: [{ objectID: '1', title: 'Hello' }] });
  });

  it('reports HTTP failures', async () => {
    const result = await fetchHnHits(async () => ({ ok: false, status: 503, json: async () => ({}) }));
    expect(result).toEqual({ ok: false, message: 'HN Algolia returned HTTP 503' });
  });

  it('reports a response without hits', async () => {
    const result = await fetchHnHits(async () => ({ ok: true, status: 200, json: async () => ({ items: [] }) }));
    expect(result).toEqual({ ok: false, message: 'HN Algolia response has no hits array' });
  });

  it('aborts and reports a timeout', async () => {
    const neverResolves = (_url: string, init?: { signal?: AbortSignal }) =>
      new Promise<never>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      });
    const result = await fetchHnHits(neverResolves, 20);
    expect(result).toEqual({ ok: false, message: 'HN Algolia fetch timed out after 0.02 s' });
  });

  it('times out even when the transport ignores the abort signal and the body stalls', async () => {
    const stalledBody = async () => ({ ok: true, status: 200, json: () => new Promise<unknown>(() => undefined) });
    const result = await fetchHnHits(stalledBody, 20);
    expect(result).toEqual({ ok: false, message: 'HN Algolia fetch timed out after 0.02 s' });
  });

  it('reports network failures', async () => {
    const result = await fetchHnHits(async () => {
      throw new Error('getaddrinfo ENOTFOUND');
    });
    expect(result).toEqual({ ok: false, message: 'HN Algolia fetch failed: getaddrinfo ENOTFOUND' });
  });
});

type FetchImpl = NonNullable<GitHubFetchOptions['fetchImpl']>;

function ghIssue(n: number, extra: { [key: string]: unknown } = {}): { [key: string]: unknown } {
  return {
    id: 9000 + n,
    number: n,
    title: 'Issue ' + n,
    state: 'open',
    labels: [{ name: 'Bug' }, { name: 'area/CLI' }],
    comments: 2,
    user: { login: 'octo' },
    assignee: null,
    reactions: { total_count: 3 },
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-02T00:00:00Z',
    html_url: 'https://github.com/acme/app/issues/' + n,
    ...extra,
  };
}

function respond(body: unknown, status = 200): FetchImpl {
  return async () => ({ ok: status >= 200 && status < 300, status, json: async () => body, headers: { get: () => null } });
}

describe('fetchGitHubIssues', () => {
  beforeEach(() => clearGitHubCache());

  it('rejects slugs that are not owner/repo without fetching', async () => {
    let called = false;
    const result = await fetchGitHubIssues('not a repo', { fetchImpl: async () => ((called = true), { ok: true, status: 200, json: async () => [] }) });
    expect(result.ok).toBe(false);
    expect(called).toBe(false);
  });

  it('requests the issues endpoint with the GitHub media type, drops pull requests, and normalizes records', async () => {
    const seen: { url: string; accept?: string }[] = [];
    const fetchImpl: FetchImpl = async (url, init) => {
      seen.push({ url, accept: init?.headers?.Accept });
      return { ok: true, status: 200, json: async () => [ghIssue(1), ghIssue(2, { pull_request: { url: 'x' } }), ghIssue(3, { comments: 12, labels: [{ name: 'security' }] })] };
    };
    const result = await fetchGitHubIssues('acme/app', { fetchImpl, now: () => 42 });
    expect(seen).toEqual([{ url: 'https://api.github.com/repos/acme/app/issues?state=open&sort=updated&direction=desc&per_page=100', accept: 'application/vnd.github+json' }]);
    if (!result.ok) throw new Error(result.message);
    expect(result.cached).toBe(false);
    expect(result.records.map((r) => r.number)).toEqual([1, 3]);
    expect(result.records[0]).toEqual({
      id: 9001,
      number: 1,
      title: 'Issue 1',
      state: 'open',
      labels: ['bug', 'area/cli'],
      priority: 3,
      comments: 2,
      reactions: 3,
      user: { login: 'octo' },
      author: 'octo',
      assignee: null,
      team: null,
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-02T00:00:00Z',
      url: 'https://github.com/acme/app/issues/1',
      repo: 'acme/app',
    });
    // security tier 4, plus one for a busy thread
    expect(result.records[1]?.priority).toBe(5);
  });

  it('feeds the GitHub triage pipe so the bug filter returns ranked live issues including prefixed bug labels', async () => {
    const result = await fetchGitHubIssues('vitejs/vite', {
      fetchImpl: respond([
        ghIssue(1, { comments: 9 }),
        ghIssue(2, { labels: [{ name: 'docs' }] }),
        ghIssue(3, { labels: [{ name: 'p3-minor-bug' }], comments: 3 }),
      ]),
    });
    if (!result.ok) throw new Error(result.message);
    const graph = structuredClone(PRESETS[0]!.graph);
    const source = graph.nodes.find((n) => n.kind === 'source');
    if (source?.kind !== 'source') throw new Error('no source');
    source.config.records = result.records;
    const out = executePipe(graph, {}).output as { records: Record[] };
    expect(out.records.map((r) => r.number)).toEqual([1, 3]);
    expect(out.records[0]?.author).toBe('octo');
  });

  it('derives priority deterministically from labels and comments', () => {
    expect(derivePriority(['docs'], 0)).toBe(1);
    expect(derivePriority(['enhancement'], 0)).toBe(2);
    expect(derivePriority(['type: bug'], 0)).toBe(3);
    expect(derivePriority(['regression'], 0)).toBe(4);
    expect(derivePriority(['severity: critical'], 30)).toBe(5);
    expect(derivePriority(['bug'], 8)).toBe(4);
  });

  it('reports rate limits clearly and caches nothing', async () => {
    const limited = await fetchGitHubIssues('acme/app', { fetchImpl: respond({ message: 'API rate limit exceeded' }, 403) });
    expect(limited).toMatchObject({ ok: false });
    if (limited.ok) return;
    expect(limited.message).toMatch(/rate limit/i);
    expect(limited.message).toMatch(/403/);
    const retry = await fetchGitHubIssues('acme/app', { fetchImpl: respond([ghIssue(1)]) });
    expect(retry).toMatchObject({ ok: true, cached: false });
  });

  it('reuses the session cache for a repo, case-insensitively, unless refresh is set', async () => {
    let calls = 0;
    const fetchImpl: FetchImpl = async () => (calls++, { ok: true, status: 200, json: async () => [ghIssue(1)] });
    await fetchGitHubIssues('acme/app', { fetchImpl });
    const again = await fetchGitHubIssues('Acme/App', { fetchImpl });
    expect(again).toMatchObject({ ok: true, cached: true });
    expect(calls).toBe(1);
    await fetchGitHubIssues('acme/app', { fetchImpl, refresh: true });
    expect(calls).toBe(2);
  });

  it('times out a stalled request against the deadline', async () => {
    const stalled: FetchImpl = () => new Promise(() => undefined);
    const result = await fetchGitHubIssues('acme/app', { fetchImpl: stalled, timeoutMs: 20 });
    expect(result).toEqual({ ok: false, message: 'GitHub fetch timed out after 0.02 s' });
  });
});

describe('live GitHub feed in the store', () => {
  beforeEach(() => clearGitHubCache());

  it('marks the source live, then cached, and resets to the bundled records', async () => {
    const store = createStudioStore();
    const bundled = store.getState().graph.nodes.find((n) => n.id === 'issues');
    const fetchIssues = (repo: string, opts?: GitHubFetchOptions) => fetchGitHubIssues(repo, { ...opts, fetchImpl: respond([ghIssue(7)]) });
    await fetchGitHubLive(store, 'issues', 'acme/app', { fetchIssues });
    expect(store.getState().sourceFeeds.issues).toMatchObject({ mode: 'live', label: 'acme/app', loading: false });
    await fetchGitHubLive(store, 'issues', 'acme/app', { fetchIssues });
    expect(store.getState().sourceFeeds.issues?.mode).toBe('cached');
    store.dispatch({ type: 'resetSourceFeed', nodeId: 'issues' });
    expect(store.getState().sourceFeeds.issues).toBeUndefined();
    const restored = store.getState().graph.nodes.find((n) => n.id === 'issues');
    expect(restored?.kind === 'source' && bundled?.kind === 'source' ? restored.config.records : null).toBe(bundled?.kind === 'source' ? bundled.config.records : undefined);
  });

  it('keeps the existing records and shows the error when the fetch fails', async () => {
    const store = createStudioStore();
    const before = store.getState().graph;
    await fetchGitHubLive(store, 'issues', 'acme/app', { fetchIssues: (repo, opts) => fetchGitHubIssues(repo, { ...opts, fetchImpl: respond({}, 429) }) });
    expect(store.getState().graph).toBe(before);
    expect(store.getState().sourceFeeds.issues).toMatchObject({ mode: 'bundled', loading: false });
    expect(store.getState().sourceFeeds.issues?.error).toMatch(/rate limit/i);
  });

  it('aborts an in-flight fetch when the preset changes and ignores its answer', async () => {
    const store = createStudioStore();
    let aborted = false;
    const hanging: FetchImpl = (_url, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          aborted = true;
          reject(new Error('aborted'));
        });
      });
    const pending = fetchGitHubLive(store, 'issues', 'acme/app', { fetchIssues: (repo, opts) => fetchGitHubIssues(repo, { ...opts, fetchImpl: hanging }) });
    expect(store.getState().sourceFeeds.issues?.loading).toBe(true);
    store.dispatch({ type: 'loadPreset', id: 'cve-advisory-digest' });
    await pending;
    expect(aborted).toBe(true);
    expect(store.getState().graph.id).toBe('cve-advisory-digest');
    expect(store.getState().sourceFeeds).toEqual({});
  });

  it('supersedes an older fetch for the same node', async () => {
    const store = createStudioStore();
    let release: () => void = () => undefined;
    const slow: FetchImpl = (_url, init) =>
      new Promise((resolve, reject) => {
        release = () => resolve({ ok: true, status: 200, json: async () => [ghIssue(1)] });
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      });
    const first = fetchGitHubLive(store, 'issues', 'old/repo', { fetchIssues: (repo, opts) => fetchGitHubIssues(repo, { ...opts, fetchImpl: slow }) });
    const second = fetchGitHubLive(store, 'issues', 'new/repo', { fetchIssues: (repo, opts) => fetchGitHubIssues(repo, { ...opts, fetchImpl: respond([ghIssue(2)]) }) });
    release();
    await Promise.all([first, second]);
    expect(store.getState().sourceFeeds.issues).toMatchObject({ mode: 'live', label: 'new/repo', error: null });
  });
});
describe('Yahoo! Pipes import', () => {
  const classic = CLASSIC_2008_YAHOO_PIPE_JSON;
  const working = (JSON.parse(JSON.parse(classic).PIPE.working) as { modules: unknown[]; wires: unknown[] });

  it('detects both the PIPE.working envelope and a bare { modules, wires } graph', () => {
    expect(looksLikeYahooPipe(classic)).toBe(true);
    expect(looksLikeYahooPipe(JSON.stringify(working))).toBe(true);
    expect(looksLikePipe(classic, 'old.json')).toBe(true);
    expect(looksLikeYahooPipe('[{"a":1}]')).toBe(false);
  });

  it('resurrects the envelope with seed records, two-row framing, and the legacy JSON', () => {
    const result = importPipeText(classic, 'old.json', { seedRecords: hnSampleRecords() });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.errors).toEqual([]);
    expect(result.yahoo?.report.format).toBe('pipe-info');
    expect(result.yahoo?.report.sourceUrls).toEqual(['http://news.ycombinator.com/rss', 'http://www.reddit.com/r/programming/.rss']);
    expect(JSON.parse(result.yahoo?.legacyJson ?? '')).toEqual(working);
    const flowRows = new Set(result.graph.nodes.filter((n) => n.kind !== 'param').map((n) => n.position?.y));
    expect(flowRows.size).toBe(2);
    const output = executePipe(result.graph).output as { records?: Record[] } | Record[];
    expect((Array.isArray(output) ? output : output.records ?? []).length).toBe(10);
  });

  it('frames a bare working graph the same way', () => {
    const result = importPipeText(JSON.stringify(working), 'working.json');
    expect(result.ok && result.yahoo?.report.format).toBe('working');
  });

  it('auto-imports Yahoo! JSON through importPipe and importJson, then clears on preset or native import', () => {
    const store = createStudioStore();
    store.dispatch({ type: 'importPipe', text: classic, fileName: 'old.json' });
    let state = store.getState();
    expect(state.resurrection?.fileName).toBe('old.json');
    expect(state.resurrection?.graphId).toBe(state.graph.id);
    expect(state.validationErrors).toEqual([]);
    expect(state.selection).toBeNull();
    expect(state.notice?.message).toBe('Resurrected 8 Yahoo! Pipes modules into HEXPIPES');
    expect(state.notice?.tone).toBe('success');
    const source = state.graph.nodes.find((n) => n.kind === 'source');
    expect(source?.kind === 'source' && source.config.records.length).toBe(32);

    store.dispatch({ type: 'loadPreset', id: 'cve-advisory-digest' });
    expect(store.getState().resurrection).toBeNull();

    const fit = store.getState().fitRequest;
    store.dispatch({ type: 'importJson', text: JSON.stringify(working), fileName: 'bare.json' });
    state = store.getState();
    expect(state.resurrection?.report.format).toBe('working');
    expect(state.fitRequest).toBe(fit + 1);

    store.dispatch({ type: 'importPipe', text: serializePipe(PRESETS[0]!.graph), fileName: 'native.hexpipe.json' });
    expect(store.getState().resurrection).toBeNull();
  });

  it('resurrects the bundled 2008 pipe in one action', () => {
    const store = createStudioStore();
    store.dispatch({ type: 'resurrectYahooPipe' });
    const state = store.getState();
    expect(state.graph.id).toBe('TechFeedAggregator2008');
    expect(state.presetId).toBeNull();
    expect(state.validationErrors).toEqual([]);
    expect(state.resurrection?.report.warnings).toEqual([]);
  });
});
