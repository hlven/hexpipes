// Tool handlers for the workspace MCP server. Every graph operation goes
// through @hexpipes/engine; these functions only load pipes and shape results.
// Failures come back as `{ isError: true }` results, never as exceptions.
import {
  compileStandaloneMcpServer,
  deriveInputSchema,
  deserializePipe,
  executePipe,
  kahnSort,
  validateGraph,
} from "@hexpipes/engine";
import type {
  Json,
  JsonSchemaObject,
  ParamNode,
  PipeEdge,
  PipeGraph,
  PipeNode,
  RuntimeParams,
  ValidationError,
} from "@hexpipes/engine";
import type { PipeRegistry } from "./pipes.js";
import { PipeRegistryError } from "./pipes.js";

/** Names of the tools the workspace server registers, in registration order. */
export const TOOL_NAMES = ["list_pipes", "inspect_pipe", "run_pipe", "validate_pipe", "compile_pipe_to_mcp"] as const;
export type ToolName = (typeof TOOL_NAMES)[number];

export type ToolResult<T> = { isError: false; value: T } | { isError: true; message: string };

function ok<T>(value: T): ToolResult<T> {
  return { isError: false, value };
}

function fail<T>(message: string): ToolResult<T> {
  return { isError: true, message };
}

function formatErrors(errors: ValidationError[]): string {
  return errors.map((e) => e.code + ": " + e.message).join("\n");
}

function paramNames(graph: PipeGraph): string[] {
  return graph.nodes
    .filter((n): n is ParamNode => n.kind === "param")
    .map((n) => n.config.name)
    .sort();
}

// ---------------------------------------------------------------- list_pipes

export type PipeListing = { id: string; name: string; description: string; paramNames: string[] };
export type ListPipesValue = { pipes: PipeListing[]; loadErrors: { id: string; message: string }[] };

export async function listPipes(registry: PipeRegistry): Promise<ToolResult<ListPipesValue>> {
  const pipes: PipeListing[] = [];
  const loadErrors: { id: string; message: string }[] = [];
  let ids: string[];
  try {
    ids = await registry.listIds();
  } catch (error) {
    if (error instanceof PipeRegistryError) return fail(error.message);
    throw error;
  }
  for (const id of ids) {
    const loaded = await registry.load(id);
    if (!loaded.ok) {
      loadErrors.push({ id, message: loaded.message });
      continue;
    }
    const g = loaded.graph;
    pipes.push({ id: g.id, name: g.name, description: g.description, paramNames: paramNames(g) });
  }
  pipes.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return ok({ pipes, loadErrors });
}

// ---------------------------------------------------------------- inspect_pipe

export type InspectPipeValue = {
  id: string;
  name: string;
  description: string;
  nodes: PipeNode[];
  edges: PipeEdge[];
  order: string[];
  inputSchema: JsonSchemaObject;
  validationErrors: ValidationError[];
};

export async function inspectPipe(registry: PipeRegistry, id: unknown): Promise<ToolResult<InspectPipeValue>> {
  const loaded = await registry.load(id);
  if (!loaded.ok) return fail(loaded.message);
  const g = loaded.graph;
  const validationErrors = validateGraph(g);
  return ok({
    id: g.id,
    name: g.name,
    description: g.description,
    nodes: g.nodes,
    edges: g.edges,
    order: validationErrors.length === 0 ? kahnSort(g) : [],
    inputSchema: deriveInputSchema(g),
    validationErrors,
  });
}

// ---------------------------------------------------------------- run_pipe

export type NodeSummary = { inCount: number; outCount: number; droppedCount: number };
export type RunPipeValue = {
  id: string;
  output: Json | null;
  order: string[];
  nodeSummary: { [nodeId: string]: NodeSummary };
};

export async function runPipe(
  registry: PipeRegistry,
  id: unknown,
  params: RuntimeParams = {},
): Promise<ToolResult<RunPipeValue>> {
  const loaded = await registry.load(id);
  if (!loaded.ok) return fail(loaded.message);
  const result = executePipe(loaded.graph, params);
  if (result.errors.length > 0) return fail(formatErrors(result.errors));
  const nodeSummary: { [nodeId: string]: NodeSummary } = {};
  for (const nodeId of result.order) {
    const trace = result.nodeTraces[nodeId];
    if (!trace) continue;
    nodeSummary[nodeId] = { inCount: trace.inCount, outCount: trace.outCount, droppedCount: trace.droppedCount };
  }
  return ok({ id: loaded.graph.id, output: result.output, order: result.order, nodeSummary });
}

// ---------------------------------------------------------------- validate_pipe

export type ValidatePipeInput = { id?: string; graph?: string | { [key: string]: unknown } };
export type ValidatePipeValue = { id: string | null; valid: boolean; errors: ValidationError[] };

export async function validatePipe(
  registry: PipeRegistry,
  input: ValidatePipeInput,
): Promise<ToolResult<ValidatePipeValue>> {
  const hasId = input.id !== undefined;
  const hasGraph = input.graph !== undefined;
  if (hasId === hasGraph) return fail("Provide exactly one of `id` or `graph`.");
  let graph: PipeGraph;
  if (hasId) {
    const loaded = await registry.load(input.id);
    if (!loaded.ok) return fail(loaded.message);
    graph = loaded.graph;
  } else {
    const text = typeof input.graph === "string" ? input.graph : JSON.stringify(input.graph);
    const parsed = deserializePipe(text);
    if (!parsed.ok) return fail(parsed.error.code + ": " + parsed.error.message);
    graph = parsed.graph;
  }
  const errors = validateGraph(graph);
  const graphId: unknown = (graph as { id?: unknown }).id;
  return ok({ id: typeof graphId === "string" ? graphId : null, valid: errors.length === 0, errors });
}

// ---------------------------------------------------------------- compile_pipe_to_mcp

export type CompilePipeValue = {
  id: string;
  toolName: string;
  inputSchema: JsonSchemaObject;
  /** Export_Bundle files in zip order: path and full contents. */
  files: { path: string; contents: string }[];
};

export async function compilePipeToMcp(registry: PipeRegistry, id: unknown): Promise<ToolResult<CompilePipeValue>> {
  const loaded = await registry.load(id);
  if (!loaded.ok) return fail(loaded.message);
  const compiled = compileStandaloneMcpServer(loaded.graph);
  if (!compiled.ok) return fail(formatErrors(compiled.errors));
  const { artifact } = compiled;
  return ok({
    id: loaded.graph.id,
    toolName: artifact.toolName,
    inputSchema: artifact.inputSchema,
    files: artifact.zipManifest.map((f) => ({ path: f.path, contents: f.contents })),
  });
}
