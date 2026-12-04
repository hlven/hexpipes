// Loads the compiled standalone runner as a real ES module from a Blob URL and
// runs it in the browser. No string-to-code evaluation is involved: the module
// loader parses the exact bytes the exported <pipe-id>-mcp.mjs carries.
import { compareOutputs, extractRunnerModule } from '@hexpipes/engine';
import type { CompiledMcpArtifact, ExecutionResult, Json, ParityReport, PipeGraph, RuntimeParams } from '@hexpipes/engine';

type CompiledRunnerModule = {
  runPipe: (graph: PipeGraph, params: RuntimeParams) => ExecutionResult;
  GRAPH: PipeGraph;
};

function isRunnerModule(value: unknown): value is CompiledRunnerModule {
  const mod = value as { runPipe?: unknown; GRAPH?: unknown } | null;
  return !!mod && typeof mod.runPipe === 'function' && typeof mod.GRAPH === 'object' && mod.GRAPH !== null;
}

/** Runs the compiled runner embedded in `artifact` and returns its output. */
export async function runCompiledOutput(artifact: CompiledMcpArtifact, params: RuntimeParams): Promise<Json | null> {
  const moduleText = extractRunnerModule(artifact.files.standaloneServer.contents);
  const url = URL.createObjectURL(new Blob([moduleText], { type: 'text/javascript' }));
  try {
    const loaded: unknown = await import(/* @vite-ignore */ url);
    if (!isRunnerModule(loaded)) throw new Error('Compiled module does not export runPipe and GRAPH');
    const result = loaded.runPipe(loaded.GRAPH, params);
    if (result.errors.length > 0) throw new Error(result.errors.map((e) => e.code + ': ' + e.message).join('; '));
    return result.output;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export type CompiledRunner = (artifact: CompiledMcpArtifact, params: RuntimeParams) => Promise<Json | null>;

/** Compares the browser executor output with the compiled runner output for the same params. */
export async function verifyParity(
  artifact: CompiledMcpArtifact,
  expected: Json | null,
  params: RuntimeParams,
  runner: CompiledRunner = runCompiledOutput,
): Promise<ParityReport> {
  const actual = await runner(artifact, params);
  return compareOutputs(expected, actual);
}
