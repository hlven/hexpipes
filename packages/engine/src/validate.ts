// validateGraph: structural rules in a fixed order, then cycle detection. Never throws.
import { NODE_KINDS } from "./types.js";
import type { PipeEdge, PipeGraph, PipeNode, ValidationError } from "./types.js";
import { compareStrings, isPlainObject } from "./json.js";
import { checkNodeConfig } from "./config.js";
import { collectParamRefs, nodeParamRefs } from "./interpolate.js";
import { compileRegexGuarded } from "./predicate.js";
import { detectCycle, formatCycleMessage } from "./topo.js";

/** Graph ids become file names and tool names, so they are restricted. */
export const GRAPH_ID_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;

const SINGLE_INPUT_KINDS: readonly string[] = ["filter", "transform", "dedupe", "sort", "group", "output"];

function byId<T extends { id: string }>(items: T[]): T[] {
  return items.slice().sort((a, b) => compareStrings(a.id, b.id));
}

/**
 * Returns every structural problem with the graph, or an empty list.
 * Rule order: graph shape -> UNKNOWN_NODE_KIND -> DUPLICATE_NODE_ID ->
 * DUPLICATE_EDGE_ID -> DANGLING_EDGE -> OUTPUT_COUNT -> INVALID_INPUT_PORT ->
 * INPUT_ARITY -> INVALID_CONFIG -> DUPLICATE_PARAM_NAME -> UNKNOWN_PARAM ->
 * INVALID_REGEX -> CYCLE_DETECTED.
 */
export function validateGraph(graph: PipeGraph): ValidationError[] {
  const errors: ValidationError[] = [];
  const raw: unknown = graph;
  if (!isPlainObject(raw)) {
    return [{ code: "INVALID_CONFIG", message: "graph must be a JSON object" }];
  }
  if (!Array.isArray(raw.nodes)) return [{ code: "INVALID_CONFIG", message: "graph.nodes must be an array" }];
  if (!Array.isArray(raw.edges)) return [{ code: "INVALID_CONFIG", message: "graph.edges must be an array" }];
  if (typeof raw.id !== "string" || !GRAPH_ID_PATTERN.test(raw.id)) {
    errors.push({
      code: "INVALID_CONFIG",
      message: "graph.id must be 1-128 characters of letters, digits, _, . or -, starting with a letter, digit, or _",
    });
  }
  if (typeof raw.name !== "string") errors.push({ code: "INVALID_CONFIG", message: "graph.name must be a string" });
  if (typeof raw.description !== "string") {
    errors.push({ code: "INVALID_CONFIG", message: "graph.description must be a string" });
  }

  // Entries that are not objects with string ids cannot be addressed by any other rule.
  const nodes: PipeNode[] = [];
  raw.nodes.forEach((node: unknown, index: number) => {
    if (isPlainObject(node) && typeof node.id === "string" && node.id.length > 0) nodes.push(node as PipeNode);
    else errors.push({ code: "INVALID_CONFIG", message: "graph.nodes[" + index + "] must be an object with a non-empty string id" });
  });
  const edges: PipeEdge[] = [];
  raw.edges.forEach((edge: unknown, index: number) => {
    const ok =
      isPlainObject(edge) &&
      typeof edge.id === "string" &&
      edge.id.length > 0 &&
      typeof edge.source === "string" &&
      typeof edge.target === "string";
    if (ok) edges.push(edge as PipeEdge);
    else {
      errors.push({
        code: "INVALID_CONFIG",
        message: "graph.edges[" + index + "] must be an object with string id, source, and target",
      });
    }
  });
  const sortedNodes = byId(nodes);
  const sortedEdges = byId(edges);

  // UNKNOWN_NODE_KIND
  const known = new Set<string>(NODE_KINDS);
  const kindKnown = (node: PipeNode): boolean => typeof node.kind === "string" && known.has(node.kind);
  for (const node of sortedNodes) {
    if (!kindKnown(node)) {
      errors.push({
        code: "UNKNOWN_NODE_KIND",
        message: "Node \"" + node.id + "\" has unknown kind " + JSON.stringify(node.kind ?? null),
        nodeId: node.id,
      });
    }
  }

  // DUPLICATE_NODE_ID / DUPLICATE_EDGE_ID
  const nodeIdCounts = new Map<string, number>();
  for (const node of sortedNodes) nodeIdCounts.set(node.id, (nodeIdCounts.get(node.id) ?? 0) + 1);
  for (const [id, count] of nodeIdCounts) {
    if (count > 1) errors.push({ code: "DUPLICATE_NODE_ID", message: "Node id \"" + id + "\" is used " + count + " times", nodeId: id });
  }
  const edgeIdCounts = new Map<string, number>();
  for (const edge of sortedEdges) edgeIdCounts.set(edge.id, (edgeIdCounts.get(edge.id) ?? 0) + 1);
  for (const [id, count] of edgeIdCounts) {
    if (count > 1) errors.push({ code: "DUPLICATE_EDGE_ID", message: "Edge id \"" + id + "\" is used " + count + " times", edgeId: id });
  }

  // First node per id wins for the remaining rules.
  const nodeById = new Map<string, PipeNode>();
  for (const node of nodes) if (!nodeById.has(node.id)) nodeById.set(node.id, node);

  // DANGLING_EDGE
  const liveEdges: PipeEdge[] = [];
  for (const edge of sortedEdges) {
    const missing = [edge.source, edge.target].filter((id) => !nodeById.has(id));
    if (missing.length > 0) {
      errors.push({
        code: "DANGLING_EDGE",
        message: "Edge \"" + edge.id + "\" references missing node " + missing.map((id) => "\"" + id + "\"").join(" and "),
        edgeId: edge.id,
      });
    } else {
      liveEdges.push(edge);
    }
  }

  // OUTPUT_COUNT
  const outputs = sortedNodes.filter((n) => n.kind === "output");
  if (outputs.length !== 1) {
    errors.push({ code: "OUTPUT_COUNT", message: "A pipe needs exactly one output node; found " + outputs.length });
  }

  // INVALID_INPUT_PORT
  for (const edge of liveEdges) {
    const target = nodeById.get(edge.target) as PipeNode;
    if (target.kind === "source" || target.kind === "param") {
      errors.push({
        code: "INVALID_INPUT_PORT",
        message: "Edge \"" + edge.id + "\" targets " + target.kind + " node \"" + target.id + "\", which has no input port",
        edgeId: edge.id,
      });
    }
  }

  // INPUT_ARITY (param edges carry values, not records)
  const recordInputs = new Map<string, number>();
  for (const edge of liveEdges) {
    if ((nodeById.get(edge.source) as PipeNode).kind === "param") continue;
    recordInputs.set(edge.target, (recordInputs.get(edge.target) ?? 0) + 1);
  }
  const uniqueNodes = byId([...nodeById.values()]);
  for (const node of uniqueNodes) {
    if (!SINGLE_INPUT_KINDS.includes(node.kind)) continue;
    const count = recordInputs.get(node.id) ?? 0;
    if (count !== 1) {
      errors.push({
        code: "INPUT_ARITY",
        message: "Node \"" + node.id + "\" (" + node.kind + ") needs exactly one incoming record edge; found " + count,
        nodeId: node.id,
      });
    }
  }

  // INVALID_CONFIG
  const configOk = new Set<string>();
  for (const node of uniqueNodes) {
    if (!kindKnown(node)) continue;
    const problem = checkNodeConfig(node, true);
    if (problem) {
      errors.push({ code: "INVALID_CONFIG", message: "Node \"" + node.id + "\": " + problem, nodeId: node.id });
    } else {
      configOk.add(node.id);
    }
  }
  const checked = uniqueNodes.filter((n) => configOk.has(n.id));

  // Single live source limit (one live refresh source per exported pipe).
  const liveSources = checked.filter((n) => n.kind === "source" && n.config.live !== undefined);
  for (let i = 1; i < liveSources.length; i++) {
    const extra = liveSources[i] as PipeNode;
    errors.push({
      code: "INVALID_CONFIG",
      message: "Node \"" + extra.id + "\": at most one source node may configure live refresh",
      nodeId: extra.id,
    });
  }

  // DUPLICATE_PARAM_NAME
  const paramNames = new Map<string, string[]>();
  for (const node of checked) {
    if (node.kind !== "param") continue;
    const ids = paramNames.get(node.config.name) ?? [];
    ids.push(node.id);
    paramNames.set(node.config.name, ids);
  }
  for (const name of [...paramNames.keys()].sort(compareStrings)) {
    const ids = paramNames.get(name) as string[];
    if (ids.length > 1) {
      errors.push({
        code: "DUPLICATE_PARAM_NAME",
        message: "Parameter name \"" + name + "\" is declared by nodes " + ids.map((id) => "\"" + id + "\"").join(", "),
        nodeId: ids[1] as string,
      });
    }
  }

  // UNKNOWN_PARAM
  for (const node of checked) {
    for (const ref of nodeParamRefs(node)) {
      if (!paramNames.has(ref)) {
        errors.push({
          code: "UNKNOWN_PARAM",
          message: "Node \"" + node.id + "\" references unknown parameter {{" + ref + "}}",
          nodeId: node.id,
        });
      }
    }
  }

  // INVALID_REGEX (literal patterns; param-built patterns are checked when the node runs)
  for (const node of checked) {
    if (node.kind !== "filter") continue;
    node.config.predicates.forEach((predicate, index) => {
      if (predicate.op !== "regex" || typeof predicate.value !== "string") return;
      if (collectParamRefs(predicate.value).length > 0) return;
      const compiled = compileRegexGuarded(predicate.value);
      if (!compiled.ok) {
        errors.push({
          code: "INVALID_REGEX",
          message: "Node \"" + node.id + "\" predicates[" + index + "]: " + compiled.message,
          nodeId: node.id,
        });
      }
    });
  }

  // CYCLE_DETECTED
  const cyclePath = detectCycle({ ...graph, nodes: [...nodeById.values()], edges: liveEdges });
  if (cyclePath) errors.push({ code: "CYCLE_DETECTED", message: formatCycleMessage(cyclePath), cyclePath });

  return errors;
}

