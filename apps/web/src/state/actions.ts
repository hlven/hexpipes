// Async and derived operations layered on top of the pure reducer.
import { compileStandaloneMcpServer } from '@hexpipes/engine';
import type { CompileResult } from '@hexpipes/engine';
import { fetchGitHubIssues, fetchHnHits } from '../io/liveFetch';
import { runCompiled, verifyParity } from '../parity/runCompiled';
import type { CompiledRunner } from '../parity/runCompiled';
import { liveParams, targetSourceId } from './store';
import type { StudioStore } from './store';

/** Returns the compiled artifact for the current graph, compiling once per graph revision. */
export function ensureArtifact(store: StudioStore): CompileResult {
  const cached = store.getState().artifact;
  if (cached) return cached;
  const artifact = compileStandaloneMcpServer(store.getState().graph);
  store.dispatch({ type: 'setArtifact', artifact });
  return artifact;
}

/**
 * Compiles the current graph, loads the compiled runner as a module, runs it
 * with the current params, and records whether its errors and output match executePipe.
 */
export async function runParity(store: StudioStore, runner: CompiledRunner = runCompiled): Promise<void> {
  const compiled = ensureArtifact(store);
  const started = store.getState();
  if (!compiled.ok) {
    const first = compiled.errors[0];
    store.dispatch({
      type: 'setParity',
      parity: { status: 'unavailable', message: first ? first.code + ': ' + first.message : 'Pipe is invalid' },
    });
    return;
  }
  if (started.lastResult.errors.length > 0) {
    const first = started.lastResult.errors[0];
    store.dispatch({ type: 'setParity', parity: { status: 'unavailable', message: first ? first.message : 'Pipe failed to run' } });
    return;
  }
  store.dispatch({ type: 'setParity', parity: { status: 'running' } });
  try {
    const report = await verifyParity(compiled.artifact, started.lastResult, liveParams(started.graph, started.params), runner);
    // Drop the answer if the graph or params changed while the module loaded.
    if (store.getState().runRevision !== started.runRevision) return;
    store.dispatch({
      type: 'setParity',
      parity: report.parity
        ? { status: 'verified', outputHash: report.outputHash }
        : { status: 'failed', firstDifferingPath: report.firstDifferingPath || '(root)' },
    });
  } catch (error) {
    if (store.getState().runRevision !== started.runRevision) return;
    store.dispatch({
      type: 'setParity',
      parity: { status: 'unavailable', message: error instanceof Error ? error.message : String(error) },
    });
  }
}

type FetchHits = typeof fetchHnHits;

type FetchIssues = typeof fetchGitHubIssues;

// One in-flight GitHub fetch per store; a new fetch or a pipe switch aborts the old one.
const inflight = new WeakMap<StudioStore, AbortController>();

/**
 * Fetches live issues for `repo` into the source node `nodeId`. The request is
 * aborted when another fetch starts or the pipe is replaced (preset switch or
 * pipe import), and its late answer is ignored by request id.
 */
export async function fetchGitHubLive(
  store: StudioStore,
  nodeId: string,
  repo: string,
  options: { refresh?: boolean; fetchIssues?: FetchIssues } = {},
): Promise<void> {
  inflight.get(store)?.abort();
  const controller = new AbortController();
  inflight.set(store, controller);
  const epoch = store.getState().feedEpoch;
  const requestId = store.getState().feedSeq + 1;
  store.dispatch({ type: 'githubFetchStart', nodeId, repo: repo.trim(), requestId });
  const unsubscribe = store.subscribe(() => {
    if (store.getState().feedEpoch !== epoch) controller.abort();
  });
  try {
    const result = await (options.fetchIssues ?? fetchGitHubIssues)(repo, { signal: controller.signal, refresh: options.refresh });
    if (store.getState().feedEpoch !== epoch) return;
    if (result.ok) {
      store.dispatch({ type: 'githubFetchSuccess', nodeId, requestId, repo: result.repo, records: result.records, cached: result.cached, fetchedAt: result.fetchedAt });
    } else {
      store.dispatch({ type: 'githubFetchFailure', nodeId, requestId, message: result.message, silent: result.aborted === true });
    }
  } finally {
    unsubscribe();
    if (inflight.get(store) === controller) inflight.delete(store);
  }
}

/** Turns the live HN Algolia fetch on (fetching into the target source node) or off. */
export async function setLiveFetch(store: StudioStore, enabled: boolean, fetchHits: FetchHits = fetchHnHits): Promise<void> {
  if (!enabled) {
    store.dispatch({ type: 'liveFetchOff' });
    return;
  }
  const nodeId = targetSourceId(store.getState());
  if (!nodeId) {
    store.dispatch({ type: 'notify', tone: 'error', message: 'Add a source node before fetching live data' });
    return;
  }
  store.dispatch({ type: 'liveFetchStart', nodeId });
  const result = await fetchHits();
  if (!store.getState().liveFetch.enabled) return;
  if (result.ok) store.dispatch({ type: 'liveFetchSuccess', records: result.records });
  else store.dispatch({ type: 'liveFetchFailure', message: result.message });
}
