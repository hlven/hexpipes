// The pure evaluation core. This file and its imports are bundled verbatim
// into RUNNER_SOURCE and embedded in every exported standalone MCP server, so
// the browser and `kiro-cli` run the same code. Rules for this file and every
// module it imports: no I/O, no timers, no globals, no clock (one may be
// injected), and top-level names unique across the bundle.
import type {
  EdgeTrace,
  ExecutionResult,
  FilterNode,
  GroupNode,
  Json,
  NodeTrace,
  OutputNode,
  ParamNode,
  PipeEdge,
  PipeGraph,
  PipeNode,
  Record,
  RecordStream,
  RuntimeParams,
  SortNode,
  TransformNode,
  DedupeNode,
  ValidationError,
} from "./types.js";
import { SAMPLE_SIZE } from "./types.js";
import { assignKey, compareStrings, isPlainObject } from "./json.js";
import { detectCycle, formatCycleMessage, kahnSort } from "./topo.js";
import { RegexCache } from "./predicate.js";
import { resolveNodeConfig } from "./interpolate.js";
import { checkNodeConfig } from "./config.js";
import { filterRecords } from "./operators/filter.js";
import { transformRecords } from "./operators/transform.js";
import { dedupeRecords } from "./operators/dedupe.js";
import { sortRecords } from "./operators/sort.js";
import { groupRecords } from "./operators/group.js";
import { unionRecords } from "./operators/union.js";
import { buildOutput } from "./operators/output.js";

function runnerFailure(errors: ValidationError[]): ExecutionResult {
  return { output: null, order: [], nodeTraces: {}, edgeTraces: {}, errors };
}

function runnerDescribe(value: unknown): string {
  if (typeof value === "string") return JSON.stringify(value);
  if (value === null) return "null";
  if (Array.isArray(value)) return "an array";
  return typeof value === "object" ? "an object" : String(value);
}

/**
 * Resolves every param from runtime values or its default, in name order.
 * Returns type and enum mismatches naming the parameter.
 */
function runnerResolveParams(
  params: ParamNode[],
  supplied: { [key: string]: unknown },
): { values: RuntimeParams; errors: ValidationError[] } {
  const values: RuntimeParams = {};
  const errors: ValidationError[] = [];
  const sorted = params.slice().sort((a, b) => compareStrings(a.config.name, b.config.name));
  for (const param of sorted) {
    const { name, type } = param.config;
    const has = Object.prototype.hasOwnProperty.call(supplied, name) && supplied[name] !== undefined;
    const value = has ? supplied[name] : param.config.default;
    const typeOk = typeof value === type && (type !== "number" || Number.isFinite(value as number));
    if (!typeOk) {
      errors.push({
        code: "PARAM_TYPE_MISMATCH",
        message: "Parameter \"" + name + "\" must be a " + type + "; received " + runnerDescribe(value),
        nodeId: param.id,
      });
      continue;
    }
    const allowed = param.config.enum;
    if (allowed && !allowed.includes(value as string | number | boolean)) {
      errors.push({
        code: "PARAM_ENUM_MISMATCH",
        message:
          "Parameter \"" + name + "\" must be one of " + allowed.map((v) => JSON.stringify(v)).join(", ") +
          "; received " + runnerDescribe(value),
        nodeId: param.id,
      });
      continue;
    }
    assignKey(values, name, value as string | number | boolean);
  }
  return { values, errors };
}

function runnerEvaluate(
  node: PipeNode,
  inputs: { edgeId: string; records: RecordStream }[],
  wired: RuntimeParams,
  regexCache: RegexCache,
): { records: RecordStream; payload?: Json } {
  const input = inputs.length === 1 ? (inputs[0] as { records: RecordStream }).records : unionRecords(inputs);
  switch (node.kind) {
    case "source":
      return { records: node.config.records };
    case "param":
      return { records: [] };
    case "filter":
      return { records: filterRecords(input, (node as FilterNode).config, regexCache) };
    case "transform":
      return { records: transformRecords(input, (node as TransformNode).config, wired) };
    case "dedupe":
      return { records: dedupeRecords(input, (node as DedupeNode).config) };
    case "sort":
      return { records: sortRecords(input, (node as SortNode).config) };
    case "group":
      return { records: groupRecords(input, (node as GroupNode).config) };
    case "union":
      return { records: unionRecords(inputs) };
    case "output":
      return { records: input, payload: buildOutput(input, (node as OutputNode).config) };
    default:
      throw new Error("Unknown node kind");
  }
}

/**
 * Runs a structurally valid graph (see validateGraph). Pure: the same graph and
 * params always give the same result. `durationMs` is 0 unless a monotonic
 * `clock` is injected. Never throws; operator failures become
 * NODE_RUNTIME_ERROR with the traces of nodes that completed before it.
 */
export function runPipe(graph: PipeGraph, params: RuntimeParams = {}, clock?: () => number): ExecutionResult {
  const supplied: { [key: string]: unknown } = isPlainObject(params) ? params : {};
  const paramNodes = graph.nodes.filter((n): n is ParamNode => n.kind === "param");
  const resolved = runnerResolveParams(paramNodes, supplied);
  if (resolved.errors.length > 0) return runnerFailure(resolved.errors);
  const values = resolved.values;

  const plan = kahnSort(graph);
  if (plan.length !== graph.nodes.length) {
    const cyclePath = detectCycle(graph) ?? [];
    return runnerFailure([{ code: "CYCLE_DETECTED", message: formatCycleMessage(cyclePath), cyclePath }]);
  }

  const nodeById = new Map<string, PipeNode>();
  for (const node of graph.nodes) nodeById.set(node.id, node);
  const incoming = new Map<string, PipeEdge[]>();
  for (const edge of graph.edges) {
    const list = incoming.get(edge.target);
    if (list) list.push(edge);
    else incoming.set(edge.target, [edge]);
  }

  const streams = new Map<string, RecordStream>();
  const nodeTraces: { [nodeId: string]: NodeTrace } = {};
  const order: string[] = [];
  const regexCache = new RegexCache();
  let output: Json | null = null;
  let failure: ValidationError | null = null;

  for (const id of plan) {
    const node = nodeById.get(id) as PipeNode;
    const edgesIn = (incoming.get(id) ?? []).slice().sort((a, b) => compareStrings(a.id, b.id));
    const inputs: { edgeId: string; records: RecordStream }[] = [];
    const wired: RuntimeParams = {};
    for (const edge of edgesIn) {
      const from = nodeById.get(edge.source) as PipeNode;
      if (from.kind === "param") {
        const name = from.config.name;
        assignKey(wired, name, values[name] as string | number | boolean);
      } else {
        inputs.push({ edgeId: edge.id, records: streams.get(edge.source) ?? [] });
      }
    }
    const inRecords: Record[] = [];
    for (const input of inputs) for (const record of input.records) inRecords.push(record);

    const started = clock ? clock() : 0;
    let result: { records: RecordStream; payload?: Json };
    try {
      const config = resolveNodeConfig(node, values);
      const live = { ...node, config } as PipeNode;
      const problem = node.kind === "source" || node.kind === "param" ? null : checkNodeConfig(live, false);
      if (problem) throw new Error(problem);
      result = runnerEvaluate(live, inputs, wired, regexCache);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      failure = { code: "NODE_RUNTIME_ERROR", message: "Node \"" + id + "\" failed: " + reason, nodeId: id };
      break;
    }
    const finished = clock ? clock() : 0;

    streams.set(id, result.records);
    if (result.payload !== undefined) output = result.payload;
    order.push(id);
    assignKey(nodeTraces, id, {
      nodeId: id,
      inCount: inRecords.length,
      outCount: result.records.length,
      droppedCount: Math.max(0, inRecords.length - result.records.length),
      durationMs: clock ? Math.max(0, finished - started) : 0,
      sampleIn: inRecords.slice(0, SAMPLE_SIZE),
      sampleOut: result.records.slice(0, SAMPLE_SIZE),
      records: result.records,
    });
  }

  const edgeTraces: { [edgeId: string]: EdgeTrace } = {};
  const sortedEdges = graph.edges.slice().sort((a, b) => compareStrings(a.id, b.id));
  for (const edge of sortedEdges) {
    const records = streams.get(edge.source);
    if (records === undefined) continue;
    const fromParam = (nodeById.get(edge.source) as PipeNode).kind === "param";
    const carried = fromParam ? [] : records;
    assignKey(edgeTraces, edge.id, { edgeId: edge.id, recordCount: carried.length, records: carried });
  }

  if (failure) return { output: null, order, nodeTraces, edgeTraces, errors: [failure] };
  return { output, order, nodeTraces, edgeTraces, errors: [] };
}
