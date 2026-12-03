// Host wrapper: validates, then runs the pure runner with a monotonic clock.
import type { ExecutionResult, PipeGraph, RuntimeParams } from "./types.js";
import { validateGraph } from "./validate.js";
import { runPipe } from "./runner.js";

function monotonicClock(): (() => number) | undefined {
  const perf = (globalThis as { performance?: { now(): number } }).performance;
  return perf && typeof perf.now === "function" ? () => perf.now() : undefined;
}

/**
 * Validates and executes a pipe. Never throws. Invalid graphs (cycles
 * included) return `{ output: null, errors, order: [], nodeTraces: {}, edgeTraces: {} }`.
 */
export function executePipe(graph: PipeGraph, params: RuntimeParams = {}): ExecutionResult {
  try {
    const errors = validateGraph(graph);
    if (errors.length > 0) return { output: null, errors, order: [], nodeTraces: {}, edgeTraces: {} };
    return runPipe(graph, params, monotonicClock());
  } catch (error) {
    return {
      output: null,
      errors: [{ code: "NODE_RUNTIME_ERROR", message: error instanceof Error ? error.message : String(error) }],
      order: [],
      nodeTraces: {},
      edgeTraces: {},
    };
  }
}
