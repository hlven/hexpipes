// `.hexpipe.json` serialization with a fixed key order.
import type { DeserializeResult, Json, PipeGraph, PipeNode } from "./types.js";
import { isPlainObject } from "./json.js";

function orderedNode(node: PipeNode): { [key: string]: unknown } {
  const out: { [key: string]: unknown } = { id: node.id, kind: node.kind, config: node.config };
  if (node.position !== undefined) out.position = { x: node.position.x, y: node.position.y };
  return out;
}

/**
 * Two-space JSON with keys in a fixed order: `version`, `id`, `name`,
 * `description`, `nodes`, `edges`; nodes as `id`, `kind`, `config`, `position`;
 * edges as `id`, `source`, `target`.
 */
export function serializePipe(graph: PipeGraph): string {
  const ordered = {
    version: graph.version,
    id: graph.id,
    name: graph.name,
    description: graph.description,
    nodes: graph.nodes.map(orderedNode),
    edges: graph.edges.map((e) => ({ id: e.id, source: e.source, target: e.target })),
  };
  return JSON.stringify(ordered, null, 2);
}

/**
 * Parses `.hexpipe.json` text. Returns PARSE_ERROR for invalid JSON and
 * UNSUPPORTED_VERSION when `version` is not 1. Structure beyond that is the
 * validator's job (`validateGraph`).
 */
export function deserializePipe(text: string): DeserializeResult {
  let parsed: Json;
  try {
    parsed = JSON.parse(text) as Json;
  } catch (error) {
    return {
      ok: false,
      error: { code: "PARSE_ERROR", message: error instanceof Error ? error.message : String(error) },
    };
  }
  const found = isPlainObject(parsed) ? parsed.version : undefined;
  if (found !== 1) {
    return {
      ok: false,
      error: {
        code: "UNSUPPORTED_VERSION",
        message: "Unsupported .hexpipe.json version " + JSON.stringify(found ?? null) + "; expected 1",
        found: found ?? null,
      },
    };
  }
  return { ok: true, graph: parsed as unknown as PipeGraph };
}
