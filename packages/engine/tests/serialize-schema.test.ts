import { describe, expect, it } from "vitest";
import { deriveInputSchema, deserializePipe, executePipe, serializePipe } from "../src/index.js";
import type { PipeGraph } from "../src/index.js";
import { edge, graphOf, triageGraph } from "./fixtures.js";

describe("serializePipe / deserializePipe", () => {
  it("emits two-space JSON with a fixed key order", () => {
    const g = triageGraph();
    const shuffledKeys = { edges: g.edges, nodes: g.nodes, description: g.description, name: g.name, id: g.id, version: g.version } as PipeGraph;
    const text = serializePipe(shuffledKeys);
    expect(text).toBe(serializePipe(g));
    expect(Object.keys(JSON.parse(text))).toEqual(["version", "id", "name", "description", "nodes", "edges"]);
    expect(text.split("\n")[1]).toBe('  "version": 1,');
    const node = { config: {}, position: { y: 2, x: 1 }, kind: "union", id: "u" } as unknown as PipeGraph["nodes"][number];
    const nodeText = serializePipe({ ...g, nodes: [node] });
    expect(Object.keys(JSON.parse(nodeText).nodes[0])).toEqual(["id", "kind", "config", "position"]);
  });

  it("round-trips to an equal graph that executes identically", () => {
    const g = triageGraph();
    const back = deserializePipe(serializePipe(g));
    expect(back.ok).toBe(true);
    if (!back.ok) return;
    expect(back.graph).toEqual(g);
    expect(executePipe(back.graph, { limit: 2 }).output).toEqual(executePipe(g, { limit: 2 }).output);
  });

  it("returns PARSE_ERROR with the parser message", () => {
    const res = deserializePipe("{ not json");
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.code).toBe("PARSE_ERROR");
    expect(res.error.message.length).toBeGreaterThan(0);
  });

  it("returns UNSUPPORTED_VERSION with the found version", () => {
    const res = deserializePipe(JSON.stringify({ ...triageGraph(), version: 2 }));
    expect(res).toEqual({ ok: false, error: expect.objectContaining({ code: "UNSUPPORTED_VERSION", found: 2 }) });
    const missing = deserializePipe("[]");
    expect(missing.ok).toBe(false);
  });
});

describe("deriveInputSchema", () => {
  it("returns the exact empty schema for zero params", () => {
    const g = graphOf(
      [{ id: "s", kind: "source", config: { records: [] } }, { id: "o", kind: "output", config: { name: "o", shape: "records" } }],
      [edge("e", "s", "o")],
    );
    expect(deriveInputSchema(g)).toEqual({ type: "object", properties: {}, additionalProperties: false });
  });

  it("emits one property per param in lexicographic order, copying enum", () => {
    const schema = deriveInputSchema(triageGraph());
    expect(Object.keys(schema.properties)).toEqual(["limit", "state"]);
    expect(schema.properties.state).toEqual({ type: "string", default: "open", description: "Issue state", enum: ["open", "closed"] });
    expect(schema.properties.limit).toEqual({ type: "number", default: 10, description: "Max issues" });
    expect("enum" in (schema.properties.limit ?? {})).toBe(false);
    expect(schema.additionalProperties).toBe(false);
  });
});
