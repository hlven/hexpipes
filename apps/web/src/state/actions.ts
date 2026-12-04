// Async and derived operations layered on top of the pure reducer.
import { compileStandaloneMcpServer } from '@hexpipes/engine';
import type { CompileResult } from '@hexpipes/engine';
import { fetchHnHits } from '../io/liveFetch';
import { runCompiledOutput, verifyParity } from '../parity/runCompiled';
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
 * with the current params, and records whether its output matches executePipe.
 */
export async function runParity(store: StudioStore, runner: CompiledRunner = runCompiledOutput): Promise<void> {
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
    const report = await verifyParity(compiled.artifact, started.lastResult.output, liveParams(started.graph, started.params), runner);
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
