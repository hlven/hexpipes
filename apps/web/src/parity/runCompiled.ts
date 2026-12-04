// Loads the compiled standalone runner as a real ES module from a Blob URL and
// runs it in the browser. No string-to-code evaluation is involved: the module
// loader parses the exact bytes the exported <pipe-id>-mcp.mjs carries.
import { compareOutputs, extractRunnerModule } from '@hexpipes/engine';
import type { CompiledMcpArtifact, ExecutionResult, Json, ParityReport, PipeGraph, RuntimeParams, ValidationError } from '@hexpipes/engine';

type CompiledRunnerModule = {
  runPipe: (graph: PipeGraph, params: RuntimeParams) => ExecutionResult;
  GRAPH: PipeGraph;
};

/** The parts of a run that parity compares: errors first, then output. */
export type ParityRun = { output: Json | null; errors: readonly ValidationError[] };

function isRunnerModule(value: unknown): value is CompiledRunnerModule {
  const mod = value as { runPipe?: unknown; GRAPH?: unknown } | null;
  return !!mod && typeof mod.runPipe === 'function' && typeof mod.GRAPH === 'object' && mod.GRAPH !== null;
}

/** Runs the compiled runner embedded in `artifact` and returns its output and errors. */
export async function runCompiled(artifact: CompiledMcpArtifact, params: RuntimeParams): Promise<ParityRun> {
  const moduleText = extractRunnerModule(artifact.files.standaloneServer.contents);
  const url = URL.createObjectURL(new Blob([moduleText], { type: 'text/javascript' }));
  try {
    const loaded: unknown = await import(/* @vite-ignore */ url);
    if (!isRunnerModule(loaded)) throw new Error('Compiled module does not export runPipe and GRAPH');
    const result = loaded.runPipe(loaded.GRAPH, params);
    return { output: result.output, errors: Array.isArray(result.errors) ? result.errors : [] };
  } finally {
    URL.revokeObjectURL(url);
  }
}

export type CompiledRunner = (artifact: CompiledMcpArtifact, params: RuntimeParams) => Promise<ParityRun>;

/** The comparable signature of an error list: code and location, in order. */
function errorSignature(errors: readonly ValidationError[]): Json {
  return errors.map((e) => {
    const sig: { [key: string]: Json } = { code: e.code };
    if (e.nodeId !== undefined) sig.nodeId = e.nodeId;
    if (e.edgeId !== undefined) sig.edgeId = e.edgeId;
    if (e.cyclePath !== undefined) sig.cyclePath = e.cyclePath;
    return sig;
  });
}

/**
 * Compares a browser run with a compiled run. Error lists must match first, so
 * an errored `null` output never passes for a valid `null` output; then the
 * outputs are compared value by value.
 */
export function compareRuns(expected: ParityRun, actual: ParityRun): ParityReport {
  const errors = compareOutputs(errorSignature(expected.errors), errorSignature(actual.errors));
  if (!errors.parity) return { parity: false, firstDifferingPath: '/errors' + errors.firstDifferingPath };
  return compareOutputs(expected.output, actual.output);
}

/** Runs the compiled runner with `params` and compares it with the browser executor's run. */
export async function verifyParity(
  artifact: CompiledMcpArtifact,
  expected: ParityRun,
  params: RuntimeParams,
  runner: CompiledRunner = runCompiled,
): Promise<ParityReport> {
  const actual = await runner(artifact, params);
  return compareRuns(expected, actual);
}
