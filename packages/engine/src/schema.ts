// MCP tool inputSchema derived from param nodes.
import type { JsonSchemaObject, JsonSchemaProperty, ParamNode, PipeGraph } from "./types.js";
import { assignKey, compareStrings } from "./json.js";

/**
 * One property per param node keyed by `name`, in lexicographic name order,
 * with `type`, `default`, `description`, and `enum` when declared.
 */
export function deriveInputSchema(graph: PipeGraph): JsonSchemaObject {
  const params = graph.nodes
    .filter((n): n is ParamNode => n.kind === "param")
    .slice()
    .sort((a, b) => compareStrings(a.config.name, b.config.name));
  const properties: { [name: string]: JsonSchemaProperty } = {};
  for (const param of params) {
    const { name, type, description } = param.config;
    if (Object.prototype.hasOwnProperty.call(properties, name)) continue;
    const property: JsonSchemaProperty = { type, default: param.config.default, description };
    if (param.config.enum !== undefined) property.enum = param.config.enum.slice();
    assignKey(properties, name, property);
  }
  return { type: "object", properties, additionalProperties: false };
}
