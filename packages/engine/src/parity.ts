// Parity helpers: compare in-process execution with the compiled runner.
import type { Json, ParityReport, PipeGraph, RuntimeParams } from "./types.js";
import { compareStrings, deepEqual, hashJson, isPlainObject } from "./json.js";
import { executePipe } from "./execute.js";
import {
  GRAPH_BEGIN_MARKER,
  GRAPH_END_MARKER,
  PROTOCOL_BEGIN_MARKER,
  PROTOCOL_END_MARKER,
  RUNNER_BEGIN_MARKER,
  RUNNER_END_MARKER,
} from "./compile.js";

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Returns the block from the `begin` marker line through the `end` marker line.
 * Markers only count as complete standalone lines, so marker text inside graph
 * JSON string data (always on a line with other characters) cannot match.
 */
function sliceBetween(source: string, begin: string, end: string): string {
  const beginLine = new RegExp("(?:^|\\r?\\n)" + escapeRegExp(begin) + "(?=\\r?\\n|$)");
  const endLine = new RegExp("\\r?\\n" + escapeRegExp(end) + "(?=\\r?\\n|$)");
  const beginMatch = beginLine.exec(source);
  if (!beginMatch) throw new Error("Compiled server is missing the " + begin + " block");
  const start = beginMatch.index + beginMatch[0].length - begin.length;
  const rest = source.slice(start + begin.length);
  const endMatch = endLine.exec(rest);
  if (!endMatch) throw new Error("Compiled server is missing the " + end + " marker");
  return source.slice(start, start + begin.length + endMatch.index + endMatch[0].length);
}

/**
 * Returns browser-safe ESM text holding only the embedded GRAPH and runner
 * blocks of a compiled `<pipe-id>-mcp.mjs`, exporting `{ runPipe, GRAPH }`.
 * It has no `node:` imports and no stdio code. Throws if the markers are
 * missing. (The full compiled file is also importable as-is; this is the
 * minimal subset.)
 */
export function extractRunnerModule(standaloneSource: string): string {
  const source = standaloneSource.replace(/\r\n?/g, "\n");
  return [
    "// Runner module extracted from a HEXPIPES standalone MCP server.",
    sliceBetween(source, GRAPH_BEGIN_MARKER, GRAPH_END_MARKER),
    sliceBetween(source, RUNNER_BEGIN_MARKER, RUNNER_END_MARKER),
    "export { runPipe, GRAPH };",
    "",
  ].join("\n");
}

/** Throws if a code block (runner or protocol, never graph data) touches Node APIs. */
function assertBrowserSafe(block: string, label: string): void {
  if (/["'`]node:/.test(block) || /\bprocess\b/.test(block)) {
    throw new Error("Compiled server " + label + " block references process or node: modules");
  }
}

/**
 * Returns browser-safe ESM text holding the GRAPH, runner, and PROTOCOL blocks
 * of a compiled `<pipe-id>-mcp.mjs`, exporting
 * `{ runPipe, GRAPH, TOOL_NAME, INPUT_SCHEMA, handleMcpMessage, resetMcpSession }`.
 * `handleMcpMessage` is the same code the stdio loop calls, so an in-browser
 * console replays the exact JSON-RPC behavior of `node <pipe-id>-mcp.mjs`.
 * Throws if a marker is missing or a code block references `process`/`node:`.
 */
export function extractMcpSessionModule(standaloneSource: string): string {
  const source = standaloneSource.replace(/\r\n?/g, "\n");
  const runner = sliceBetween(source, RUNNER_BEGIN_MARKER, RUNNER_END_MARKER);
  const protocol = sliceBetween(source, PROTOCOL_BEGIN_MARKER, PROTOCOL_END_MARKER);
  assertBrowserSafe(runner, "runner");
  assertBrowserSafe(protocol, "protocol");
  return [
    "// MCP session module extracted from a HEXPIPES standalone MCP server.",
    sliceBetween(source, GRAPH_BEGIN_MARKER, GRAPH_END_MARKER),
    runner,
    protocol,
    "export { runPipe, GRAPH, TOOL_NAME, INPUT_SCHEMA, handleMcpMessage, resetMcpSession };",
    "",
  ].join("\n");
}

function escapePointer(segment: string): string {
  return segment.replace(/~/g, "~0").replace(/\//g, "~1");
}

/** JSON-pointer path of the first difference, or null when equal. Root is "". */
function firstDifference(a: unknown, b: unknown, path: string): string | null {
  if (Array.isArray(a) && Array.isArray(b)) {
    const shared = Math.min(a.length, b.length);
    for (let i = 0; i < shared; i++) {
      const diff = firstDifference(a[i], b[i], path + "/" + i);
      if (diff !== null) return diff;
    }
    return a.length === b.length ? null : path + "/" + shared;
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const keys = new Set<string>();
    for (const key of Object.keys(a)) if (a[key] !== undefined) keys.add(key);
    for (const key of Object.keys(b)) if (b[key] !== undefined) keys.add(key);
    for (const key of [...keys].sort(compareStrings)) {
      const hasA = Object.prototype.hasOwnProperty.call(a, key) && a[key] !== undefined;
      const hasB = Object.prototype.hasOwnProperty.call(b, key) && b[key] !== undefined;
      if (hasA !== hasB) return path + "/" + escapePointer(key);
      const diff = firstDifference(a[key], b[key], path + "/" + escapePointer(key));
      if (diff !== null) return diff;
    }
    return null;
  }
  return deepEqual(a, b) ? null : path;
}

/**
 * `{ parity: true, outputHash }` when Deep_Equal, otherwise
 * `{ parity: false, firstDifferingPath }` as a JSON pointer ("" is the root).
 */
export function compareOutputs(expected: unknown, actual: unknown): ParityReport {
  const diff = firstDifference(expected, actual, "");
  if (diff === null) return { parity: true, outputHash: hashJson(expected) };
  return { parity: false, firstDifferingPath: diff };
}

/**
 * Runs `executePipe(graph, params)` and compares its output with the output
 * the host obtained from the compiled runner. The engine never loads generated
 * code itself; the host (Studio, tests) imports the module and passes the result.
 */
export function parityCheck(graph: PipeGraph, params: RuntimeParams, compiledOutput: Json | null): ParityReport {
  return compareOutputs(executePipe(graph, params).output, compiledOutput);
}
